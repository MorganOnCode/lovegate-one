import { randomBytes } from "node:crypto";
import { closeSync, existsSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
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
  INVOICE_LIFE_MS,
  invoiceMemo,
  isSigned,
  normalInput,
  readAddress,
  requestDigest,
  servesPreprod,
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
// 127.0.0.1, and its chain provider keys stay in this process. It never signs,
// so it holds no wallet key.
//
//   GATEWAY_ADDRESS    the address payments go to
//   GATEWAY_PORT       default 4403
//   GATEWAY_PRICE_ADA  price of one call of any tool, default 1

const env = loadEnv(demoEnvFiles());
const provider = createProvider(env.provider);
// The resolved connection, not only the label: a local devnet labelled preprod resolves to its own network.
if ((await resolveNetwork(env, provider)) !== "preprod" || !(await servesPreprod(provider))) throw new Error("The tool gateway runs on preprod only");
const payTo = (process.env.GATEWAY_ADDRESS ?? "").trim();
if (!payTo) throw new Error("GATEWAY_ADDRESS is not set");
if (!payTo.startsWith("addr_test1")) throw new Error("GATEWAY_ADDRESS must be a testnet address");
const price = BigInt(Math.round(Number(process.env.GATEWAY_PRICE_ADA ?? "1") * 1e6));
if (price < 1_000_000n) throw new Error("GATEWAY_PRICE_ADA must be at least 1: a smaller output is below the ledger's minimum");
const port = Number(process.env.GATEWAY_PORT ?? "4403");
// The trail and the transaction check read Blockfrost-shaped routes (Blockfrost, Demeter's port).
const blockfrostShaped = env.provider.kind !== "koios";

// Open invoices and served payments, kept across restarts, so a payment made
// before a restart can still be claimed and cannot be claimed twice. Each port
// has its own file, and one gateway at a time holds it (the lock below): two
// gateways writing one file would each drop the other's invoices and claims.
const STATE_FILE = `.gateway-state-${port}.json`;
// Before files were per port, the default port's gateway kept ".gateway-state.json".
const LEGACY_STATE_FILE = port === 4403 ? ".gateway-state.json" : undefined;
const LOCK_FILE = `${STATE_FILE}.lock`;
function holdLock(): void {
  try {
    const fd = openSync(LOCK_FILE, "wx", 0o600);
    writeSync(fd, String(process.pid));
    closeSync(fd);
    return releaseOnExit();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    const holder = Number(readFileSync(LOCK_FILE, "utf-8").trim());
    if (!Number.isInteger(holder) || holder <= 0) throw new Error(`${LOCK_FILE} names no gateway process; if no gateway is running, delete it`);
    let alive = false;
    try {
      process.kill(holder, 0);
      alive = true;
    } catch {}
    if (alive && holder !== process.pid) throw new Error(`Another gateway (process ${holder}) holds ${STATE_FILE}; stop it or set GATEWAY_PORT`);
    // A lock left by a gateway that is gone: take it over.
  }
  writeFileSync(LOCK_FILE, String(process.pid), { mode: 0o600 });
  releaseOnExit();
}
function releaseOnExit(): void {
  process.on("exit", () => {
    try {
      if (readFileSync(LOCK_FILE, "utf-8").trim() === String(process.pid)) unlinkSync(LOCK_FILE);
    } catch {}
  });
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => process.exit(130));
}
holdLock();
type State = { invoices: Record<string, Invoice>; used: Record<string, string> };
const stored = existsSync(STATE_FILE) ? STATE_FILE : LEGACY_STATE_FILE && existsSync(LEGACY_STATE_FILE) ? LEGACY_STATE_FILE : undefined;
let state: State = stored ? (JSON.parse(readFileSync(stored, "utf-8")) as State) : { invoices: {}, used: {} };
/** Write `next` (expired invoices dropped) and only then make it the gateway's state; a failed write changes nothing. */
function commit(next: State): void {
  const now = Date.now();
  const invoices = Object.fromEntries(Object.entries(next.invoices).filter(([, inv]) => now <= inv.createdAt + INVOICE_LIFE_MS));
  const kept = { invoices, used: next.used };
  writeFileSync(`${STATE_FILE}.tmp`, JSON.stringify(kept, null, 1), { mode: 0o600 });
  renameSync(`${STATE_FILE}.tmp`, STATE_FILE);
  state = kept;
}

const served = (tool: ToolName) => tool === "read" || blockfrostShaped;

function catalog(): CatalogEntry[] {
  return TOOL_NAMES.map((name) => ({
    name,
    ...TOOL_INFO[name],
    path: `/tools/${name}`,
    price: price.toString(),
    unit: "lovelace",
    payTo,
    network: env.network,
    available: served(name),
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
      // The check forwards the transaction to the chain provider, so a signed one is never taken.
      if (isSigned(core.deserializeTx(tx))) return "send the transaction unsigned: this tool checks unsigned transactions only";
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
  return checkTransaction(provider, input.tx!);
}

async function bodyOf(req: IncomingMessage): Promise<string> {
  let text = "";
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 64 * 1024) throw new Error("body too large");
  }
  return text;
}

// Payments and invoices being checked now, so neither can serve two requests at once.
const inFlight = new Set<string>();

type Json = (status: number, body: unknown) => void;

async function handle(req: IncomingMessage, json: Json): Promise<void> {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (url.pathname === "/tools" && req.method === "GET") return json(200, { gateway: "devex-hackathon tool gateway", network: env.network, tools: catalog() });
  const tool = TOOL_NAMES.find((t) => url.pathname === `/tools/${t}`);
  if (!tool) return json(404, { error: "no such tool; GET /tools lists them" });
  if (req.method !== TOOL_INFO[tool].method) return json(405, { error: `use ${TOOL_INFO[tool].method} for ${tool}` });
  if (!served(tool)) return json(503, { error: `this gateway cannot serve ${tool} with its chain connection; nothing to pay` });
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
    commit({ invoices: { ...state.invoices, [id]: invoice }, used: state.used });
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
      now: Date.now(),
    });
    if (!verdict.ok) return json(402, { error: verdict.reason });
    const invoiceId = verdict.invoice.id;
    if (inFlight.has(invoiceId)) return json(409, { error: "another payment for this invoice is being checked" });
    inFlight.add(invoiceId);
    try {
      let result: unknown;
      try {
        result = await run(tool, input);
      } catch (e) {
        // The payment stays unused: the same request with the same payment can try again.
        return json(502, { error: `the tool failed: ${failureText(e)}`, retry: "send the same request with the same x-payment-tx" });
      }
      const { [invoiceId]: _served, ...open } = state.invoices;
      commit({ invoices: open, used: { ...state.used, [proof]: invoiceId } });
      console.log(`${new Date().toISOString()} served ${tool} for ${proof} (invoice ${invoiceId})`);
      json(200, { tool, result, receipt: { paymentTx: proof, invoice: invoiceId, request: verdict.invoice.request, price: verdict.invoice.price } });
    } finally {
      inFlight.delete(invoiceId);
    }
  } finally {
    inFlight.delete(proof);
  }
}

createServer((req, res) => {
  const json: Json = (status, body) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
  };
  handle(req, json).catch((e) => {
    // A bad request or a failed state write ends this request only; a payment it did not record stays claimable.
    console.error(`${new Date().toISOString()} request failed: ${failureText(e)}`);
    if (!res.headersSent) json(500, { error: "the gateway failed on this request; a payment it was checking stays unused, so the same request can try again" });
    else res.end();
  });
}).listen(port, "127.0.0.1", () => {
  console.log(`Tool gateway on http://localhost:${port}/tools (${env.network}), ${Number(price) / 1e6} ADA a call to ${payTo}`);
});
