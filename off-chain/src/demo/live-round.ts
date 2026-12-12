// What the live demo agent does in a round, apart from the chain reads that
// decide it, so the order of its choices can be checked on its own.

import { existsSync, readFileSync, rmSync } from "node:fs";

import { resolveTxHash, SLOT_CONFIG_NETWORK, unixTimeToEnclosingSlot } from "@meshsdk/core";
import { deserializeTx } from "@meshsdk/core-cst";

import { absentOrUnknown } from "../chain-wait.js";
import { replaceFile } from "../node.js";

export { absentOrUnknown };

export const ADA = 1_000_000n;

/** An amount in lovelace as the live panel shows it. */
export const adaText = (q: bigint) => `${(Number(q) / 1e6).toFixed(2)} ADA`;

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
 * A refill the agent sent and has not seen land. Its hash, the slot its
 * signed validity ends at and one input it spends are held from the moment
 * its bytes go to the submitter, before the submit can answer or fail, and
 * while it is held the agent builds no other refill: it is released only
 * once the chain shows it, or once the chain's tip is past that slot and the
 * transaction index, read after that, shows it absent and its input unspent
 * or spent by another transaction. A lookup that fails proves nothing and
 * keeps it held. With `file`, the hold outlives the process: a restart picks
 * it up again, and a file that cannot be read stops the agent rather than
 * being ignored.
 */
/**
 * What a hold knows of the transaction besides its hash: what it moves, for
 * the live panel after a restart, and whether its movement was already
 * reported (a hold taken over from the previous buyer's journal).
 */
export type HoldDetails = { amount?: string; fee?: string; reported?: true };
/** A held transaction's lookup: on chain and valid, on chain with failed scripts, plainly absent, or unknown (null). */
export type Seen = boolean | "failed" | null;
export type Settled = { state: "landed" | "lapsed" | "failed" | "pending"; txHash: string; details: HoldDetails };
type Held = { txHash: string; until: number; input?: string } & HoldDetails;

const LOVELACE = /^\d+$/;
const REF = /^[0-9a-f]{64}#\d+$/;

export class RefillHold {
  private held: Held | undefined;
  private dispatched: string | undefined;
  private sending: HoldDetails = {};
  private onDispatch: (txHash: string) => void = () => {};
  // The other holds of this agent: one transaction outstanding in all.
  private peers: RefillHold[] = [];

  /**
   * `chainSlot` reads the chain tip's slot, the clock the validity is in;
   * `spender` reads who spent an output (see inputSpender): undefined when it
   * cannot tell, which never lets a hold lapse.
   */
  constructor(
    private readonly chainSlot: () => Promise<number>,
    private readonly file?: string,
    private readonly spender: (ref: string) => Promise<string | null | undefined> = async () => undefined,
  ) {
    if (file && existsSync(file)) {
      const h = (() => {
        try {
          return JSON.parse(readFileSync(file, "utf8")) as { txHash?: unknown; until?: unknown; input?: unknown; amount?: unknown; fee?: unknown; reported?: unknown };
        } catch {
          return undefined;
        }
      })();
      if (typeof h?.txHash !== "string" || !/^[0-9a-f]{64}$/.test(h.txHash) || !Number.isSafeInteger(h.until)) {
        throw new Error(`the refill hold in ${file} cannot be read; not starting until it is checked`);
      }
      this.held = {
        txHash: h.txHash,
        until: h.until as number,
        ...(typeof h.input === "string" && REF.test(h.input) ? { input: h.input } : {}),
        ...(typeof h.amount === "string" && LOVELACE.test(h.amount) ? { amount: h.amount } : {}),
        ...(typeof h.fee === "string" && LOVELACE.test(h.fee) ? { fee: h.fee } : {}),
        ...(h.reported === true ? { reported: true as const } : {}),
      };
    }
  }

  /** Make this hold and `other` one: while either holds a transaction, neither sends another. */
  shareWith(other: RefillHold): void {
    this.peers.push(other);
    other.peers.push(this);
  }

  get open(): Held | undefined {
    return this.held;
  }

  private set(held: Held | undefined): void {
    if (this.file) {
      if (held) replaceFile(this.file, JSON.stringify(held));
      else rmSync(this.file, { force: true });
    }
    this.held = held;
  }

  /**
   * The provider a refill is built and submitted through: every submit is
   * held by its hash, signed validity end and first input first. A lost
   * answer, a timeout or a 5xx after the bytes left cannot tell whether the
   * transaction reached the node. A refill with no validity end, or a hold
   * that cannot be saved, is not sent; nor is anything while this hold or one
   * it shares with holds a transaction, the same bytes included.
   */
  watch<P extends { submitTx(tx: string): Promise<string> }>(provider: P): P {
    return new Proxy(provider, {
      get: (target, prop) => {
        if (prop === "submitTx") {
          return async (tx: string) => {
            this.dispatching(resolveTxHash(tx), validityEnd(tx), firstInput(tx));
            return target.submitTx(tx);
          };
        }
        const v = Reflect.get(target, prop, target);
        return typeof v === "function" ? v.bind(target) : v;
      },
    });
  }

  /** A transaction's signed bytes are about to go to the submitter; its validity ends at slot `until`. */
  dispatching(txHash: string, until: number, input?: string): void {
    // One outstanding operation across the agent's holds: a second
    // dispatch, or the held one's bytes again, waits until the chain settles it.
    for (const h of [this, ...this.peers]) {
      if (h.held) throw new Error(`transaction ${h.held.txHash} is not settled yet; nothing was sent`);
    }
    if (!Number.isSafeInteger(until)) throw new Error("a refill without a validity end is not sent");
    this.set({ txHash, until, ...(input ? { input } : {}), ...this.sending });
    this.dispatched = txHash;
    // Signed and held, its bytes not yet sent: the panel's Signed stage.
    this.onDispatch(txHash);
  }

  /** Add what a held transaction moves once it is known, such as its fee from the answer. */
  note(txHash: string, details: HoldDetails): void {
    if (this.held?.txHash === txHash) this.set({ ...this.held, ...details });
  }

  /**
   * Send one refill through `request`. A failure after its bytes were
   * dispatched is an unknown outcome, already held; one before is rethrown.
   * `details` are kept with the hold from its dispatch, and `onDispatch`
   * hears its hash then.
   */
  async send<R>(request: () => Promise<R>, details: HoldDetails = {}, onDispatch: (txHash: string) => void = () => {}): Promise<R | { status: "unknown"; txHash: string }> {
    this.dispatched = undefined;
    this.sending = details;
    this.onDispatch = onDispatch;
    try {
      return await request();
    } catch (err) {
      if (this.dispatched === undefined) throw err;
      return { status: "unknown", txHash: this.dispatched };
    } finally {
      this.sending = {};
      this.onDispatch = () => {};
    }
  }

  /** The held refill was seen landing. */
  landed(): void {
    this.set(undefined);
  }

  /**
   * Read-only reconciliation before a round spends anything: "none" when
   * nothing is held, "landed", "lapsed" or "failed" when the held refill
   * settled (and is released), "pending" while it may still land or cannot
   * be read.
   */
  async check(seen: (txHash: string) => Promise<Seen>): Promise<{ state: "none" } | Settled> {
    const settled = await this.settle(seen);
    if (settled.state === "landed") this.release(settled.txHash);
    return settled;
  }

  /**
   * As `check`, but a landed transaction stays held until `release`. Absence
   * is final only once the chain's tip is past the validity end and, read
   * after that, its own lookup finds nothing and the index shows the input it
   * spends unspent, or spent by another transaction: had it landed, that
   * input would be spent by it. A hold with no input kept, or an index that
   * cannot say, stays pending. Scripts that failed on chain settle it at
   * once, with only its collateral moved.
   */
  private async settle(seen: (txHash: string) => Promise<Seen>): Promise<{ state: "none" } | Settled> {
    if (!this.held) return { state: "none" };
    const { txHash, until, input, amount, fee, reported } = this.held;
    const details: HoldDetails = { ...(amount ? { amount } : {}), ...(fee ? { fee } : {}), ...(reported ? { reported } : {}) };
    // The tip is read first: a 404 counts as absence only when the lookup
    // came after the validity had ended.
    const expired = await this.chainSlot().then(
      (slot) => slot > until,
      () => false,
    );
    const shown = await seen(txHash);
    if (shown === true) return { state: "landed", txHash, details };
    if (shown === "failed") {
      this.set(undefined);
      return { state: "failed", txHash, details };
    }
    if (shown === false && expired && input) {
      const by = await this.spender(input).catch(() => undefined);
      if (by === null || (typeof by === "string" && by !== txHash)) {
        this.set(undefined);
        return { state: "lapsed", txHash, details };
      }
    }
    return { state: "pending", txHash, details };
  }

  /** Stop holding `txHash`, unless another transaction was sent since. */
  release(txHash: string): void {
    if (this.held?.txHash === txHash) this.set(undefined);
  }

  /**
   * One round's spending, behind the hold: while a refill is held, `spend`
   * is not called and the round only reports it. One that landed is released
   * then, unless `keepThroughSpend`: it stays held until `spend` has
   * reported it (and, for a paid call, recorded its receipt work), so a
   * restart in between finds it again rather than forgetting it.
   */
  async gate<T>(
    seen: (txHash: string) => Promise<Seen>,
    spend: (settled: { state: "none" } | Exclude<Settled, { state: "pending" }>) => Promise<T>,
    keepThroughSpend = false,
  ): Promise<{ state: "pending"; txHash: string } | { state: "spent"; value: T }> {
    const held = await (keepThroughSpend ? this.settle(seen) : this.check(seen));
    if (held.state === "pending") return { state: "pending", txHash: held.txHash };
    const value = await spend(held);
    if (keepThroughSpend && held.state === "landed") this.release(held.txHash);
    return { state: "spent", value };
  }
}

/**
 * The refill to ask for when the float is near its reserve: the most the
 * agent may take without the owner, the co-sign amount less its protocol fee
 * (`outflowOf`, the vault's quote), so the agent keeps paying on its own;
 * when that is less than a call with its fee plus the reserve, that least
 * refill instead, so it is positive whatever the co-sign amount (zero
 * included). Cut to what the budget left can pay with its protocol fee, as
 * long as it is still that least refill. Null when no such refill fits.
 * Whether it needs the owner is the quote's to say.
 */
export async function reserveRefill(
  s: { cosignAbove: bigint; price: bigint; budgetLeft: bigint },
  outflowOf: (amount: bigint) => Promise<bigint>,
): Promise<bigint | null> {
  const least = s.price + PAYMENT_FEE_BOUND + FLOAT_FEE_RESERVE;
  // The fee on the co-sign amount is at least the fee on any smaller amount.
  const alone = s.cosignAbove - ((await outflowOf(s.cosignAbove)) - s.cosignAbove);
  const wanted = alone >= least && (await outflowOf(alone)) <= s.cosignAbove ? alone : least;
  if ((await outflowOf(wanted)) <= s.budgetLeft) return wanted;
  // The fee on the whole budget left is at least the fee on any smaller amount.
  const most = s.budgetLeft - ((await outflowOf(s.budgetLeft)) - s.budgetLeft);
  // The float also pays the refill's own network fee, so less than the least
  // refill could leave it unable to pay a call while spending the last budget.
  return most >= least && (await outflowOf(most)) <= s.budgetLeft ? most : null;
}

/**
 * Before either hold opens: a transaction the previous buyer left in its
 * journal (`legacy`, its `.live-unsettled.json`) is still outstanding, and
 * this buyer's holds would not see it. It is moved into the matching hold's
 * file, as the hold reads it, with what it moved and whether that was
 * already reported, and the journal is removed only then. A journal that
 * cannot be read or has no end of validity, or either hold already holding
 * something (the holds keep one transaction outstanding in all), stops the
 * agent: nothing is sent until someone checks it. The journal names no input
 * the transaction spends, so its absence never settles it: it stays held
 * until the chain shows it.
 */
export function adoptLegacyJournal(legacy: string, holds: { payment: string; refill: string }): string | null {
  if (!existsSync(legacy)) return null;
  const j = (() => {
    try {
      return JSON.parse(readFileSync(legacy, "utf8")) as { txHash?: unknown; until?: unknown; kind?: unknown; amount?: unknown; fee?: unknown; reported?: unknown };
    } catch {
      return undefined;
    }
  })();
  const kind = j?.kind === "payment" || j?.kind === "refill" ? j.kind : null;
  if (!j || kind === null || typeof j.txHash !== "string" || !/^[0-9a-f]{64}$/.test(j.txHash) || typeof j.until !== "number" || !Number.isFinite(j.until)) {
    throw new Error(`the previous buyer's journal ${legacy} cannot be taken over; not starting until it is checked`);
  }
  for (const file of [holds.payment, holds.refill]) {
    if (existsSync(file)) {
      throw new Error(`the previous buyer's journal ${legacy} and the hold ${file} both name an outstanding transaction; not starting until they are checked`);
    }
  }
  // The journal's end is a preprod time; the hold's is the slot holding it.
  const until = unixTimeToEnclosingSlot(j.until, SLOT_CONFIG_NETWORK.preprod);
  const amount = typeof j.amount === "string" && LOVELACE.test(j.amount) ? { amount: j.amount } : {};
  const fee = typeof j.fee === "string" && LOVELACE.test(j.fee) && j.fee !== "0" ? { fee: j.fee } : {};
  const reported = j.reported === true ? { reported: true } : {};
  replaceFile(holds[kind], JSON.stringify({ txHash: j.txHash, until, ...amount, ...fee, ...reported }));
  rmSync(legacy);
  return j.txHash;
}

/** The first input a signed transaction spends, as `txHash#index`. */
export function firstInput(tx: string): string | undefined {
  const inputs = deserializeTx(tx).body().inputs().values();
  const i = inputs[0];
  return i ? `${i.transactionId()}#${i.index()}` : undefined;
}

/** The slot a signed transaction's validity ends at (its ttl), or NaN when it has none. */
export function validityEnd(tx: string): number {
  const ttl = deserializeTx(tx).body().ttl();
  return ttl === undefined ? Number.NaN : Number(ttl);
}

// The error names and codes the journal may show; any other value is dropped,
// as a provider can put its own words in either.
const KNOWN_NAMES = new Set(["Error", "TypeError", "RangeError", "SyntaxError", "TxError", "TxBuildError", "TxPlanError", "TxPartError", "ScriptEvaluationError"]);
const KNOWN_CODES = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNABORTED",
  "ERR_NETWORK",
  "ERR_BAD_RESPONSE",
  "ERR_BAD_REQUEST",
  "EVALUATION_FAILED",
  "SUBMIT_FAILED",
  "MISSING_SIGNATURES",
  "INSUFFICIENT_FUNDS",
]);

/**
 * What the service journal gets for an error: the stage and only the parts
 * of the error that cannot carry a provider's text, so its response bodies
 * and headers never reach the journal.
 */
export function journalLine(stage: string, err: unknown): string {
  let fields: { code?: unknown; status?: unknown } = {};
  if (typeof err === "string") {
    try {
      fields = JSON.parse(err) ?? {};
    } catch {
      // not Mesh's JSON error text: nothing of it is shown
    }
  } else if (err && typeof err === "object") fields = err as typeof fields;
  const parts = [stage];
  if (err instanceof Error && KNOWN_NAMES.has(err.name)) parts.push(err.name);
  if (typeof fields.code === "string" && KNOWN_CODES.has(fields.code)) parts.push(`code ${fields.code}`);
  if (Number.isSafeInteger(fields.status) && (fields.status as number) >= 100 && (fields.status as number) <= 599) parts.push(`status ${fields.status}`);
  return parts.join(", ");
}

/** How the seller answered a paid call's receipt request. */
export type Redeemed = "served" | "already redeemed" | "pending" | `refused (${number})` | "unavailable";

/**
 * Ask the seller to serve the call that payment `txHash` paid for. Only a
 * 200 naming that payment is the call served; the seller's own "payment
 * already used" naming it says it served it before (an answer lost on the
 * way), and "payment check in progress" that its first check of it has not
 * finished, which can still fail. Any answer but the first two leaves the
 * receipt to ask for again; the payment is never sent again.
 */
export async function redeemCall(sellerUrl: string, txHash: string): Promise<Redeemed> {
  try {
    const answer = await fetch(sellerUrl, { headers: { "x-payment-tx": txHash } });
    const body = (await answer.json().catch(() => ({}))) as { paidWith?: unknown; error?: unknown };
    if (answer.status === 200 && body.paidWith === txHash) return "served";
    if (answer.status === 402 && body.error === "payment already used" && body.paidWith === txHash) return "already redeemed";
    if (answer.status === 409 && body.error === "payment check in progress") return "pending";
    return `refused (${answer.status})`;
  } catch (err) {
    console.error(journalLine("seller receipt", err));
    return "unavailable";
  }
}

/**
 * Calls paid and confirmed on chain whose seller receipt is not matched
 * yet, kept on disk by payment hash so a restart asks for them again.
 */
export class Receipts {
  constructor(private readonly file: string) {}

  /** The payments still owed a receipt; a file that cannot be read stops the agent rather than forgetting them. */
  list(): string[] {
    if (!existsSync(this.file)) return [];
    const list = JSON.parse(readFileSync(this.file, "utf8")) as unknown;
    if (!Array.isArray(list) || !list.every((h) => typeof h === "string" && /^[0-9a-f]{64}$/.test(h))) {
      throw new Error(`the receipts kept in ${this.file} cannot be read; not starting until they are checked`);
    }
    return list as string[];
  }

  add(txHash: string): void {
    const list = this.list();
    if (!list.includes(txHash)) replaceFile(this.file, JSON.stringify([...list, txHash]));
  }

  drop(txHash: string): void {
    const list = this.list().filter((h) => h !== txHash);
    if (list.length === 0) rmSync(this.file, { force: true });
    else replaceFile(this.file, JSON.stringify(list));
  }
}

/** Ask for one owed receipt and keep it owed unless the seller served it. */
export async function redeemOwed(receipts: Receipts, txHash: string, redeem: (txHash: string) => Promise<Redeemed>, log: (line: string) => void): Promise<void> {
  const answer = await redeem(txHash);
  log(`seller receipt for payment ${txHash}: ${answer}`);
  if (answer === "served" || answer === "already redeemed") receipts.drop(txHash);
}

/**
 * The end of a call whose payment's submit was answered: wait for the
 * payment, say it is confirmed, owe its receipt on disk, and only then stop
 * holding it, so a restart in between finds the paid call again; then ask
 * the seller for the receipt. A payment not seen in time stays held, and the
 * round that finds it on chain owes and asks for its receipt the same way.
 */
export async function finishCall(
  hold: RefillHold,
  txHash: string,
  w: { confirm: (txHash: string) => Promise<void>; serve: (txHash: string) => Promise<void>; receipts: Receipts; log: (line: string) => void },
): Promise<void> {
  try {
    await w.confirm(txHash);
  } catch (err) {
    console.error(journalLine("payment confirmation", err));
    return w.log(`payment ${txHash} submitted; its confirmation could not be read yet; nothing more is spent until the chain shows it or its validity ends`);
  }
  w.log(`payment ${txHash} confirmed`);
  w.receipts.add(txHash);
  hold.landed();
  await w.serve(txHash);
}

/** What the agent's refill path needs of its client (AgentClient). */
export type RefillAgent<F = unknown> = {
  feeSettings(): Promise<F>;
  refillCost(amount: bigint, fees: F): Promise<{ feeFromVault: bigint }>;
  requestRefill(amount: bigint, fees: F): Promise<{ status: "submitted"; txHash: string; amount: bigint; fee: bigint } | { status: "needs-cosign"; pending: { id: string } }>;
};

/**
 * Send one refill of `amount` from the vault through `hold` and follow it,
 * as the live agent does for every refill it signs itself. `why` names the
 * branch that asked for it (such as the float near its fee reserve) on its
 * first line. Its amount and protocol fee are held with it from before its
 * bytes leave; its Signed stage is the moment they do, its hash then known;
 * money is said to move only once `wait` sees it land where the next round
 * reads. A wait that fails leaves it held with its outcome unknown, never a
 * refusal and never sent again.
 */
export async function sendRefill<F>(
  hold: RefillHold,
  agent: RefillAgent<F>,
  amount: bigint,
  w: { what: string; why?: string; wait: (txHash: string) => Promise<void>; log: (line: string) => void },
): Promise<void> {
  const { log } = w;
  log(`building a refill of ${adaText(amount)} from the vault${w.why ? `: ${w.why}` : ""}`);
  // One read of the fee Settings prices the held fee and builds the refill,
  // so a hold recovered after a lost answer names the fee that was sent.
  const fees = await agent.feeSettings();
  const fee = (await agent.refillCost(amount, fees)).feeFromVault;
  const r = await hold.send(() => agent.requestRefill(amount, fees), { amount: amount.toString(), fee: fee.toString() }, (h) => log(`signed the refill: ${h}`));
  if (r.status === "unknown") return log(`${w.what}: sent as ${r.txHash}, outcome unknown; nothing more is sent until the chain shows it or its validity ends`);
  if (r.status === "needs-cosign") return log(`asked the owner to co-sign ${w.what}: ${r.pending.id}`);
  // The console's status feed (live-status.ts) reads the amount and the
  // protocol fee from this line and moves the money once the refill lands.
  hold.note(r.txHash, { amount: r.amount.toString(), fee: r.fee.toString() });
  log(`refilling the float with ${adaText(r.amount)} from the vault, fee ${adaText(r.fee)}: ${r.txHash}`);
  try {
    await w.wait(r.txHash);
  } catch (err) {
    console.error(journalLine("refill follow-up", err));
    return log(`refill ${r.txHash} was sent but not seen landing in time; outcome unknown, not sent again`);
  }
  // Said before the hold goes, so a restart in between says it again; the
  // panel counts a refill once by its hash.
  log(`refill ${r.txHash} landed: ${adaText(r.amount)}, fee ${adaText(r.fee)}`);
  hold.landed();
}

/** What a held transaction moved, for its landed line: ": 5.00 ADA, fee 0.05 ADA", or "". */
function moved(d: HoldDetails): string {
  if (!d.amount) return "";
  return `: ${adaText(BigInt(d.amount))}${d.fee ? `, fee ${adaText(BigInt(d.fee))}` : ""}`;
}

export type RoundStatus = { budgetLeft: bigint; float: bigint; vaultBalance: bigint; frozen: boolean };

/**
 * One round of the live agent, as live-agent.ts runs it. A held refill, then
 * a held call payment, is reconciled first, and while either may still land
 * nothing else happens: no spend, and no handoff to another task. A payment
 * found landed paid for a call the seller never served, so that round asks
 * for that call's receipt by its hash and spends nothing more. Otherwise the
 * co-sign queue is read before the balances, the pause file hands the float
 * over when nothing of the agent's own waits for the owner, and `act` does
 * the step roundStep chose.
 */
export async function liveRound(
  round: number,
  w: {
    refills: { hold: RefillHold; seen: (txHash: string) => Promise<Seen> };
    payments: { hold: RefillHold; seen: (txHash: string) => Promise<Seen> };
    /** Owe a landed payment's receipt and ask for it. */
    serve: (txHash: string) => Promise<void>;
    waiting: () => Promise<string | undefined>;
    status: () => Promise<RoundStatus>;
    act: (step: Exclude<RoundStep, "wait-for-owner">, s: RoundStatus) => Promise<void>;
    pauseFile: string;
    cosignEvery: number;
    price: bigint;
    log: (line: string) => void;
    /** Named on every round line, such as "agent-3, a round every 30 s": the panel keeps the loop's identity once its start line leaves the log's tail. */
    identity?: string;
  },
): Promise<void> {
  const { log } = w;
  const who = w.identity ? `; ${w.identity}` : "";
  // Both holds stay held through the logging of what landed, so a restart
  // before it says it again (the panel counts each by its hash) rather than
  // never: the refill is let go once said, before anything can be sent.
  const r = await w.refills.hold.gate(
    w.refills.seen,
    (refill) =>
      w.payments.hold.gate(
        w.payments.seen,
        async (payment) => {
          if (refill.state === "landed") {
            if (!refill.details.reported) log(`refill ${refill.txHash} landed${moved(refill.details)}`);
            w.refills.hold.release(refill.txHash);
          }
          if (refill.state === "lapsed") log(`refill ${refill.txHash} did not land before its validity ended; it can no longer land`);
          if (refill.state === "failed") log(`transaction ${refill.txHash} reached the chain but its scripts failed; only its collateral moved`);
          if (payment.state === "lapsed") log(`payment ${payment.txHash} did not land before its validity ended; it can no longer land`);
          if (payment.state === "failed") log(`transaction ${payment.txHash} reached the chain but its scripts failed; only its collateral moved`);
          if (payment.state === "landed") {
            if (!payment.details.reported) log(`payment ${payment.txHash} is on chain${moved(payment.details)}`);
            return w.serve(payment.txHash);
          }
          // The queue first: a co-sign that finishes after this read is still
          // seen as waiting, so the balances below never predate its refill.
          const waiting = await w.waiting();
          const s = await w.status();
          log(`round ${round}: budget left ${adaText(s.budgetLeft)}, float ${adaText(s.float)}, in the vault ${adaText(s.vaultBalance)}${s.frozen ? ", fleet FROZEN" : ""}${who}`);
          if (existsSync(w.pauseFile) && waiting === undefined) {
            return log(`paused for another task: nothing of mine is held, unconfirmed or waits for the owner; spending nothing until ${w.pauseFile} is removed`);
          }
          const step = roundStep({ frozen: s.frozen, waiting: waiting !== undefined, round, cosignEvery: w.cosignEvery, float: s.float, price: w.price });
          if (step === "wait-for-owner") return log(`waiting for the owner to co-sign ${waiting}; spending nothing until then`);
          await w.act(step, s);
        },
        true,
      ),
    true,
  );
  // A held round names the agent and its pace too: a log tail of nothing
  // but held rounds still tells the panel whose loop it is.
  if (r.state === "pending") {
    log(`round ${round}: refill ${r.txHash} is not seen on chain yet; spending nothing until it lands or its validity ends${who}`);
  } else if (r.value.state === "pending") {
    log(`round ${round}: payment ${r.value.txHash} is not seen on chain yet; spending nothing until it lands or its validity ends${who}`);
  }
}

/** One slot on preprod, in ms: a request's validity ends within the slot holding its `validUntil`. */
const SLOT_MS = 1000;

/**
 * What the co-sign queue means for vault `name` this round, from the chain
 * tip's time `tipMs` (validated: a tip that cannot be read retires nothing).
 * A request still valid waits for the owner, unless its own lookup shows its
 * co-sign landed already. An expired one is retired only
 * when its own lookup, made after the tip passed its validity end, shows it
 * landed (a co-sign sent just in time) or plainly absent; otherwise it still
 * holds the inputs it spends and counts as waiting. A queue file that cannot
 * be read counts as waiting, since whose inputs it holds is unknown.
 */
export async function reconcileQueue(
  rows: { id: string; request?: { id: string; vault: string; validUntil: number }; problem?: string }[],
  name: string,
  tipMs: number,
  seen: (txHash: string) => Promise<boolean | null>,
): Promise<{ waiting?: string; retire: { id: string; landed: boolean }[]; unresolved: { id: string; why: "unreadable" | "unchecked" }[] }> {
  if (!Number.isSafeInteger(tipMs) || tipMs <= 0) throw new Error("the chain tip's time could not be read");
  let waiting: string | undefined;
  const retire: { id: string; landed: boolean }[] = [];
  const unresolved: { id: string; why: "unreadable" | "unchecked" }[] = [];
  for (const row of rows) {
    const p = row.request;
    if (!p) {
      unresolved.push({ id: row.id, why: "unreadable" });
      waiting ??= row.id;
      continue;
    }
    if (p.vault !== name) continue;
    const shown = await seen(p.id);
    if (!Number.isSafeInteger(p.validUntil) || tipMs <= p.validUntil + SLOT_MS) {
      // Still valid: waiting, unless its co-sign is already on chain (the
      // owner's removal of its file failed), which no answer can change.
      if (shown === true) retire.push({ id: p.id, landed: true });
      else waiting ??= p.id;
      continue;
    }
    if (shown === null) {
      unresolved.push({ id: p.id, why: "unchecked" });
      waiting ??= p.id;
    } else retire.push({ id: p.id, landed: shown });
  }
  return { waiting, retire, unresolved };
}
