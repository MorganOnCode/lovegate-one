// What the live demo agent does in a round, apart from the chain reads that
// decide it, so the order of its choices can be checked on its own.

import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";

import { resolveTxHash } from "@meshsdk/core";

export const ADA = 1_000_000n;

// The float pays each refill's own network fee and change (about 3.3 test ADA
// on preprod, fee bound included). A call that would leave less strands it:
// once an unanswered co-sign request expires, no refill can be built at all.
export const FLOAT_FEE_RESERVE = 4n * ADA;

// The most a call's payment can cost in network fee: it is a plain wallet
// transaction with no scripts, so at most minFeeA * maxTxSize + minFeeB.
// Preprod's parameters (44, 16384, 155381) give 0.876277 ADA; a call
// measured on the live float cost 0.17 ADA.
export const PAYMENT_FEE_BOUND = 1n * ADA;

export type RoundStep = "probe-frozen" | "wait-for-owner" | "refill-reserve" | "ask-cosign" | "buy";

export function roundStep(s: { frozen: boolean; waiting: boolean; round: number; cosignEvery: number; float: bigint; price: bigint }): RoundStep {
  if (s.frozen) return "probe-frozen";
  if (s.waiting) return "wait-for-owner";
  if (s.float < s.price + PAYMENT_FEE_BOUND + FLOAT_FEE_RESERVE) return "refill-reserve";
  if ((s.round - 2) % s.cosignEvery === 0) return "ask-cosign";
  return "buy";
}

/** Whether paying `price` with a built payment's `fee` leaves the float its reserve. */
export function keepsReserve(float: bigint, price: bigint, fee: bigint): boolean {
  return float - price - fee >= FLOAT_FEE_RESERVE;
}

/**
 * Build a call's payment from one read of the float's outputs (`payer`, the
 * snapshot `build` spends) and sign it only when those outputs, less the
 * price and the built payment's own fee, keep the reserve. A build from a
 * snapshot has no wallet to sign with, so `sign` names the agent's.
 */
export async function signCallKeepingReserve<T extends { fee: bigint | string }>(
  payer: { readonly utxos: readonly { readonly value: { readonly lovelace: bigint } }[] },
  price: bigint,
  build: () => Promise<T>,
  sign: (built: T) => Promise<unknown>,
): Promise<{ signed: T } | { refused: { held: bigint; fee: bigint } }> {
  const held = payer.utxos.reduce((sum, u) => sum + u.value.lovelace, 0n);
  // A payment with an end of validity can be known to have lapsed (settle).
  const parts = [output({ address: to, value: [{ unit: "lovelace", quantity: price.toString() }] }), validity({ until: Date.now() + PAYMENT_TTL_MS })];
  const built = await builder.build(parts, { payer });
  const fee = BigInt(built.fee);
  if (!keepsReserve(held, price, fee)) return { refused: { held, fee } };
  await sign(built);
  return { signed: built };
}

/**
 * Whether a lookup of a transaction that failed says it is not on chain:
 * only a 404 does. Any other failure leaves it unknown (null).
 */
export function absentOrUnknown(err: unknown): false | null {
  let status = Number.NaN;
  try {
    status = Number(JSON.parse(String(err))?.status);
  } catch {
    // not Mesh's JSON error text: unknown
  }
  return status === 404 ? false : null;
}

/**
 * A refill the agent sent and has not seen land. Its hash is held from the
 * moment its bytes go to the submitter, before the submit can answer or fail,
 * and while it is held the agent builds no other refill: it is released only
 * once the chain shows it, or once its validity has ended with the chain
 * showing it absent. A lookup that fails proves nothing and keeps it held.
 * With `file`, the hold outlives the process: a restart picks it up again.
 */
export class RefillHold {
  private held: { txHash: string; until: number } | undefined;
  private dispatched: string | undefined;

  /**
   * `validityMs` bounds how long a refill can still land after the chain
   * time read just before its submit (its validity, with a margin; the
   * build read the chain's time no later). Both that read and every
   * comparison use `chainNow`, the chain's own clock, never this computer's.
   */
  constructor(
    private readonly validityMs: number,
    private readonly chainNow: () => Promise<number>,
    private readonly file?: string,
  ) {
    if (file && existsSync(file)) this.held = JSON.parse(readFileSync(file, "utf8"));
  }

  get open(): { txHash: string; until: number } | undefined {
    return this.held;
  }

  private set(held: { txHash: string; until: number } | undefined): void {
    this.held = held;
    if (!this.file) return;
    if (held) writeFileSync(this.file, JSON.stringify(held));
    else rmSync(this.file, { force: true });
  }

  /**
   * The provider a refill is built and submitted through: every submit is
   * held by its hash first. A lost answer, a timeout or a 5xx after the bytes
   * left cannot tell whether the transaction reached the node. When the
   * chain's time cannot be read, nothing is sent.
   */
  watch<P extends { submitTx(tx: string): Promise<string> }>(provider: P): P {
    return new Proxy(provider, {
      get: (target, prop) => {
        if (prop === "submitTx") {
          return async (tx: string) => {
            const txHash = resolveTxHash(tx);
            this.dispatching(txHash, await this.chainNow());
            return target.submitTx(tx);
          };
        }
        const v = Reflect.get(target, prop, target);
        return typeof v === "function" ? v.bind(target) : v;
      },
    });
  }

  /** A refill's bytes are about to go to the submitter, at chain time `now`. */
  dispatching(txHash: string, now: number): void {
    this.dispatched = txHash;
    this.set({ txHash, until: now + this.validityMs });
  }

  /**
   * Send one refill through `request`. A failure after its bytes were
   * dispatched is an unknown outcome, already held; one before is rethrown.
   */
  async send<R>(request: () => Promise<R>): Promise<R | { status: "unknown"; txHash: string }> {
    this.dispatched = undefined;
    try {
      return await request();
    } catch (err) {
      if (this.dispatched === undefined) throw err;
      return { status: "unknown", txHash: this.dispatched };
    }
  }

  /** The held refill was seen landing. */
  landed(): void {
    this.set(undefined);
  }

  /**
   * Read-only reconciliation before a round spends anything: "none" when
   * nothing is held, "landed" or "lapsed" when the held refill settled (and
   * is released), "pending" while it may still land or cannot be read.
   */
  async check(
    seen: (txHash: string) => Promise<boolean | null>,
  ): Promise<{ state: "none" } | { state: "landed" | "lapsed" | "pending"; txHash: string }> {
    if (!this.held) return { state: "none" };
    const { txHash, until } = this.held;
    const shown = await seen(txHash);
    const state = shown === true ? "landed" : shown === false && (await this.chainNow()) > until ? "lapsed" : "pending";
    if (state !== "pending") this.set(undefined);
    return { state, txHash };
  }

  /**
   * One round's spending, behind the hold: while a refill is held, `spend`
   * is not called and the round only reports it.
   */
  async gate<T>(
    seen: (txHash: string) => Promise<boolean | null>,
    spend: (settled: { state: "none" | "landed" | "lapsed"; txHash?: string }) => Promise<T>,
  ): Promise<{ state: "pending"; txHash: string } | { state: "spent"; value: T }> {
    const held = await this.check(seen);
    if (held.state === "pending") return { state: "pending", txHash: held.txHash };
    return { state: "spent", value: await spend(held as { state: "none" | "landed" | "lapsed"; txHash?: string }) };
  }
}

/**
 * The refill to ask for when the float is near its reserve: the co-sign
 * amount, and never less than a call with its fee plus the reserve, so it is
 * positive whatever the co-sign amount (zero included); cut to what the
 * budget left can pay with its protocol fee (`outflowOf`, the vault's quote),
 * as long as it is still that least refill. Null when no such refill fits. Whether it needs the owner is the quote's to say.
 */
export async function reserveRefill(
  s: { cosignAbove: bigint; price: bigint; budgetLeft: bigint },
  outflowOf: (amount: bigint) => Promise<bigint>,
): Promise<bigint | null> {
  const least = s.price + PAYMENT_FEE_BOUND + FLOAT_FEE_RESERVE;
  const wanted = s.cosignAbove > least ? s.cosignAbove : least;
  if ((await outflowOf(wanted)) <= s.budgetLeft) return wanted;
  // The fee on the whole budget left is at least the fee on any smaller amount.
  const most = s.budgetLeft - ((await outflowOf(s.budgetLeft)) - s.budgetLeft);
  // The float also pays the refill's own network fee, so less than the least
  // refill could leave it unable to pay a call while spending the last budget.
  return most >= least && (await outflowOf(most)) <= s.budgetLeft ? most : null;
}

/**
 * Follow a refill the agent sent until it lands, in the lines the console's
 * status feed reads (live-status.ts), the same for every refill the agent
 * sends: its hash, amount and protocol fee once sent; landed once the chain
 * shows it; and, when it is not seen in time, its outcome unknown, never a
 * refusal. True once it landed.
 */
export async function landRefill(
  log: (line: string) => void,
  wait: (txHash: string) => Promise<void>,
  r: { txHash: string; amount: bigint; fee: bigint },
  ada: (q: bigint) => string,
): Promise<boolean> {
  log(`refilling the float with ${ada(r.amount)} from the vault, fee ${ada(r.fee)}: ${r.txHash}`);
  try {
    await wait(r.txHash);
  } catch (err) {
    console.error(`waiting for refill ${r.txHash}: ${quietFailure(err)}`);
    log(`sent a refill of the float (${r.txHash}) but did not see it land in time; no payment this round`);
    return false;
  }
  log(`refilled the float from the vault: ${r.txHash}`);
  return true;
}

const PAYMENT_TTL_MS = 10 * 60_000;

// After a transaction's end of validity, how long a public indexer may still
// lag before "not on chain" is taken as never: the margin Mesh's plans use.
export const LAPSE_MARGIN_MS = 10 * 60_000;

/** What the agent means a submit to be, given before it sends anything. */
export type Intent = { kind: "payment" | "refill"; amount: bigint; fee: bigint };

/**
 * A transaction this agent handed to the provider whose outcome it has not
 * settled, kept on disk from just before the submit, so neither a failed
 * read nor a restart lets the agent spend the same float or vault outputs a
 * second time, and a late confirmation is still counted once.
 */
export type Unsettled = {
  txHash: string;
  /** From when it can no longer land; null when it has no end of validity. */
  until: number | null;
  kind: Intent["kind"];
  amount: string;
  fee: string;
  /** The outputs it spends, as hash#index. */
  inputs: string[];
  /** What it pays, by address and lovelace. */
  outputs: { address: string; lovelace: string }[];
  /** Its confirmation is already in the log: settling it only waits for the address indexes. */
  reported?: boolean;
};

/** The record of a preprod transaction about to be submitted, from its bytes and its intent. */
export function unsettledOf(cbor: string, intent: Intent): Unsettled {
  const body = core.deserializeTx(cbor).body();
  const ttl = body.ttl();
  return {
    txHash: resolveTxHash(cbor),
    until: ttl === undefined ? null : slotToBeginUnixTime(Number(ttl), SLOT_CONFIG_NETWORK.preprod),
    kind: intent.kind,
    amount: intent.amount.toString(),
    fee: intent.fee.toString(),
    inputs: body.inputs().values().map((i) => `${i.transactionId()}#${i.index()}`),
    outputs: body.outputs().map((o) => ({ address: o.address().toBech32(), lovelace: o.amount().coin().toString() })),
  };
}

/** The chain reads settling needs; each throws when the chain cannot be read. */
export type SettleReads = {
  /** The transaction as the chain shows it, or null when it does not show it. */
  tx(txHash: string): Promise<{ valid: boolean; inputs: string[]; outputs: { index: number; address: string; spentBy: string | null }[] } | null>;
  /** The outputs an address holds now, as hash#index; a failed read throws, never answers empty. */
  utxosAt(address: string): Promise<string[]>;
  /** The chain's time at its latest block, in ms. */
  now(): Promise<number>;
};

/**
 * Where an unsettled transaction stands, read where the next round reads:
 * - landed: the chain shows it with its scripts passed and exactly the
 *   outputs it was signed with, and at each `watched` address (the float and
 *   the vault) the index lists none of the outputs it spent and every output
 *   the signed transaction made there (none the chain says was spent), or
 *   for one the chain says a later valid transaction spent, which the chain
 *   shows spending it, every output that later transaction made at a watched
 *   address, one of them at the same address, and none of that later
 *   transaction's inputs either; balances read now count it;
 * - lagging: it landed, but an address index is behind it;
 * - failed: the chain shows it with its scripts failed: only its collateral moved;
 * - lapsed: the chain's own time is a margin past its end of validity and it
 *   is still not shown, while the same lookup shows the transaction that made
 *   its first input (so the lookup can see transactions at all);
 * - open: not shown yet, and it may still land.
 * A read that fails, or a listing that disagrees with what was signed,
 * throws, and the transaction stays unsettled.
 */
export async function settle(u: Unsettled, chain: SettleReads, watched: string[]): Promise<"landed" | "lagging" | "failed" | "lapsed" | "open"> {
  const shown = await chain.tx(u.txHash);
  if (shown === null) {
    if (u.until === null) return "open";
    const now = await chain.now();
    if (!Number.isFinite(now)) throw new UnusableAnswer("the chain's time could not be read");
    if (now < u.until + LAPSE_MARGIN_MS) return "open";
    const source = u.inputs[0]?.split("#")[0];
    if (!source || (await chain.tx(source)) === null) throw new UnusableAnswer("the transaction lookup does not show the transaction its input came from either");
    return "lapsed";
  }
  if (!shown.valid) return "failed";
  const listed = u.outputs.map((o, index) => ({ ...o, shown: shown.outputs.find((x) => x.index === index) }));
  if (shown.outputs.length !== u.outputs.length || listed.some((o) => o.shown?.address !== o.address)) {
    throw new UnusableAnswer("the chain's outputs for the transaction do not match the ones it was signed with");
  }
  const held = new Map<string, string[]>();
  for (const address of watched) held.set(address, await chain.utxosAt(address));
  // What was spent must be gone from every watched listing, the spends of a
  // later transaction that stands in for an output included.
  const consumed = [...u.inputs];
  for (const [index, o] of listed.entries()) {
    const there = held.get(o.address);
    if (!there) continue;
    const spender = o.shown!.spentBy;
    // An output listed at its address while the chain says it was spent is
    // two views that disagree: neither balance can be trusted yet.
    if (there.includes(`${u.txHash}#${index}`)) {
      if (spender !== null) return "lagging";
      continue;
    }
    if (spender === null) return "lagging";
    const next = await chain.tx(spender);
    if (!next?.valid || !next.inputs.includes(`${u.txHash}#${index}`)) return "lagging";
    consumed.push(...next.inputs);
    // The same rule one step on: every output it made at a watched address
    // is listed there and none the chain says was spent.
    for (const x of next.outputs) {
      const at = held.get(x.address);
      if (at && (x.spentBy !== null || !at.includes(`${spender}#${x.index}`))) return "lagging";
    }
    if (!next.outputs.some((x) => x.address === o.address)) return "lagging";
  }
  if ([...held.values()].some((at) => consumed.some((i) => at.includes(i)))) return "lagging";
  return "landed";
}

/** A chain answer `chainReads` could not use, in its own fixed words, which a log may show. */
class UnusableAnswer extends Error {}

// The kinds and codes of failure a log may name; any other is "other", as a
// name or code can be any text an error carries.
const FAILURE_NAMES = new Set(["Error", "TypeError", "SyntaxError", "RangeError", "AggregateError", "AbortError", "TimeoutError", "AxiosError", "TxPlanError"]);
const FAILURE_CODES = new Set([
  "ECONNRESET", "ECONNREFUSED", "ECONNABORTED", "ETIMEDOUT", "ENOTFOUND", "EAI_AGAIN", "EPIPE", "EACCES", "EPERM", "EROFS", "ENOENT", "ENOSPC",
  "ERR_NETWORK", "ERR_BAD_RESPONSE", "ERR_BAD_REQUEST", "ERR_CANCELED", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET",
]);

/** The HTTP status a Mesh provider error carries as JSON text ({"status":404,…}), if any. */
function httpStatus(err: unknown): number | null {
  try {
    const status = JSON.parse(err instanceof Error ? err.message : String(err))?.status;
    return Number.isInteger(status) && status >= 100 && status <= 599 ? status : null;
  } catch {
    return null;
  }
}

/** A failure as a status or a fixed category, never the provider's own words, for a log. */
export function quietFailure(err: unknown): string {
  if (err instanceof UnusableAnswer) return err.message;
  const status = httpStatus(err);
  if (status !== null) return `HTTP ${status}`;
  const e = err as { name?: unknown; code?: unknown };
  const name = typeof e?.name === "string" && FAILURE_NAMES.has(e.name) ? e.name : "other";
  return typeof e?.code === "string" && FAILURE_CODES.has(e.code) ? `${name} ${e.code}` : name;
}

type Row = { address?: unknown; tx_hash?: unknown; output_index?: unknown; outputIndex?: unknown; collateral?: unknown; reference?: unknown; consumed_by_tx?: unknown };
type KoiosTx = {
  tx_hash?: unknown;
  valid_contract?: unknown;
  inputs?: { tx_hash?: unknown; tx_index?: unknown }[];
  outputs?: { payment_addr?: { bech32?: unknown }; tx_index?: unknown }[];
};

/** Whether `provider` is Mesh's Koios provider, which reads by POST (as readAddressUTxOs tells them apart). */
function isKoios(provider: IFetcher): boolean {
  return String((provider as unknown as { _axiosInstance?: { defaults?: { baseURL?: string } } })._axiosInstance?.defaults?.baseURL ?? "").includes("koios");
}

/**
 * The reads `settle` needs, through a Blockfrost-compatible API (Blockfrost,
 * Demeter, Yaci Store): the transaction's script validity and outputs as the
 * chain shows them, address listings that fail closed (readAddressUTxOs), and
 * the chain's own time. Blockfrost says valid_contract and marks spent and
 * collateral outputs; Yaci Store says invalid and lists only the outputs
 * proper, none marked spent. Koios (public preprod) answers tx_info by POST,
 * with an empty list for a transaction it does not show.
 */
export function chainReads(provider: IFetcher): SettleReads {
  const koios = isKoios(provider);
  return {
    async tx(txHash) {
      if (koios) {
        const answer: KoiosTx[] = await (provider as unknown as { post(url: string, body: unknown): Promise<KoiosTx[]> }).post("tx_info", {
          _tx_hashes: [txHash],
          _inputs: true,
          _metadata: false,
          _assets: false,
          _withdrawals: false,
          _certs: false,
          _scripts: false,
          _bytecode: false,
        });
        if (!Array.isArray(answer)) throw new UnusableAnswer("the transaction lookup answered something else");
        if (answer.length === 0) return null;
        const tx = answer[0]!;
        if (tx.tx_hash !== txHash) throw new UnusableAnswer("the transaction lookup answered for another transaction");
        // A row without valid_contract: Mesh's own lookup reads it from the
        // transaction's CBOR in the same block, or leaves it unknown.
        const valid =
          typeof tx.valid_contract === "boolean"
            ? tx.valid_contract
            : (await (provider as unknown as { fetchTxInfo(h: string): Promise<{ validContract?: unknown }> }).fetchTxInfo(txHash)).validContract;
        if (typeof valid !== "boolean") throw new UnusableAnswer("the transaction lookup did not say whether its scripts passed");
        if (!Array.isArray(tx.outputs) || !Array.isArray(tx.inputs)) throw new UnusableAnswer("the transaction's outputs were not listed");
        // Koios names no spender of an output: each is looked for where it was made.
        return { valid, inputs: tx.inputs.map((i) => `${String(i.tx_hash)}#${String(i.tx_index)}`), outputs: tx.outputs.map((o) => outputOf(o.tx_index, o.payment_addr?.bech32, null)) };
      }
      let tx: { hash?: unknown; valid_contract?: unknown; invalid?: unknown };
      try {
        tx = await provider.get(`txs/${txHash}`);
      } catch (err) {
        if (httpStatus(err) === 404) return null;
        throw err;
      }
      if (tx?.hash !== txHash) throw new UnusableAnswer("the transaction lookup answered for another transaction");
      const valid = typeof tx.valid_contract === "boolean" ? tx.valid_contract : typeof tx.invalid === "boolean" ? !tx.invalid : null;
      if (valid === null) throw new UnusableAnswer("the transaction lookup did not say whether its scripts passed");
      const utxos: { inputs?: Row[]; outputs?: Row[] } = await provider.get(`txs/${txHash}/utxos`);
      if (!Array.isArray(utxos?.outputs) || !Array.isArray(utxos.inputs)) throw new UnusableAnswer("the transaction's outputs were not listed");
      return {
        valid,
        inputs: utxos.inputs.filter((i) => i.collateral !== true && i.reference !== true).map((i) => `${String(i.tx_hash)}#${String(i.output_index ?? i.outputIndex)}`),
        outputs: utxos.outputs
          .filter((o) => o.collateral !== true)
          .map((o) => outputOf(o.output_index ?? o.outputIndex, o.address, typeof o.consumed_by_tx === "string" ? o.consumed_by_tx : null)),
      };
    },
    async utxosAt(address) {
      return (await readAddressUTxOs(provider, address)).map((u) => `${u.input.txHash}#${u.input.outputIndex}`);
    },
    now: () => chainTime(provider),
  };
}

/** One listed output, refused when its index or address is missing rather than read as some other value. */
function outputOf(index: unknown, address: unknown, spentBy: string | null): { index: number; address: string; spentBy: string | null } {
  if (!Number.isInteger(index)) throw new UnusableAnswer("the transaction's outputs had no index");
  if (typeof address !== "string" || address === "") throw new UnusableAnswer("the transaction's outputs had no address");
  return { index: index as number, address, spentBy };
}

export function readJournal(file: string): Unsettled | null {
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Unsettled) : null;
}

function writeJournal(file: string, u: Unsettled): void {
  writeFileSync(`${file}.tmp`, JSON.stringify(u));
  renameSync(`${file}.tmp`, file);
}

/**
 * Record every submit through `provider` in `file` before it is sent, with
 * the intent `intent` gives for it from the outputs it pays, and tell `sent`
 * its hash. A submit with no intent is refused before anything is sent, as is
 * any submit at all, the same bytes again included, while a transaction is
 * unsettled.
 */
export function journalSubmits(
  provider: { submitTx(cbor: string): Promise<string> },
  file: string,
  intent: (outputs: Unsettled["outputs"]) => Intent | null,
  sent: (txHash: string) => void = () => {},
): void {
  const submit = provider.submitTx.bind(provider);
  provider.submitTx = async (cbor: string) => {
    const meant = intent(unsettledOf(cbor, { kind: "payment", amount: 0n, fee: 0n }).outputs);
    if (!meant) throw new Error("a submit with no intent recorded; nothing was sent");
    const open = readJournal(file);
    if (open) throw new Error(`transaction ${open.txHash} is not settled yet; nothing was sent`);
    const u = unsettledOf(cbor, meant);
    writeJournal(file, u);
    sent(u.txHash);
    return submit(cbor);
  };
}

/** Note that `txHash`'s confirmation is in the log, so settling it adds nothing to the log. */
export function markReported(file: string, txHash: string): void {
  const u = readJournal(file);
  if (u?.txHash === txHash) writeJournal(file, { ...u, reported: true });
}

/**
 * Settle the journal's transaction before a round reads any balance. True
 * while the round must spend nothing. A transaction that landed unreported
 * is handed to `late` once, to log what landed, before the record goes.
 */
export async function holdForJournal(
  file: string,
  chain: SettleReads,
  watched: string[],
  log: (line: string) => void,
  late: (u: Unsettled) => Promise<void>,
): Promise<boolean> {
  const u = readJournal(file);
  if (!u) return false;
  let outcome: Awaited<ReturnType<typeof settle>>;
  try {
    outcome = await settle(u, chain, watched);
  } catch (err) {
    console.error(`settling transaction ${u.txHash}: ${quietFailure(err)}`);
    log(`holding: transaction ${u.txHash} could not be looked up on chain; spending nothing until it can`);
    return true;
  }
  if (outcome === "open") {
    log(`holding: transaction ${u.txHash} was sent and is not seen on chain yet; spending nothing until it lands or lapses`);
    return true;
  }
  if (outcome === "lagging") {
    log(`holding: transaction ${u.txHash} is on chain, but the chain's address index does not show it yet; spending nothing until it does`);
    return true;
  }
  if (outcome === "landed" && !u.reported) await late(u);
  if (outcome === "failed") log(`transaction ${u.txHash} reached the chain but its scripts failed; only its collateral moved`);
  if (outcome === "lapsed") log(`transaction ${u.txHash} sent earlier did not land before it lapsed`);
  rmSync(file, { force: true });
  return false;
}
