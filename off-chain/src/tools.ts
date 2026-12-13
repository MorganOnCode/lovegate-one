import { core, type IFetcher, type MetadataValueInput } from "@meshsdk/core";

import type { AgentClient, PayResult } from "./agent.js";
import { txCbor } from "./history.js";
import { httpStatusOf, readAddressUTxOs } from "./providers.js";
import { PREPROD_GENESIS } from "./demo/live-boundary.js";
import { unitOf } from "./vault.js";

// The tool gateway's shared part: the tools an agent can rent, the invoice a
// paid route answers with (HTTP 402), the memo that ties a payment to that
// invoice on chain, the gateway's check of a payment, and the renting side an
// agent runs. Browser-safe: the HTTP server is src/demo/gateway.ts.
//
// One payment buys one answer. The gateway's 402 names an invoice, made for one
// tool and one request (a digest of the tool name and its input). The agent
// pays the invoice's price to the gateway's address in a transaction whose
// CIP-20 message (metadata label 674) carries the invoice id and that digest.
// The gateway serves a request only for a confirmed payment whose memo names an
// open invoice of that tool and that request, paying at least its price to
// its address, and each payment and invoice serve once.

export const TOOL_NAMES = ["trail", "read", "tx-check"] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

/** A tool's input, as the agent gives it; the gateway's digest is over exactly these fields. */
export type ToolInput = { address?: string; limit?: number; tx?: string };

export type CatalogEntry = {
  name: ToolName;
  title: string;
  purpose: string;
  method: "GET" | "POST";
  path: string;
  input: string;
  price: string;
  unit: "lovelace";
  payTo: string;
  network: string;
  /** False when this gateway's chain provider cannot serve the tool; it then asks for no payment. */
  available: boolean;
};

export const TOOL_INFO: Record<ToolName, { title: string; purpose: string; method: "GET" | "POST"; input: string }> = {
  trail: {
    title: "Spending trail",
    purpose: "Every payment out of an address in its latest transactions, as CSV and JSON rows",
    method: "GET",
    input: "address (bech32), limit (transactions to read, 1 to 50, default 20)",
  },
  read: {
    title: "Chain read",
    purpose: "An address's unspent outputs, its ADA and its other assets, with no API key of your own",
    method: "GET",
    input: "address (bech32)",
  },
  "tx-check": {
    title: "Transaction check",
    purpose: "Whether an unsigned transaction's scripts accept it, and for each that refuses it, which script and why",
    method: "POST",
    input:
      'JSON body {"tx": "<transaction CBOR in hex>"}. Not supported: an input, reference input or collateral whose output carries a native (non-Plutus) reference script; such a check is paid but cannot be answered on this version',
  },
};

/** How long an invoice can be paid and claimed, from when the gateway made it. */
export const INVOICE_LIFE_MS = 24 * 3600_000;

/** CIP-20 transaction message label. */
export const MEMO_LABEL = 674;
const MEMO_HEAD = "LG1 tool rent";
// Memos written before the product was named LG1; invoices paid with them stay claimable.
const EARLIER_MEMO_HEADS = ["devex-hackathon tool rent"];

export type Invoice = {
  id: string;
  tool: ToolName;
  /** Digest of the tool and its input (requestDigest). */
  request: string;
  price: string;
  unit: "lovelace";
  payTo: string;
  network: string;
  /** POSIX ms. */
  createdAt: number;
  /** The metadata the payment must carry, as given to the pay path. */
  memo: { label: number; value: { msg: string[] } };
};

/** The input the digest covers, with defaults filled and nothing else, so equal requests digest equally. */
export function normalInput(tool: ToolName, input: ToolInput): ToolInput {
  if (tool === "tx-check") return { tx: (input.tx ?? "").trim().toLowerCase() };
  const address = (input.address ?? "").trim();
  return tool === "trail" ? { address, limit: input.limit ?? 20 } : { address };
}

/** Blake2b-256 of the tool name and its normalised input. */
export function requestDigest(tool: ToolName, input: ToolInput): string {
  const n = normalInput(tool, input);
  return core.blake2b.hash(core.utf8ToHex(JSON.stringify([tool, n.address ?? null, n.limit ?? null, n.tx ?? null])), 32);
}

/** The CIP-20 message: each line is at most 64 bytes, as the ledger requires of a metadata string. */
export function invoiceMemo(id: string, tool: ToolName, request: string): Invoice["memo"] {
  return { label: MEMO_LABEL, value: { msg: [MEMO_HEAD, `tool ${tool} invoice ${id}`, request] } };
}

/**
 * The tool, invoice id and request digest a transaction's CIP-20 message
 * names, or undefined. The metadata sits outside the body that the
 * transaction hash covers, so it is read only when its hash matches the one
 * the body commits to.
 */
export function readMemo(txCbor: string): { tool: string; invoice: string; request: string } | undefined {
  const tx = core.deserializeTx(txCbor);
  const aux = tx.auxiliaryData();
  const committed = tx.body().auxiliaryDataHash();
  if (!aux || !committed || core.blake2b.hash(aux.toCbor(), 32) !== String(committed)) return undefined;
  const meta = aux.metadata()?.metadata()?.get(BigInt(MEMO_LABEL));
  if (!meta) return undefined;
  const value = core.fromCardanoMetadatum(meta) as unknown;
  const msg = value instanceof Map ? value.get("msg") : undefined;
  if (!Array.isArray(msg) || msg.length !== 3 || (msg[0] !== MEMO_HEAD && !EARLIER_MEMO_HEADS.includes(String(msg[0])))) return undefined;
  const m = /^tool (\S+) invoice ([0-9a-f]{32})$/.exec(String(msg[1]));
  if (!m || !/^[0-9a-f]{64}$/.test(String(msg[2]))) return undefined;
  return { tool: m[1]!, invoice: m[2]!, request: String(msg[2]) };
}

export type PaymentVerdict = { ok: true; invoice: Invoice; paid: bigint } | { ok: false; reason: string };

/**
 * Whether a confirmed transaction pays for this request. `txCbor` must be the
 * transaction's own bytes, already checked to hash to `txHash`. `invoices`
 * holds the open (unserved) invoices; `used` the payments already served;
 * `now` is POSIX ms, against which an invoice past INVOICE_LIFE_MS is refused.
 */
export function checkPayment(args: {
  txHash: string;
  txCbor: string;
  tool: ToolName;
  input: ToolInput;
  invoices: ReadonlyMap<string, Invoice>;
  used: ReadonlySet<string>;
  now: number;
}): PaymentVerdict {
  const { txHash, txCbor, tool, input, invoices, used, now } = args;
  if (used.has(txHash)) return { ok: false, reason: "payment already used" };
  const memo = readMemo(txCbor);
  if (!memo) return { ok: false, reason: "the payment carries no tool-rent memo naming an invoice" };
  const invoice = invoices.get(memo.invoice);
  if (!invoice) return { ok: false, reason: "the payment's invoice is unknown or already served" };
  if (now > invoice.createdAt + INVOICE_LIFE_MS) return { ok: false, reason: "the payment's invoice has expired" };
  if (invoice.tool !== tool || memo.tool !== tool) return { ok: false, reason: `the payment's invoice is for the ${invoice.tool} tool, not ${tool}` };
  const request = requestDigest(tool, input);
  if (invoice.request !== request || memo.request !== request) return { ok: false, reason: "the payment's invoice is for another request" };
  const tx = core.deserializeTx(txCbor);
  // A transaction whose scripts failed pays only its collateral. This flag is
  // outside the hashed body: it is the chain provider's report of the block.
  if (!tx.isValid()) return { ok: false, reason: "the payment transaction failed phase-2 validation" };
  const paid = tx
    .body()
    .outputs()
    .filter((o) => o.address().toBech32() === invoice.payTo)
    .reduce((s, o) => s + o.amount().coin(), 0n);
  if (paid < BigInt(invoice.price)) return { ok: false, reason: `the payment sends ${paid} lovelace to the gateway; the invoice asks ${invoice.price}` };
  return { ok: true, invoice, paid };
}

// ------------------------------------------------------------ the tools

type Amount = { unit: string; quantity: string };

function totals(amounts: Amount[]): Map<string, bigint> {
  const t = new Map<string, bigint>();
  for (const a of amounts) t.set(a.unit, (t.get(a.unit) ?? 0n) + BigInt(a.quantity));
  return t;
}

const assetsOf = (t: Map<string, bigint>) =>
  Object.fromEntries([...t].filter(([u, q]) => u !== "lovelace" && q !== 0n).map(([u, q]) => [u, q.toString()]));

/** Chain read: an address's UTxOs and what they hold. */
export async function readAddress(provider: IFetcher, address: string) {
  const utxos = await readAddressUTxOs(provider, address);
  const t = totals(utxos.flatMap((u) => u.output.amount));
  return {
    address,
    lovelace: (t.get("lovelace") ?? 0n).toString(),
    assets: assetsOf(t),
    utxos: utxos.map((u) => ({
      txHash: u.input.txHash,
      index: u.input.outputIndex,
      amount: u.output.amount,
      ...(u.output.plutusData ? { inlineDatum: u.output.plutusData } : {}),
    })),
  };
}

/**
 * One row of a trail. "payment": an output to another address of a
 * transaction that spends only this address's outputs. "net": a transaction
 * that also spends other addresses' outputs (a vault refill the float pays
 * the network fee of, say), where outputs cannot be told apart by payer; the
 * row is what left this address net of what came back, with `to` empty, and
 * there is no row when nothing left net. "collateral": a transaction whose
 * scripts failed, where only collateral moved; the row is what this address
 * lost to it.
 */
export type TrailPayment = { time?: string; txHash: string; kind: "payment" | "net" | "collateral"; to: string; lovelace: string; assets: Record<string, string> };

type BlockfrostTxRef = { tx_hash: string; block_time?: number };
type BlockfrostTxUtxos = {
  hash: string;
  inputs: { address: string; amount: Amount[]; collateral?: boolean; reference?: boolean }[];
  outputs: { address: string; amount: Amount[]; collateral?: boolean }[];
};

/**
 * Spending trail: in the address's latest `limit` transactions that spend
 * from it, each output to another address (see TrailPayment for a
 * transaction that also spends other addresses). Change back to the address
 * is not a payment. A transaction whose scripts failed moved only its
 * collateral, so for it only the collateral inputs and the collateral return
 * count. Reads a Blockfrost-shaped provider (Blockfrost, Demeter's
 * Blockfrost-compatible port, Yaci Store).
 */
export async function addressTrail(provider: IFetcher, address: string, limit: number) {
  let refs: BlockfrostTxRef[];
  try {
    refs = (await provider.get(`addresses/${address}/transactions?count=${limit}&page=1&order=desc`)) as BlockfrostTxRef[];
  } catch (e) {
    // Blockfrost answers 404 for an address that has never been used.
    if (httpStatusOf(e) !== 404) throw e;
    refs = [];
  }
  if (!Array.isArray(refs)) throw new ToolFailure("The chain provider's answer was not a transaction list");
  const payments: TrailPayment[] = [];
  let spent = 0;
  for (const ref of refs) {
    // The hash goes into request paths and error messages: only a hash may.
    if (typeof ref?.tx_hash !== "string" || !/^[0-9a-f]{64}$/.test(ref.tx_hash)) throw new ToolFailure("The chain provider listed a transaction without a valid hash");
    const info = (await provider.get(`txs/${ref.tx_hash}`)) as { hash?: string; valid_contract?: boolean };
    const tx = (await provider.get(`txs/${ref.tx_hash}/utxos`)) as BlockfrostTxUtxos;
    if (info?.hash !== ref.tx_hash || tx?.hash !== ref.tx_hash) throw new ToolFailure(`The chain provider answered for another transaction than ${ref.tx_hash}`);
    if (typeof info.valid_contract !== "boolean") throw new ToolFailure(`The chain provider did not say whether ${ref.tx_hash} settled`);
    const valid = info.valid_contract;
    const inputs = tx.inputs.filter((i) => !i.reference && Boolean(i.collateral) !== valid);
    const outputs = tx.outputs.filter((o) => Boolean(o.collateral) !== valid);
    const from = inputs.filter((i) => i.address === address);
    if (from.length === 0) continue;
    spent++;
    const time = ref.block_time ? new Date(ref.block_time * 1000).toISOString() : undefined;
    if (!valid || inputs.some((i) => i.address !== address)) {
      const net = totals(from.flatMap((i) => i.amount));
      for (const [unit, q] of totals(outputs.filter((o) => o.address === address).flatMap((o) => o.amount))) {
        net.set(unit, (net.get(unit) ?? 0n) - q);
      }
      // Only what left net is a payment: a refill the float pays the fee of brings more in than it sends.
      const out = new Map([...net].filter(([, q]) => q > 0n));
      if (out.size > 0) {
        payments.push({ time, txHash: tx.hash, kind: valid ? "net" : "collateral", to: "", lovelace: (out.get("lovelace") ?? 0n).toString(), assets: assetsOf(out) });
      }
      continue;
    }
    const byRecipient = new Map<string, Amount[]>();
    for (const o of outputs.filter((o) => o.address !== address)) {
      byRecipient.set(o.address, [...(byRecipient.get(o.address) ?? []), ...o.amount]);
    }
    for (const [to, amounts] of byRecipient) {
      const t = totals(amounts);
      payments.push({ time, txHash: tx.hash, kind: "payment", to, lovelace: (t.get("lovelace") ?? 0n).toString(), assets: assetsOf(t) });
    }
  }
  return { address, transactionsRead: refs.length, transactionsSpending: spent, payments, csv: trailPaymentsCsv(payments) };
}

const csvCell = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

export function trailPaymentsCsv(rows: TrailPayment[]): string {
  const lines = rows.map((r) =>
    [r.time ?? "", r.txHash, r.kind, r.to, r.lovelace, Object.entries(r.assets).map(([u, q]) => `${q} ${u}`).join(" ")].map(csvCell).join(","),
  );
  return ["time,tx_hash,kind,to,lovelace,assets", ...lines].join("\n") + "\n";
}

export type ScriptVerdict = {
  purpose: string;
  index: number;
  /** The script that ran for this redeemer, when the transaction and chain name it. */
  scriptHash?: string;
  message: string;
  logs: string[];
};

type Credential = { type: number; hash: string };
const isScript = (c: unknown) => (c as Credential | undefined)?.type === core.CredentialType.ScriptHash;
const scriptCred = (c: unknown): string | undefined => (isScript(c) ? String((c as Credential).hash) : undefined);
/** The ledger orders credentials script hashes first, then by hash. */
const credOrder = (a: Credential, b: Credential) =>
  isScript(a) !== isScript(b) ? (isScript(a) ? -1 : 1) : a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0;
// The ledger's Voter order: committee, then DRep, then pool voters; within each, by credential.
const VOTER_RANK: Record<string, number> = { ccHotScriptHash: 0, ccHotKeyHash: 0, dRepScriptHash: 1, dRepKeyHash: 1, stakePoolKeyHash: 2 };

type Tx = ReturnType<typeof core.deserializeTx>;
type Spent = Map<string, ReturnType<Tx["body"]>["outputs"] extends () => (infer O)[] ? O : never>;
const refKey = (txId: unknown, index: number) => `${String(txId)}#${index}`;

/** Which script a redeemer runs: the spent output's, the withdrawal's, the policy's, the certificate's, the voter's or the proposal's. */
function scriptOf(tx: Tx, spent: Spent, tag: string, index: number): string | undefined {
  const body = tx.body().toCore();
  if (tag === "SPEND") {
    const input = [...body.inputs].sort((a, b) => (a.txId === b.txId ? a.index - b.index : a.txId < b.txId ? -1 : 1))[index];
    const out = input ? spent.get(refKey(input.txId, input.index)) : undefined;
    return out ? scriptCred(core.Address.fromBech32(out.address().toBech32()).getProps().paymentPart) : undefined;
  }
  if (tag === "REWARD") {
    const creds = (body.withdrawals ?? []).map((w) => {
      const props = core.Address.fromBech32(w.stakeAddress).getProps();
      return (props.delegationPart ?? props.paymentPart) as unknown as Credential;
    });
    return scriptCred(creds.sort(credOrder)[index]);
  }
  if (tag === "MINT") {
    const policies = [...new Set([...(body.mint?.keys() ?? [])].map((id) => String(id).slice(0, 56)))].sort();
    return policies[index];
  }
  if (tag === "CERT") {
    // Certificates are indexed as the body lists them. The authorising credential
    // is the stake credential (a vote delegation also names its DRep, which does
    // not sign), else the DRep's, else the committee cold credential.
    const cert = (body.certificates ?? [])[index] as unknown as { stakeCredential?: unknown; dRepCredential?: unknown; coldCredential?: unknown } | undefined;
    return cert ? scriptCred(cert.stakeCredential ?? cert.dRepCredential ?? cert.coldCredential) : undefined;
  }
  if (tag === "VOTE") {
    const voters = (body.votingProcedures ?? []).map((v) => v.voter as unknown as { __typename: string; credential: Credential });
    voters.sort((a, b) => (VOTER_RANK[a.__typename] ?? 3) - (VOTER_RANK[b.__typename] ?? 3) || credOrder(a.credential, b.credential));
    return scriptCred(voters[index]?.credential);
  }
  if (tag === "PROPOSE") {
    const action = (body.proposalProcedures ?? [])[index]?.governanceAction as unknown as { policyHash?: string } | undefined;
    return action?.policyHash ? String(action.policyHash) : undefined;
  }
  return undefined;
}

const OGMIOS_TAGS: Record<string, string> = { spend: "SPEND", mint: "MINT", publish: "CERT", withdraw: "REWARD", vote: "VOTE", propose: "PROPOSE" };

type OgmiosValidator = { purpose: string; index: number };
type OgmiosBudget = { validator: OgmiosValidator; budget: { memory: number; cpu: number } };
type OgmiosFailure = { validator: OgmiosValidator; error?: { code?: number; message?: string; data?: { validationError?: unknown; traces?: unknown } } };
type OgmiosAnswer = OgmiosBudget[] | { result?: OgmiosBudget[]; error?: { code: number; message: string; data?: unknown } };

/** Ogmios's code for a script that ran and failed; any other failure means the script was not judged. */
const SCRIPT_FAILED = 3012;

/**
 * Whether the chain provider itself serves public preprod, read from its
 * genesis, not from the network name it was configured with. Magic and start
 * time together, each in the form its API documents: Blockfrost (and Yaci
 * Store) answer an object of numbers; Koios a list of one row, its magic a
 * string and its start a number. A devnet that reuses preprod's magic alone
 * is refused.
 */
export async function servesPreprod(provider: IFetcher): Promise<boolean> {
  const g = (await provider.get("genesis")) as unknown;
  if (Array.isArray(g)) {
    const row = g[0] as { networkmagic?: unknown; systemstart?: unknown } | undefined;
    return g.length === 1 && row?.networkmagic === String(PREPROD_GENESIS.network_magic) && row?.systemstart === PREPROD_GENESIS.system_start;
  }
  const b = g as { network_magic?: unknown; system_start?: unknown } | null;
  return b?.network_magic === PREPROD_GENESIS.network_magic && b?.system_start === PREPROD_GENESIS.system_start;
}

/** A failure whose message this module wrote from values it checked, safe to show a caller. */
export class ToolFailure extends Error {}

/**
 * A failure as a caller may see it: a ToolFailure's own message, the
 * provider's HTTP status, or a fixed category. Any other error's text may be
 * the provider's (Mesh's errors carry its body and headers), so it stays in
 * the process.
 */
export function failureForCaller(err: unknown): string {
  if (err instanceof ToolFailure) return err.message;
  const status = httpStatusOf(err) ?? httpStatusOf((err as { cause?: unknown } | null)?.cause);
  if (status !== undefined) return `the chain provider answered HTTP ${status}`;
  return "the chain provider request failed";
}

/**
 * The outputs a transaction spends, reads or puts up as collateral, each read
 * from the transaction that made it, whose bytes are checked against its
 * hash. They are what the transaction is judged against, spent since or not.
 */
async function spentOutputs(provider: IFetcher, tx: Tx): Promise<Spent> {
  const body = tx.body().toCore();
  const refs = [...body.inputs, ...(body.referenceInputs ?? []), ...(body.collaterals ?? [])];
  const made = new Map<string, Tx>();
  const spent: Spent = new Map();
  for (const r of refs) {
    const id = String(r.txId);
    if (!made.has(id)) {
      const cbor = await txCbor(provider, id);
      if (!cbor) throw new ToolFailure(`The chain provider did not serve transaction ${id}, which made one of this transaction's inputs`);
      made.set(id, core.deserializeTx(cbor));
    }
    const out = ledgerOutput(made.get(id)!, r.index);
    if (!out) throw new ToolFailure(`Output ${r.index} of transaction ${id} never entered the ledger`);
    spent.set(refKey(id, r.index), out);
  }
  return spent;
}

/**
 * The output `index` of a confirmed transaction as the ledger made it. A
 * transaction whose scripts failed made none of its body outputs; its only
 * output is its collateral return, which the ledger numbers right after the
 * body outputs.
 */
function ledgerOutput(tx: Tx, index: number) {
  const body = tx.body();
  const outputs = body.outputs();
  if (tx.isValid()) return outputs[index];
  return index === outputs.length ? body.collateralReturn() : undefined;
}

/**
 * JSON text in which bigints are written as exact integers, as the ledger
 * counts them. Mesh's provider post sends a body that is already JSON text
 * unchanged.
 */
function exactJson(value: unknown): string {
  const marks: string[] = [];
  const text = JSON.stringify(value, (_k, v: unknown) => (typeof v === "bigint" ? `\u0000${marks.push(v.toString()) - 1}\u0000` : v));
  return text.replace(/"\\u0000(\d+)\\u0000"/g, (_m, i: string) => marks[Number(i)]!);
}

/** An output in the shape Blockfrost's utils/txs/evaluate/utxos takes. */
function blockfrostUtxo(ref: string, out: Spent extends Map<string, infer O> ? O : never): unknown {
  const [txId, index] = ref.split("#");
  const c = out.toCore();
  // Amounts stay bigints, written exactly by exactJson: a Number would round
  // a token quantity above 2^53 and change what a script compares.
  const assets: Record<string, bigint> = {};
  for (const [id, q] of c.value.assets ?? []) assets[`${String(id).slice(0, 56)}.${String(id).slice(56)}`] = BigInt(q);
  const o: Record<string, unknown> = { address: c.address, value: { coins: BigInt(c.value.coins), assets } };
  const datum = out.datum();
  if (datum?.asInlineData()) o.datum = datum.asInlineData()!.toCbor();
  else if (datum?.asDataHash()) o.datum_hash = String(datum.asDataHash());
  const script = out.scriptRef();
  if (script) {
    const v3 = script.asPlutusV3();
    const v2 = script.asPlutusV2();
    const v1 = script.asPlutusV1();
    if (v3) o.script = { "plutus:v3": v3.rawBytes() };
    else if (v2) o.script = { "plutus:v2": v2.rawBytes() };
    else if (v1) o.script = { "plutus:v1": v1.rawBytes() };
    // Leaving a native reference script out would change the output the
    // scripts see, so the check stops instead of judging a different one.
    else throw new ToolFailure(`Input ${ref} carries a native reference script, which this tool cannot pass to the node`);
  }
  return [{ txId, index: Number(index) }, o];
}

/**
 * Transaction check: evaluate every script of an unsigned transaction on a
 * node, through a Blockfrost-shaped provider's utils/txs/evaluate/utxos
 * (Ogmios 6 answers), without submitting. The outputs it spends are given
 * from their own transactions' checked bytes, so a transaction is judged
 * even after one of its inputs is spent (by the payment for this check, say).
 * "accepted" when every script passes, "no-scripts" when there is none to
 * run, "refused" with each failing script and the node's diagnosis. Anything
 * else (a signed transaction, an output that cannot be read, a provider
 * failure) throws, so a caller that was paid can let the request try again.
 */
export async function checkTransaction(provider: IFetcher, txCbor: string) {
  const tx = core.deserializeTx(txCbor);
  if (isSigned(tx)) throw new ToolFailure("The transaction carries signatures; this tool checks unsigned transactions only");
  const txHash = tx.getId();
  const spent = await spentOutputs(provider, tx);
  const tagOf = (v: OgmiosValidator) => {
    const tag = OGMIOS_TAGS[v?.purpose];
    if (!tag || !Number.isInteger(v.index)) throw new ToolFailure(`The node named a redeemer this tool cannot read (purpose ${typeof v?.purpose === "string" ? v.purpose.slice(0, 16).replace(/[^a-z]/g, "") : "unknown"})`);
    return tag;
  };
  const post = (provider as unknown as { post?(url: string, body: unknown): Promise<unknown> }).post;
  if (!post) throw new ToolFailure("This chain provider cannot evaluate transactions");
  const answer = (await post.call(
    provider,
    "utils/txs/evaluate/utxos?version=6",
    exactJson({ cbor: txCbor, additionalUtxoSet: [...spent].map(([ref, out]) => blockfrostUtxo(ref, out)) }),
  )) as OgmiosAnswer;
  const result = Array.isArray(answer) ? answer : answer?.result;
  if (Array.isArray(result)) {
    return {
      verdict: result.length === 0 ? ("no-scripts" as const) : ("accepted" as const),
      txHash,
      scripts: result.map(({ validator, budget }) => {
        const tag = tagOf(validator);
        return { purpose: tag, index: validator.index, scriptHash: scriptOf(tx, spent, tag, validator.index), budget: { mem: budget.memory, steps: budget.cpu } };
      }),
    };
  }
  const error = Array.isArray(answer) ? undefined : answer?.error;
  // 3010: some scripts could not pass; its data lists each redeemer and why.
  const listed = error?.code === 3010 && Array.isArray(error.data) ? (error.data as OgmiosFailure[]) : [];
  if (listed.length === 0 || !listed.every((f) => f.error?.code === SCRIPT_FAILED)) {
    // The node's own words stay out: only its numeric codes are shown.
    const codes = listed.length > 0 ? listed.map((f) => f.error?.code) : [error?.code];
    const shown = codes.map((c) => (Number.isSafeInteger(c) ? String(c) : "unknown")).join(", ");
    throw new ToolFailure(`The node could not run the transaction's scripts (Ogmios code ${shown})`);
  }
  const failures: ScriptVerdict[] = listed.map(({ validator, error: e }) => {
    const tag = tagOf(validator);
    const traces = Array.isArray(e?.data?.traces) ? (e.data.traces as unknown[]).map(String) : [];
    const diagnosis = typeof e?.data?.validationError === "string" ? e.data.validationError : "";
    return {
      purpose: tag,
      index: validator.index,
      scriptHash: scriptOf(tx, spent, tag, validator.index),
      message: (diagnosis ? `${e?.message ?? ""} ${diagnosis}` : String(e?.message ?? "")).trim().slice(0, 800),
      logs: traces.slice(0, 20),
    };
  });
  return { verdict: "refused" as const, txHash, failures };
}

/** Whether a transaction carries key or bootstrap signatures. */
export function isSigned(tx: Tx): boolean {
  const w = tx.witnessSet();
  return (w.vkeys()?.size() ?? 0) > 0 || (w.bootstraps()?.size() ?? 0) > 0;
}

// ------------------------------------------------------------ renting

export type RentOptions = {
  /** The gateway's base URL, such as http://127.0.0.1:4403. */
  gatewayUrl: string;
  /** The only address this agent pays a tool invoice to. */
  payTo: string;
  /** The network the vault is on, as the gateway names it; renting runs on preprod only. */
  network: string;
  /** The most, in lovelace, one call may cost. */
  maxPrice: bigint;
  /** Resolves once a submitted transaction can be read; vault_pay's wait. */
  wait: (txHash: string) => Promise<void>;
  /** Resolves once the payment is in a block. */
  confirmed: (txHash: string) => Promise<void>;
};

export type RentResult =
  | { status: "rented"; tool: ToolName; result: unknown; receipt: { paymentTx: string; invoice: string; request: string; price: string }; refill?: unknown }
  | { status: "needs-cosign"; pendingId: string; note: string }
  | { status: "refill-unconfirmed"; refillTx: string; note: string }
  | { status: "paid-not-served"; paymentTx: string; invoice?: string; gatewayStatus: number; gatewayAnswer: unknown; note: string; refill?: unknown }
  | { status: "refused"; reason: string };

function toolRequest(gatewayUrl: string, tool: ToolName, input: ToolInput): { url: string; init: RequestInit } {
  const n = normalInput(tool, input);
  const base = gatewayUrl.replace(/\/+$/, "");
  if (tool === "tx-check") {
    return { url: `${base}/tools/tx-check`, init: { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ tx: n.tx }) } };
  }
  const q = new URLSearchParams({ address: n.address ?? "" });
  if (tool === "trail") q.set("limit", String(n.limit));
  return { url: `${base}/tools/${tool}?${q}`, init: { method: "GET" } };
}

async function answerOf(r: Response): Promise<unknown> {
  const text = await r.text();
  try {
    return JSON.parse(text);
  } catch {
    return text.slice(0, 500);
  }
}

/** The gateway's free catalog. */
export async function listTools(gatewayUrl: string): Promise<CatalogEntry[]> {
  const r = await fetch(`${gatewayUrl.replace(/\/+$/, "")}/tools`);
  if (!r.ok) throw new Error(`The tool gateway answered ${r.status} for its catalog`);
  return ((await r.json()) as { tools: CatalogEntry[] }).tools;
}

/**
 * Rent one call of a tool: ask, check the invoice, pay it from the float with
 * its memo through AgentClient.pay, then claim the answer with the payment.
 * The vault's rules govern a refill a short float makes first; a payment from
 * a funded float is bounded by the invoice checks here (address, network,
 * request and price cap). With
 * `paymentTx` given (even empty), only claim with a payment already made for
 * this request; never pay. Preprod only, and ADA vaults only: an invoice is
 * priced in lovelace, and the pay path pays in the vault's budget asset.
 */
export async function rentTool(client: AgentClient, opts: RentOptions, tool: ToolName, input: ToolInput, paymentTx?: string): Promise<RentResult> {
  const { url, init } = toolRequest(opts.gatewayUrl, tool, input);
  // Once a payment is sent, every outcome carries its hash: the payer needs it to claim again, never to pay twice.
  const request = requestDigest(tool, input);
  const claim = async (txHash: string, invoice?: { id: string; price: string }): Promise<RentResult> => {
    const unserved = (gatewayStatus: number, gatewayAnswer: unknown): RentResult => ({
      status: "paid-not-served",
      paymentTx: txHash,
      invoice: invoice?.id,
      gatewayStatus,
      gatewayAnswer,
      note: "The payment was sent, but no answer was received for it (gatewayAnswer says why). Do not pay again: call tool_rent with the same input and this paymentTx to claim it.",
    });
    let r: Response;
    let answer: { result?: unknown; receipt?: { paymentTx?: unknown; invoice?: unknown; request?: unknown; price?: unknown } };
    try {
      r = await fetch(url, { ...init, headers: { ...(init.headers as Record<string, string> | undefined), "x-payment-tx": txHash } });
      answer = (await answerOf(r)) as typeof answer;
    } catch (e) {
      return unserved(0, `no answer: ${e instanceof Error ? e.message : String(e)}`);
    }
    const body = answer && typeof answer === "object" ? (answer as typeof answer & { tool?: unknown }) : undefined;
    const receipt = body?.receipt;
    // Served only when the answer is for this payment, this tool, this request and, when known, this invoice at its price.
    const matches =
      r.status === 200 &&
      body !== undefined &&
      "result" in body &&
      body.tool === tool &&
      receipt?.paymentTx === txHash &&
      receipt.request === request &&
      typeof receipt.invoice === "string" &&
      typeof receipt.price === "string" &&
      (invoice === undefined || (receipt.invoice === invoice.id && receipt.price === invoice.price));
    if (matches) {
      return { status: "rented", tool, result: body!.result, receipt: { invoice: receipt!.invoice as string, request, price: receipt!.price as string, paymentTx: txHash } };
    }
    return unserved(r.status, answer);
  };
  if (opts.network !== "preprod" || client.vault.input.network !== "preprod") {
    return { status: "refused", reason: "tools are rented on preprod only" };
  }
  if (paymentTx !== undefined) {
    if (!/^[0-9a-f]{64}$/.test(paymentTx)) return { status: "refused", reason: "paymentTx must be a transaction hash; nothing was paid" };
    return claim(paymentTx);
  }
  let preprod: boolean;
  try {
    preprod = await servesPreprod(client.vault.input.provider);
  } catch (e) {
    return { status: "refused", reason: `could not read which network the chain provider serves: ${failureForCaller(e)}` };
  }
  if (!preprod) return { status: "refused", reason: "the chain provider does not serve preprod; tools are rented on preprod only" };
  if (unitOf(client.vault.deployment.budget) !== "lovelace") {
    return { status: "refused", reason: "this vault's budget is a token; tool invoices are paid in lovelace, so this vault cannot rent tools" };
  }
  let ask: Response;
  let asked: Partial<Invoice> & { error?: string; invoice?: string };
  try {
    ask = await fetch(url, init);
    asked = (await answerOf(ask)) as typeof asked;
  } catch (e) {
    return { status: "refused", reason: `the gateway did not answer: ${e instanceof Error ? e.message : String(e)}` };
  }
  if (ask.status !== 402 || !asked || typeof asked !== "object") {
    return { status: "refused", reason: `the gateway answered ${ask.status} without an invoice: ${JSON.stringify(asked).slice(0, 300)}` };
  }
  const invoice = { ...asked, id: asked.invoice } as Partial<Invoice>;
  if (invoice.payTo !== opts.payTo) return { status: "refused", reason: `the gateway asks to be paid at ${invoice.payTo}, not the configured gateway address` };
  if (invoice.unit !== "lovelace" || invoice.network !== opts.network) {
    return { status: "refused", reason: `the gateway asks for ${invoice.unit} on ${invoice.network}; this agent pays lovelace on ${opts.network}` };
  }
  if (invoice.tool !== tool) return { status: "refused", reason: `the invoice is for the ${invoice.tool} tool, not ${tool}` };
  if (invoice.request !== request) return { status: "refused", reason: "the invoice is for another request than the one asked" };
  if (!/^[0-9]+$/.test(invoice.price ?? "")) return { status: "refused", reason: "the invoice has no price" };
  const price = BigInt(invoice.price!);
  if (price > opts.maxPrice) return { status: "refused", reason: `the tool costs ${price} lovelace, above this agent's cap of ${opts.maxPrice}` };
  if (!/^[0-9a-f]{32}$/.test(invoice.id ?? "")) return { status: "refused", reason: "the invoice has no id" };
  // The agent writes the memo from its own reading of the invoice, never the
  // gateway's text, so it carries only the invoice id and this request's digest.
  const memo = invoiceMemo(invoice.id!, tool, request);
  const paid: PayResult = await client.pay(opts.payTo, price, opts.wait, { memo: { label: memo.label, value: memo.value as MetadataValueInput } });
  if (paid.status === "needs-cosign") {
    return { status: "needs-cosign", pendingId: paid.pending.id, note: "The float needs a refill above the co-sign amount; rent again once the owner has approved it." };
  }
  if (paid.status === "refill-unconfirmed") {
    return { status: "refill-unconfirmed", refillTx: paid.refill.txHash, note: "The refill was sent but not seen in a block in time; nothing was paid. Rent again once it shows." };
  }
  try {
    await opts.confirmed(paid.txHash);
  } catch {
    // The gateway waits for the payment itself; a claim it cannot confirm comes back as paid-not-served.
  }
  const result = await claim(paid.txHash, { id: invoice.id!, price: invoice.price! });
  return paid.refill && (result.status === "rented" || result.status === "paid-not-served") ? { ...result, refill: paid.refill } : result;
}
