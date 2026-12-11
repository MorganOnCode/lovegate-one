import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { DEFAULT_PROTOCOL_PARAMETERS, metadata, output, TxBuilder } from "@meshsdk/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { AgentClient } from "./agent.js";
import { checkPayment, type Invoice, invoiceMemo, requestDigest, rentTool, type ToolInput, type ToolName } from "./tools.js";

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

function invoiceFor(tool: ToolName, input: ToolInput, id = INVOICE_ID): Invoice {
  const request = requestDigest(tool, input);
  return { id, tool, request, price: PRICE, unit: "lovelace", payTo: GATEWAY, network: "preprod", createdAt: 1_796_995_000_000, memo: invoiceMemo(id, tool, request) };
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
    const verdict = checkPayment({ ...tx, tool: "trail", input: trail, invoices: new Map([[inv.id, inv]]), used: new Set() });
    expect(verdict).toMatchObject({ ok: true, paid: 1_000_000n });
  });

  it("refuses the payment for another request of the same tool", async () => {
    const inv = invoiceFor("trail", trail);
    const tx = await payment(PRICE, inv.memo);
    const verdict = checkPayment({ ...tx, tool: "trail", input: { address: ADDRESS, limit: 5 }, invoices: new Map([[inv.id, inv]]), used: new Set() });
    expect(verdict).toEqual({ ok: false, reason: "the payment's invoice is for another request" });
  });

  it("refuses the payment for another tool", async () => {
    const inv = invoiceFor("trail", trail);
    const tx = await payment(PRICE, inv.memo);
    const verdict = checkPayment({ ...tx, tool: "read", input: { address: ADDRESS }, invoices: new Map([[inv.id, inv]]), used: new Set() });
    expect(verdict).toEqual({ ok: false, reason: "the payment's invoice is for the trail tool, not read" });
  });

  it("refuses a payment already served, and an invoice already served", async () => {
    const inv = invoiceFor("trail", trail);
    const tx = await payment(PRICE, inv.memo);
    expect(checkPayment({ ...tx, tool: "trail", input: trail, invoices: new Map([[inv.id, inv]]), used: new Set([tx.txHash]) })).toEqual({
      ok: false,
      reason: "payment already used",
    });
    expect(checkPayment({ ...tx, tool: "trail", input: trail, invoices: new Map(), used: new Set() })).toEqual({
      ok: false,
      reason: "the payment's invoice is unknown or already served",
    });
  });

  it("refuses a payment without a memo, and one below the price", async () => {
    const inv = invoiceFor("trail", trail);
    const bare = await payment(PRICE);
    expect(checkPayment({ ...bare, tool: "trail", input: trail, invoices: new Map([[inv.id, inv]]), used: new Set() })).toEqual({
      ok: false,
      reason: "the payment carries no tool-rent memo naming an invoice",
    });
    const short = await payment("999999", inv.memo);
    expect(checkPayment({ ...short, tool: "trail", input: trail, invoices: new Map([[inv.id, inv]]), used: new Set() })).toEqual({
      ok: false,
      reason: "the payment sends 999999 lovelace to the gateway; the invoice asks 1000000",
    });
  });
});

describe("rentTool before paying", () => {
  // A gateway answering every request with one fixed 402 invoice.
  let invoiceBody: Record<string, unknown> = {};
  let server: Server;
  let url = "";
  beforeAll(async () => {
    server = createServer((_req, res) => {
      res.writeHead(402, { "content-type": "application/json" });
      res.end(JSON.stringify(invoiceBody));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => server.close());

  const pays: string[] = [];
  const client = { pay: async (to: string) => (pays.push(to), Promise.reject(new Error("paid"))) } as unknown as AgentClient;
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

  it("goes on to pay an invoice within the cap at the configured address", async () => {
    invoiceBody = asInvoice(invoiceFor("read", { address: ADDRESS }));
    await expect(rentTool(client, { ...opts, gatewayUrl: url }, "read", { address: ADDRESS })).rejects.toThrow("paid");
    expect(pays).toEqual([GATEWAY]);
  });
});
