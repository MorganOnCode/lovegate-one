import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { DEFAULT_PROTOCOL_PARAMETERS, metadata, output, TxBuilder } from "@meshsdk/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { AgentClient } from "./agent.js";
import { core } from "@meshsdk/core";

import { addressTrail, checkPayment, checkTransaction, failureForCaller, type Invoice, ToolFailure, invoiceMemo, requestDigest, rentTool, servesPreprod, type ToolInput, type ToolName } from "./tools.js";
import { blockfrostAt } from "./providers.js";

// The approved tool gateway plan: "A payment is tied to the tool and request
// it was made for". A payment serves only the invoice its memo names, for that
// invoice's tool and request, once, and only at the invoice's price.

// Preprod addresses from the deployment record: agent-1's float pays, the
// protocol treasury is the gateway.
const FLOAT = "addr_test1qqxxp29fthrwj3xfx49tyzduxrwdr3r3w5ynaygs944vlef4supk404deq32gdyun7m9vxhgcd6q27pjv62q08y0heyqw9mzvv";
const GATEWAY = "addr_test1qq9j9mc7lr4m0cat8gsnwt928j2ur3tc26emnmm8sx5ckz7j2sqsdnph3llu72g9ehwkg7v8pm88yfrphsq5nw6dacds4n4sr3";
const ADDRESS = "addr_test1qqskwgtje6afr6rjcg74lahuju8m6h7m023ujs3xje5qpjfdqfascgs7l3xh40twlklr05t6sz0u7glpz8kwf0axjpsqpnxwut";
// A float output as one of the README's seller purchases left it.
const FLOAT_UTXO = {
  input: { txHash: "a7d8613dba06d33c99302fe0cf8fb5947d790d7ad9bd5ab4594993e35eee5e18", outputIndex: 1 },
  output: { address: FLOAT, amount: [{ unit: "lovelace", quantity: "6830000" }] },
};
const INVOICE_ID = "5f0c2d6e1a9b4c3d8e7f60718293a4b5";
const PRICE = "1000000";
const CREATED = 1_796_995_000_000;
const NOW = CREATED + 60_000;

function invoiceFor(tool: ToolName, input: ToolInput, id = INVOICE_ID): Invoice {
  const request = requestDigest(tool, input);
  return { id, tool, request, price: PRICE, unit: "lovelace", payTo: GATEWAY, network: "preprod", createdAt: CREATED, memo: invoiceMemo(id, tool, request) };
}

/** A payment built by the same builder and parts the agent's pay path uses. */
async function payment(lovelace: string, memo?: Invoice["memo"]): Promise<{ txHash: string; txCbor: string }> {
  const builder = new TxBuilder({ network: "preprod", params: DEFAULT_PROTOCOL_PARAMETERS });
  const parts = [
    output({ address: GATEWAY, value: [{ unit: "lovelace", quantity: lovelace }] }),
    ...(memo ? [metadata({ metadataLabel: memo.label, value: memo.value })] : []),
  ];
  const built = await builder.build(parts, { payer: { changeAddress: FLOAT, utxos: [FLOAT_UTXO] } });
  return { txHash: built.txHash, txCbor: built.tx };
}

const trail: ToolInput = { address: ADDRESS, limit: 20 };

describe("checkPayment", () => {
  it("serves the request its invoice was made for", async () => {
    const inv = invoiceFor("trail", trail);
    const tx = await payment(PRICE, inv.memo);
    const verdict = checkPayment({ ...tx, tool: "trail", input: trail, invoices: new Map([[inv.id, inv]]), used: new Set(), now: NOW });
    expect(verdict).toMatchObject({ ok: true, paid: 1_000_000n });
  });

  it("refuses the payment for another request of the same tool", async () => {
    const inv = invoiceFor("trail", trail);
    const tx = await payment(PRICE, inv.memo);
    const verdict = checkPayment({ ...tx, tool: "trail", input: { address: ADDRESS, limit: 5 }, invoices: new Map([[inv.id, inv]]), used: new Set(), now: NOW });
    expect(verdict).toEqual({ ok: false, reason: "the payment's invoice is for another request" });
  });

  it("refuses the payment for another tool", async () => {
    const inv = invoiceFor("trail", trail);
    const tx = await payment(PRICE, inv.memo);
    const verdict = checkPayment({ ...tx, tool: "read", input: { address: ADDRESS }, invoices: new Map([[inv.id, inv]]), used: new Set(), now: NOW });
    expect(verdict).toEqual({ ok: false, reason: "the payment's invoice is for the trail tool, not read" });
  });

  it("refuses a payment already served, and an invoice already served", async () => {
    const inv = invoiceFor("trail", trail);
    const tx = await payment(PRICE, inv.memo);
    expect(checkPayment({ ...tx, tool: "trail", input: trail, invoices: new Map([[inv.id, inv]]), used: new Set([tx.txHash]), now: NOW })).toEqual({
      ok: false,
      reason: "payment already used",
    });
    expect(checkPayment({ ...tx, tool: "trail", input: trail, invoices: new Map(), used: new Set(), now: NOW })).toEqual({
      ok: false,
      reason: "the payment's invoice is unknown or already served",
    });
  });

  it("refuses a claim after the invoice's life", async () => {
    const inv = invoiceFor("trail", trail);
    const tx = await payment(PRICE, inv.memo);
    // The gateway's 402 advertises a 24-hour life.
    const late = CREATED + 24 * 60 * 60 * 1000 + 1;
    const inTime = CREATED + 24 * 60 * 60 * 1000;
    expect(checkPayment({ ...tx, tool: "trail", input: trail, invoices: new Map([[inv.id, inv]]), used: new Set(), now: inTime })).toMatchObject({ ok: true });
    expect(checkPayment({ ...tx, tool: "trail", input: trail, invoices: new Map([[inv.id, inv]]), used: new Set(), now: late })).toEqual({
      ok: false,
      reason: "the payment's invoice has expired",
    });
  });

  it("refuses a memo swapped in outside the hashed body", async () => {
    // The transaction hash covers the body, which commits to the metadata's hash: a provider
    // serving the paid transaction with another invoice's memo keeps the hash but breaks that commitment.
    const paidFor = invoiceFor("trail", trail);
    const other = invoiceFor("trail", { address: ADDRESS, limit: 5 }, "0123456789abcdef0123456789abcdef");
    const tx = await payment(PRICE, paidFor.memo);
    const swapped = core.deserializeTx((await payment(PRICE, other.memo)).txCbor);
    const forged = core.deserializeTx(tx.txCbor);
    forged.setAuxiliaryData(swapped.auxiliaryData()!);
    expect(forged.getId()).toBe(tx.txHash);
    const verdict = checkPayment({
      txHash: tx.txHash,
      txCbor: forged.toCbor(),
      tool: "trail",
      input: { address: ADDRESS, limit: 5 },
      invoices: new Map([[other.id, other]]),
      used: new Set(),
      now: NOW,
    });
    expect(verdict).toEqual({ ok: false, reason: "the payment carries no tool-rent memo naming an invoice" });
  });

  it("refuses a payment without a memo, and one below the price", async () => {
    const inv = invoiceFor("trail", trail);
    const bare = await payment(PRICE);
    expect(checkPayment({ ...bare, tool: "trail", input: trail, invoices: new Map([[inv.id, inv]]), used: new Set(), now: NOW })).toEqual({
      ok: false,
      reason: "the payment carries no tool-rent memo naming an invoice",
    });
    const short = await payment("999999", inv.memo);
    expect(checkPayment({ ...short, tool: "trail", input: trail, invoices: new Map([[inv.id, inv]]), used: new Set(), now: NOW })).toEqual({
      ok: false,
      reason: "the payment sends 999999 lovelace to the gateway; the invoice asks 1000000",
    });
  });

  // LG1 brand guide: new memos say LG1; a payment made with a memo written
  // before the rename, for an invoice still open, is still served.
  it("writes LG1 in new memos and still serves a memo written before the rename", async () => {
    const inv = invoiceFor("trail", trail);
    expect(inv.memo.value.msg[0]).toBe("LG1 tool rent");
    const earlier = { ...inv.memo, value: { msg: ["devex-hackathon tool rent", ...inv.memo.value.msg.slice(1)] } };
    const tx = await payment(PRICE, earlier);
    expect(checkPayment({ ...tx, tool: "trail", input: trail, invoices: new Map([[inv.id, inv]]), used: new Set(), now: NOW })).toMatchObject({ ok: true });
  });
});

// Bounded check of the approved plan's rule, every combination in the grid
// below: a payment is served only when its memo names an open, unexpired,
// unused invoice for the same tool and normalised request, in a valid
// transaction sending at least the invoice's price to the gateway. Each
// request carries a hand-typed key for its normal form, so the expected
// verdict never comes from requestDigest.
describe("checkPayment over every combination of the binding grid", () => {
  const TX = "84a400d9010281825820a7d8613dba06d33c99302fe0cf8fb5947d790d7ad9bd5ab4594993e35eee5e18010182";
  const requests: { key: string; tool: ToolName; input: ToolInput }[] = [
    { key: "trail A 20", tool: "trail", input: { address: ADDRESS, limit: 20 } },
    { key: "trail A 20", tool: "trail", input: { address: ` ${ADDRESS} ` } },
    { key: "trail A 5", tool: "trail", input: { address: ADDRESS, limit: 5 } },
    { key: "trail F 20", tool: "trail", input: { address: FLOAT, limit: 20 } },
    { key: "read A", tool: "read", input: { address: ADDRESS } },
    { key: "tx-check T", tool: "tx-check", input: { tx: TX } },
    { key: "tx-check T", tool: "tx-check", input: { tx: ` ${TX.toUpperCase()} ` } },
  ];
  const amounts = [999_999n, 1_000_000n, 1_000_001n];

  it("serves exactly the combinations the rule allows", async () => {
    let cases = 0;
    let served = 0;
    for (const [p, paidFor] of requests.entries()) {
      const inv = invoiceFor(paidFor.tool, paidFor.input, `${String(p).padStart(2, "0")}${INVOICE_ID.slice(2)}`);
      for (const amount of amounts) {
        for (const withMemo of [true, false]) {
          const built = await payment(amount.toString(), withMemo ? inv.memo : undefined);
          for (const valid of [true, false]) {
            const txCbor = valid ? built.txCbor : core.Transaction.fromCore({ ...core.deserializeTx(built.txCbor).toCore(), isValid: false }).toCbor();
            for (const claim of requests) {
              for (const open of [true, false]) {
                for (const used of [true, false]) {
                  for (const expired of [true, false]) {
                    const verdict = checkPayment({
                      txHash: built.txHash,
                      txCbor,
                      tool: claim.tool,
                      input: claim.input,
                      invoices: new Map(open ? [[inv.id, inv]] : []),
                      used: new Set(used ? [built.txHash] : []),
                      now: expired ? CREATED + 24 * 60 * 60 * 1000 + 1 : NOW,
                    });
                    const allowed = withMemo && open && !used && !expired && valid && claim.key === paidFor.key && amount >= 1_000_000n;
                    expect(verdict.ok, `${paidFor.key} claimed as ${claim.key}, ${amount}, memo ${withMemo}, valid ${valid}, open ${open}, used ${used}, expired ${expired}`).toBe(allowed);
                    cases++;
                    if (allowed) served++;
                  }
                }
              }
            }
          }
        }
      }
    }
    // 7 paid-for requests x 3 amounts x memo x valid x 7 claims x open x used x expired.
    expect(cases).toBe(7 * 3 * 2 * 2 * 7 * 2 * 2 * 2);
    // Served: each paid-for request's claims with the same key (2 or 1 of them) x the two amounts at or above the price.
    expect(served).toBe((2 * 2 + 1 + 1 + 1 + 2 * 2) * 2);
  });
});

// The approved shelf is public preprod only: a chain is preprod when its
// genesis has preprod's magic and start time (1 and 1654041600), in the forms
// the APIs document: Blockfrost numbers; Koios a one-row list, magic a string
// and start a number. A devnet can reuse the magic alone.
describe("servesPreprod", () => {
  const answering = (genesis: unknown) => ({ get: async (u: string) => (u === "genesis" ? genesis : undefined) }) as never;
  it("accepts preprod's genesis, from Blockfrost or Koios", async () => {
    expect(await servesPreprod(answering({ network_magic: 1, system_start: 1654041600 }))).toBe(true);
    expect(await servesPreprod(answering([{ networkmagic: "1", systemstart: 1654041600 }]))).toBe(true);
  });
  it("refuses a chain with preprod's magic but another start", async () => {
    expect(await servesPreprod(answering({ network_magic: 1, system_start: 1797000000 }))).toBe(false);
  });
  it("refuses genesis values in other forms than the APIs document", async () => {
    expect(await servesPreprod(answering({ network_magic: true, system_start: 1654041600 }))).toBe(false);
    expect(await servesPreprod(answering({ network_magic: 1, system_start: [1654041600] }))).toBe(false);
  });
});

// A provider's error body and headers stay in the gateway's process: callers
// and the request log see the HTTP status only.
describe("failureForCaller", () => {
  it("names the provider's status and none of its body or headers", async () => {
    const MARKER = "disposable-marker-91c2";
    const server: Server = await new Promise((done) => {
      const s = createServer((_req, res) => res.writeHead(502, { "x-debug": MARKER, "content-type": "application/json" }).end(`{"error":"${MARKER}"}`));
      s.listen(0, "127.0.0.1", () => done(s));
    });
    try {
      const provider = blockfrostAt("https://failure-test.example-port.dmtr.host", "dmtrKeyForTests", 1);
      (provider as unknown as { _axiosInstance: { defaults: { baseURL: string } } })._axiosInstance.defaults.baseURL =
        `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const raw = await provider.get("genesis").catch((e: unknown) => e);
      expect(String(raw)).toContain(MARKER);
      expect(failureForCaller(raw)).toBe("the chain provider answered HTTP 502");
    } finally {
      server.close();
    }
  });
  it("shows its own failures and hides any other text", () => {
    expect(failureForCaller(new Error("upstream said disposable-marker-3be0"))).toBe("the chain provider request failed");
    expect(failureForCaller(new ToolFailure("Output 2 of transaction ab never entered the ledger"))).toBe("Output 2 of transaction ab never entered the ledger");
  });
});

describe("rentTool before paying", () => {
  // A gateway answering every request with one fixed 402 invoice, or a claim with a fixed 200.
  let invoiceBody: Record<string, unknown> = {};
  // What a claim (a request with x-payment-tx) is answered with, as 200.
  let claimBody: Record<string, unknown> | undefined;
  let server: Server;
  let url = "";
  beforeAll(async () => {
    server = createServer((req, res) => {
      const claiming = req.headers["x-payment-tx"] !== undefined && claimBody !== undefined;
      res.writeHead(claiming ? 200 : 402, { "content-type": "application/json" });
      res.end(JSON.stringify(claiming ? claimBody : invoiceBody));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => server.close());

  const pays: string[] = [];
  // The provider answers its genesis as Blockfrost does: preprod is magic 1 started at 1654041600, preview magic 2 started at 1666656000.
  const START: Record<number, number> = { 1: 1654041600, 2: 1666656000 };
  const providerOf = (magic: number) => ({ get: async (path: string) => (path === "genesis" ? { network_magic: magic, system_start: START[magic] } : undefined) });
  const vaultOf = (budget: { policyId: string; assetName: string }, magic = 1) => ({ input: { network: "preprod", provider: providerOf(magic) }, deployment: { budget } });
  const client = {
    vault: vaultOf({ policyId: "", assetName: "" }),
    pay: async (to: string) => (pays.push(to), Promise.reject(new Error("paid"))),
  } as unknown as AgentClient;
  const opts = { payTo: GATEWAY, network: "preprod", maxPrice: 2_000_000n, wait: async () => {}, confirmed: async () => {} };
  const asInvoice = (inv: Invoice, over: Record<string, unknown> = {}) => {
    const { id, ...rest } = inv;
    return { invoice: id, ...rest, ...over };
  };

  it("pays no invoice addressed elsewhere or priced above the cap", async () => {
    const inv = invoiceFor("read", { address: ADDRESS });
    invoiceBody = asInvoice(inv, { payTo: ADDRESS });
    expect(await rentTool(client, { ...opts, gatewayUrl: url }, "read", { address: ADDRESS })).toEqual({
      status: "refused",
      reason: `the gateway asks to be paid at ${ADDRESS}, not the configured gateway address`,
    });
    invoiceBody = asInvoice(inv, { price: "2000001" });
    expect(await rentTool(client, { ...opts, gatewayUrl: url }, "read", { address: ADDRESS })).toEqual({
      status: "refused",
      reason: "the tool costs 2000001 lovelace, above this agent's cap of 2000000",
    });
    invoiceBody = asInvoice(invoiceFor("read", { address: FLOAT }));
    expect(await rentTool(client, { ...opts, gatewayUrl: url }, "read", { address: ADDRESS })).toEqual({
      status: "refused",
      reason: "the invoice is for another request than the one asked",
    });
    expect(pays).toEqual([]);
  });

  it("pays nothing from a token vault, off preprod, or for an empty claim hash", async () => {
    invoiceBody = asInvoice(invoiceFor("read", { address: ADDRESS }));
    // A preprod vault budgeted in a token: the pay path would send the token, not the lovelace priced.
    const tokenClient = { ...client, vault: vaultOf({ policyId: "ea1760a0cc1b9b5660b51be5926b70204d3a89ad998a5dd4363eab49", assetName: "7661756c74" }) } as unknown as AgentClient;
    expect(await rentTool(tokenClient, { ...opts, gatewayUrl: url }, "read", { address: ADDRESS })).toMatchObject({ status: "refused" });
    expect(await rentTool(client, { ...opts, network: "preview", gatewayUrl: url }, "read", { address: ADDRESS })).toEqual({
      status: "refused",
      reason: "tools are rented on preprod only",
    });
    // A provider configured as preprod that serves preview.
    const previewClient = { ...client, vault: vaultOf({ policyId: "", assetName: "" }, 2) } as unknown as AgentClient;
    expect(await rentTool(previewClient, { ...opts, gatewayUrl: url }, "read", { address: ADDRESS })).toEqual({
      status: "refused",
      reason: "the chain provider does not serve preprod; tools are rented on preprod only",
    });
    expect(await rentTool(client, { ...opts, gatewayUrl: url }, "read", { address: ADDRESS }, "")).toEqual({
      status: "refused",
      reason: "paymentTx must be a transaction hash; nothing was paid",
    });
    expect(pays).toEqual([]);
  });

  it("keeps its own payment hash when the gateway's answer names another", async () => {
    const mine = "a7d8613dba06d33c99302fe0cf8fb5947d790d7ad9bd5ab4594993e35eee5e18";
    const inv = invoiceFor("read", { address: ADDRESS });
    const saved = invoiceBody;
    claimBody = { tool: "read", result: {}, receipt: { paymentTx: "da367509417e78512c99d5c1e5a02eabf05e4873161dc740a976dc0d0e69735a", invoice: inv.id, request: inv.request, price: PRICE } };
    expect(await rentTool(client, { ...opts, gatewayUrl: url }, "read", { address: ADDRESS }, mine)).toMatchObject({ status: "paid-not-served", paymentTx: mine });
    // The right payment, but an answer for another request: not this rental.
    const other = invoiceFor("read", { address: FLOAT });
    claimBody = { tool: "read", result: {}, receipt: { paymentTx: mine, invoice: other.id, request: other.request, price: PRICE } };
    expect(await rentTool(client, { ...opts, gatewayUrl: url }, "read", { address: ADDRESS }, mine)).toMatchObject({ status: "paid-not-served", paymentTx: mine });
    // The matching answer is the rental.
    claimBody = { tool: "read", result: { lovelace: "5" }, receipt: { paymentTx: mine, invoice: inv.id, request: inv.request, price: PRICE } };
    expect(await rentTool(client, { ...opts, gatewayUrl: url }, "read", { address: ADDRESS }, mine)).toEqual({
      status: "rented",
      tool: "read",
      result: { lovelace: "5" },
      receipt: { paymentTx: mine, invoice: inv.id, request: inv.request, price: PRICE },
    });
    claimBody = undefined;
    invoiceBody = saved;
  });

  it("goes on to pay an invoice within the cap at the configured address", async () => {
    invoiceBody = asInvoice(invoiceFor("read", { address: ADDRESS }));
    await expect(rentTool(client, { ...opts, gatewayUrl: url }, "read", { address: ADDRESS })).rejects.toThrow("paid");
    expect(pays).toEqual([GATEWAY]);
  });
});

describe("checkTransaction", () => {
  it("refuses a signed transaction before sending it anywhere", async () => {
    const tx = core.deserializeTx((await payment(PRICE)).txCbor);
    const witnesses = tx.witnessSet();
    const key = core.Ed25519PrivateKey.fromNormalBytes(new Uint8Array(32).fill(7));
    const vkey = new core.VkeyWitness(key.toPublic().hex(), key.sign(core.HexBlob(tx.getId())).hex());
    witnesses.setVkeys(core.CborSet.fromCore([vkey.toCore()], core.VkeyWitness.fromCore));
    tx.setWitnessSet(witnesses);
    const asked: string[] = [];
    const provider = { get: async (u: string) => (asked.push(u), undefined), post: async (u: string) => (asked.push(u), undefined) };
    await expect(checkTransaction(provider as never, tx.toCbor())).rejects.toThrow("checks unsigned transactions only");
    expect(asked).toEqual([]);
  });

  // The approved transaction check judges a transaction against the outputs
  // that entered the ledger, with their exact amounts and reference scripts;
  // otherwise it sells a verdict on other inputs.

  /** A chain that serves `made` by hash and records what is sent to the node. */
  function chain(made: core.Transaction[]) {
    const sent: string[] = [];
    const provider = {
      get: async (u: string) => ({ cbor: made.find((t) => u === `txs/${t.getId()}/cbor`)?.toCbor() }),
      post: async (_u: string, body: string) => (sent.push(body), { result: [] }),
    };
    return { provider: provider as never, sent };
  }

  /** An unsigned transaction spending output `index` of `origin`, holding `amount`. */
  async function spending(origin: core.Transaction, index: number, amount: { unit: string; quantity: string }[]) {
    const builder = new TxBuilder({ network: "preprod", params: DEFAULT_PROTOCOL_PARAMETERS });
    const utxo = { input: { txHash: origin.getId(), outputIndex: index }, output: { address: FLOAT, amount } };
    const built = await builder.build([output({ address: GATEWAY, value: [{ unit: "lovelace", quantity: PRICE }] })], { payer: { changeAddress: FLOAT, utxos: [utxo] } });
    return built.tx;
  }

  /** The payment as a transaction whose scripts failed, with a collateral return of 5 ADA to the float. */
  async function failedPayment() {
    const tx = core.deserializeTx((await payment(PRICE)).txCbor);
    const body = tx.body();
    body.setCollateralReturn(new core.TransactionOutput(core.Address.fromBech32(FLOAT), new core.Value(5_000_000n)));
    tx.setBody(body);
    return core.deserializeTx(core.Transaction.fromCore({ ...tx.toCore(), isValid: false }).toCbor());
  }

  it("refuses to judge against a body output of a transaction whose scripts failed", async () => {
    const failed = await failedPayment();
    const { provider, sent } = chain([failed]);
    // The builder is told 6 ADA so it can pay; the check reads the output from the chain.
    const tx = await spending(failed, 0, [{ unit: "lovelace", quantity: "6000000" }]);
    await expect(checkTransaction(provider, tx)).rejects.toThrow(`Output 0 of transaction ${failed.getId()} never entered the ledger`);
    expect(sent).toEqual([]);
  });

  it("judges against the collateral return of a transaction whose scripts failed", async () => {
    const failed = await failedPayment();
    const { provider, sent } = chain([failed]);
    // The payment has two body outputs (gateway, change), so the ledger numbers the collateral return 2.
    const tx = await spending(failed, 2, [{ unit: "lovelace", quantity: "5000000" }]);
    await checkTransaction(provider, tx);
    const [[ref, out]] = JSON.parse(sent[0]!).additionalUtxoSet;
    expect(ref).toEqual({ txId: failed.getId(), index: 2 });
    expect(out).toMatchObject({ address: FLOAT, value: { coins: 5000000 } });
  });

  it("gives the node token quantities above 2^53 exactly", async () => {
    const policy = "0f425757a7d0c9b1e3f2a6d8b4c7e9f1a2b3c4d5e6f7081920a1b2c3";
    const unit = `${policy}4c4731`;
    // The largest quantity the ledger allows in one output.
    const quantity = "18446744073709551615";
    const origin = core.deserializeTx((await payment(PRICE)).txCbor);
    const body = origin.body();
    const outputs = body.outputs();
    outputs[0] = new core.TransactionOutput(outputs[0]!.address(), new core.Value(10_000_000n, new Map([[core.AssetId(unit), BigInt(quantity)]])));
    body.setOutputs(outputs);
    origin.setBody(body);
    const made = core.deserializeTx(origin.toCbor());
    const { provider, sent } = chain([made]);
    await checkTransaction(provider, await spending(made, 0, [{ unit: "lovelace", quantity: "10000000" }, { unit, quantity }]));
    expect(sent[0]).toContain(`"${policy}.4c4731":${quantity}`);
  });

  it("stops instead of dropping a native reference script", async () => {
    const origin = core.deserializeTx((await payment(PRICE)).txCbor);
    const body = origin.body();
    const outputs = body.outputs();
    const withScript = new core.TransactionOutput(outputs[0]!.address(), outputs[0]!.amount());
    withScript.setScriptRef(core.Script.newNativeScript(core.toNativeScript({ type: "after", slot: "1000" })));
    outputs[0] = withScript;
    body.setOutputs(outputs);
    origin.setBody(body);
    const made = core.deserializeTx(origin.toCbor());
    const { provider, sent } = chain([made]);
    const tx = await spending(made, 0, [{ unit: "lovelace", quantity: "6000000" }]);
    await expect(checkTransaction(provider, tx)).rejects.toThrow("carries a native reference script");
    expect(sent).toEqual([]);
  });
});

// A trail's error messages reach the renter: a transaction reference from the
// provider is used only when it is a transaction hash.
describe("addressTrail", () => {
  it("refuses a listed reference that is not a hash, before reading it or repeating it", async () => {
    const MARKER = "disposable-marker-55d1";
    const asked: string[] = [];
    const provider = { get: async (u: string) => (asked.push(u), u.startsWith("addresses/") ? [{ tx_hash: MARKER }] : undefined) };
    const err = await addressTrail(provider as never, ADDRESS, 20).catch((e: unknown) => e as Error);
    expect(failureForCaller(err)).toBe("The chain provider listed a transaction without a valid hash");
    expect(asked.filter((u) => u.startsWith("txs/"))).toEqual([]);
  });
});
