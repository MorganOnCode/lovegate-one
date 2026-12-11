import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";

import { core } from "@meshsdk/core";

import { txCbor } from "../history.js";
import { createProvider, demoEnvFiles, loadEnv, resolveNetwork, waitForTx } from "../node.js";
import { failureText } from "../providers.js";
import {
  addressTrail,
  type CatalogEntry,
  checkPayment,
  checkTransaction,
  type Invoice,
  invoiceMemo,
  normalInput,
  readAddress,
  requestDigest,
  TOOL_INFO,
  TOOL_NAMES,
  type ToolInput,
  type ToolName,
} from "../tools.js";

// The tool gateway: a free catalog (GET /tools) and three paid tools an agent
// rents one call at a time, in the shape of HTTP 402 payments. A paid route
// answers 402 with an invoice for that tool and that request; it serves the
// request once it sees, confirmed on chain, a payment of the invoice's price to
// the gateway's address whose CIP-20 memo names that invoice and that request
// (see src/tools.ts). It is a local, preprod-only demo: it listens on
// 127.0.0.1, and its chain provider key stays in this process. It never signs,
// so it holds no wallet key.
//
//   GATEWAY_ADDRESS    the address payments go to
//   GATEWAY_PORT       default 4403
//   GATEWAY_PRICE_ADA  price of one call of any tool, default 1

const env = loadEnv(demoEnvFiles());
if (env.network === "mainnet") throw new Error("The tool gateway is a testnet demo; it does not run on mainnet");
const provider = createProvider(env.provider);
const network = await resolveNetwork(env, provider);
const payTo = (process.env.GATEWAY_ADDRESS ?? "").trim();
if (!payTo) throw new Error("GATEWAY_ADDRESS is not set");
if (!payTo.startsWith("addr_test1")) throw new Error("GATEWAY_ADDRESS must be a testnet address");
const price = BigInt(Math.round(Number(process.env.GATEWAY_PRICE_ADA ?? "1") * 1e6));
if (price < 1_000_000n) throw new Error("GATEWAY_PRICE_ADA must be at least 1: a smaller output is below the ledger's minimum");
const port = Number(process.env.GATEWAY_PORT ?? "4403");
// The trail reads Blockfrost-shaped routes (Blockfrost, Demeter's port, Yaci Store).
const trailServed = env.provider.kind !== "koios";

// Open invoices and served payments, kept across restarts, so a payment made
// before a restart can still be claimed and cannot be claimed twice.
const STATE_FILE = ".gateway-state.json";
type State = { invoices: Record<string, Invoice>; used: Record<string, string> };
const state: State = existsSync(STATE_FILE) ? (JSON.parse(readFileSync(STATE_FILE, "utf-8")) as State) : { invoices: {}, used: {} };
const INVOICE_LIFE_MS = 24 * 3600_000;
function save(): void {
  const now = Date.now();
  for (const [id, inv] of Object.entries(state.invoices)) if (now - inv.createdAt > INVOICE_LIFE_MS) delete state.invoices[id];
  writeFileSync(`${STATE_FILE}.tmp`, JSON.stringify(state, null, 1), { mode: 0o600 });
  renameSync(`${STATE_FILE}.tmp`, STATE_FILE);
}

function catalog(): CatalogEntry[] {
  return TOOL_NAMES.map((name) => ({
    name,
    ...TOOL_INFO[name],
    path: `/tools/${name}`,
    price: price.toString(),
    unit: "lovelace",
    payTo,
    network: env.network,
    available: name !== "trail" || trailServed,
  }));
}

/** The request's input, or why it is not a valid one; checked before any invoice. */
function inputOf(tool: ToolName, url: URL, body: string): ToolInput | string {
  if (tool === "tx-check") {
    let tx: unknown;
    try {
      tx = (JSON.parse(body) as { tx?: unknown }).tx;
    } catch {
      return 'send a JSON body {"tx": "<CBOR hex>"}';
    }
    if (typeof tx !== "string" || !/^[0-9a-fA-F]+$/.test(tx)) return "tx must be transaction CBOR in hex";
    try {
      core.deserializeTx(tx);
    } catch {
      return "tx is not a transaction";
    }
    return normalInput(tool, { tx });
  }
  const address = url.searchParams.get("address") ?? "";
  try {
    if (!address.startsWith("addr_test1")) throw new Error();
    core.Address.fromBech32(address);
  } catch {
    return "address must be a bech32 testnet address";
  }
  if (tool === "read") return normalInput(tool, { address });
  const limit = Number(url.searchParams.get("limit") ?? "20");
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) return "limit must be a whole number from 1 to 50";
  return normalInput(tool, { address, limit });
}

async function run(tool: ToolName, input: ToolInput): Promise<unknown> {
  if (tool === "trail") return addressTrail(provider, input.address!, input.limit!);
  if (tool === "read") return readAddress(provider, input.address!);
  return checkTransaction(provider, network, input.tx!);
}

async function bodyOf(req: IncomingMessage): Promise<string> {
  let text = "";
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 64 * 1024) throw new Error("body too large");
  }
  return text;
}

// Payments being checked now, so one payment cannot serve two requests at once.
const inFlight = new Set<string>();

createServer(async (req, res) => {
  const json = (status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
  };
  const url = new URL(req.url ?? "/", "http://localhost");
  if (url.pathname === "/tools" && req.method === "GET") return json(200, { gateway: "devex-hackathon tool gateway", network: env.network, tools: catalog() });
  const tool = TOOL_NAMES.find((t) => url.pathname === `/tools/${t}`);
  if (!tool) return json(404, { error: "no such tool; GET /tools lists them" });
  if (req.method !== TOOL_INFO[tool].method) return json(405, { error: `use ${TOOL_INFO[tool].method} for ${tool}` });
  if (tool === "trail" && !trailServed) return json(503, { error: "this gateway's chain provider cannot serve the trail; nothing to pay" });
  let body = "";
  try {
    body = req.method === "POST" ? await bodyOf(req) : "";
  } catch {
    return json(413, { error: "body over 64 KiB" });
  }
  const input = inputOf(tool, url, body);
  if (typeof input === "string") return json(400, { error: input });

  const proof = String(req.headers["x-payment-tx"] ?? "");
  if (!proof) {
    const id = randomBytes(16).toString("hex");
    const request = requestDigest(tool, input);
    const invoice: Invoice = { id, tool, request, price: price.toString(), unit: "lovelace", payTo, network: env.network, createdAt: Date.now(), memo: invoiceMemo(id, tool, request) };
    state.invoices[id] = invoice;
    save();
    const { id: _id, ...rest } = invoice;
    return json(402, {
      invoice: id,
      ...rest,
      expiresAt: new Date(invoice.createdAt + INVOICE_LIFE_MS).toISOString(),
      note: "Pay price lovelace to payTo in one transaction carrying memo as its metadata, then send this same request again with header x-payment-tx: <its hash>.",
    });
  }
  if (!/^[0-9a-f]{64}$/.test(proof)) return json(400, { error: "x-payment-tx must be a transaction hash" });
  if (inFlight.has(proof)) return json(409, { error: "this payment is being checked for another request" });
  inFlight.add(proof);
  try {
    try {
      await waitForTx(provider, proof, undefined, 120_000);
    } catch {
      return json(402, { error: "payment not found or not confirmed yet; send the request again shortly" });
    }
    const cbor = await txCbor(provider, proof);
    if (!cbor) return json(402, { error: "the chain provider did not serve the payment transaction's bytes" });
    const verdict = checkPayment({
      txHash: proof,
      txCbor: cbor,
      tool,
      input,
      invoices: new Map(Object.entries(state.invoices)),
      used: new Set(Object.keys(state.used)),
    });
    if (!verdict.ok) return json(402, { error: verdict.reason });
    let result: unknown;
    try {
      result = await run(tool, input);
    } catch (e) {
      // The payment stays unused: the same request with the same payment can try again.
      return json(502, { error: `the tool failed: ${failureText(e)}`, retry: "send the same request with the same x-payment-tx" });
    }
    state.used[proof] = verdict.invoice.id;
    delete state.invoices[verdict.invoice.id];
    save();
    console.log(`${new Date().toISOString()} served ${tool} for ${proof} (invoice ${verdict.invoice.id})`);
    json(200, { tool, result, receipt: { paymentTx: proof, invoice: verdict.invoice.id, request: verdict.invoice.request, price: verdict.invoice.price } });
  } finally {
    inFlight.delete(proof);
  }
}).listen(port, "127.0.0.1", () => {
  console.log(`Tool gateway on http://localhost:${port}/tools (${env.network}), ${Number(price) / 1e6} ADA a call to ${payTo}`);
});
