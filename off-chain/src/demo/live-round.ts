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
 * A refill the agent sent and has not seen land. Its hash and the slot its
 * signed validity ends at are held from the moment its bytes go to the
 * submitter, before the submit can answer or fail, and while it is held the
 * agent builds no other refill: it is released only once the chain shows it,
 * or once the chain's tip is past that slot and a lookup made after that
 * shows it absent. A lookup that fails proves nothing and keeps it held.
 * With `file`, the hold outlives the process: a restart picks it up again,
 * and a file that cannot be read stops the agent rather than being ignored.
 */
/** What a hold knows of the transaction besides its hash: what it moves, for the live panel after a restart. */
export type HoldDetails = { amount?: string; fee?: string };
/** A held transaction's lookup: on chain and valid, on chain with failed scripts, plainly absent, or unknown (null). */
export type Seen = boolean | "failed" | null;
export type Settled = { state: "landed" | "lapsed" | "failed" | "pending"; txHash: string; details: HoldDetails };

export class RefillHold {
  private held: ({ txHash: string; until: number } & HoldDetails) | undefined;
  private dispatched: string | undefined;
  private sending: HoldDetails = {};
  // The first lookup after the validity ended that found nothing: absence
  // counts once a later lookup, in a later check, agrees.
  private absentOnce: string | undefined;

  /** `chainSlot` reads the chain tip's slot, the clock the validity is in. */
  constructor(
    private readonly chainSlot: () => Promise<number>,
    private readonly file?: string,
  ) {
    if (file && existsSync(file)) {
      const h = (() => {
        try {
          return JSON.parse(readFileSync(file, "utf8")) as { txHash?: unknown; until?: unknown; amount?: unknown; fee?: unknown };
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
        ...(typeof h.amount === "string" && /^\d+$/.test(h.amount) ? { amount: h.amount } : {}),
        ...(typeof h.fee === "string" && /^\d+$/.test(h.fee) ? { fee: h.fee } : {}),
      };
    }
  }

  get open(): ({ txHash: string; until: number } & HoldDetails) | undefined {
    return this.held;
  }

  private set(held: ({ txHash: string; until: number } & HoldDetails) | undefined): void {
    if (this.file) {
      if (held) replaceFile(this.file, JSON.stringify(held));
      else rmSync(this.file, { force: true });
    }
    this.held = held;
    this.absentOnce = undefined;
  }

  /**
   * The provider a refill is built and submitted through: every submit is
   * held by its hash and signed validity end first. A lost answer, a timeout
   * or a 5xx after the bytes left cannot tell whether the transaction reached
   * the node. A refill with no validity end, or a hold that cannot be saved,
   * is not sent; nor is anything while a transaction is held, the same bytes
   * included.
   */
  watch<P extends { submitTx(tx: string): Promise<string> }>(provider: P): P {
    return new Proxy(provider, {
      get: (target, prop) => {
        if (prop === "submitTx") {
          return async (tx: string) => {
            this.dispatching(resolveTxHash(tx), validityEnd(tx));
            return target.submitTx(tx);
          };
        }
        const v = Reflect.get(target, prop, target);
        return typeof v === "function" ? v.bind(target) : v;
      },
    });
  }

  /** A refill's bytes are about to go to the submitter; its validity ends at slot `until`. */
  dispatching(txHash: string, until: number): void {
    // The hold is the one outstanding operation: a second dispatch, or the
    // held one's bytes again, waits until the chain settles it.
    if (this.held) throw new Error(`transaction ${this.held.txHash} is not settled yet; nothing was sent`);
    if (!Number.isSafeInteger(until)) throw new Error("a refill without a validity end is not sent");
    this.set({ txHash, until, ...this.sending });
    this.dispatched = txHash;
  }

  /** Add what a held transaction moves once it is known, such as its fee from the answer. */
  note(txHash: string, details: HoldDetails): void {
    if (this.held?.txHash === txHash) this.set({ ...this.held, ...details });
  }

  /**
   * Send one refill through `request`. A failure after its bytes were
   * dispatched is an unknown outcome, already held; one before is rethrown.
   * `details` are kept with the hold from its dispatch.
   */
  async send<R>(request: () => Promise<R>, details: HoldDetails = {}): Promise<R | { status: "unknown"; txHash: string }> {
    this.dispatched = undefined;
    this.sending = details;
    try {
      return await request();
    } catch (err) {
      if (this.dispatched === undefined) throw err;
      return { status: "unknown", txHash: this.dispatched };
    } finally {
      this.sending = {};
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
   * is final only once the chain's tip is past the validity end and two
   * lookups made after that, in two checks, found nothing; scripts that
   * failed on chain settle it at once, with only its collateral moved.
   */
  private async settle(seen: (txHash: string) => Promise<Seen>): Promise<{ state: "none" } | Settled> {
    if (!this.held) return { state: "none" };
    const { txHash, until, amount, fee } = this.held;
    const details = { ...(amount ? { amount } : {}), ...(fee ? { fee } : {}) };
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
    if (shown === false && expired) {
      if (this.absentOnce === txHash) {
        this.set(undefined);
        return { state: "lapsed", txHash, details };
      }
      this.absentOnce = txHash;
    } else {
      this.absentOnce = undefined;
    }
    return { state: "pending", txHash, details };
  }

  /** Stop holding `txHash`, unless another transaction was sent since. */
  private release(txHash: string): void {
    if (this.held?.txHash === txHash) this.set(undefined);
  }

  /**
   * One round's spending, behind the hold: while a refill is held, `spend`
   * is not called and the round only reports it. One that landed is released
   * then, unless `keepThroughSpend`: a paid call stays held until `spend` has
   * recorded its receipt work, so a restart in between finds it again rather
   * than forgetting it.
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
 * Before either hold opens: a transaction the previous buyer left in its
 * journal (`legacy`, its `.live-unsettled.json`) is still outstanding, and
 * this buyer's holds would not see it. It is moved into the matching hold's
 * file, as the hold reads it, and the journal is removed only then. A
 * journal that cannot be read, has no end of validity, or meets a hold
 * already holding something else stops the agent: nothing is sent until
 * someone checks it.
 */
export function adoptLegacyJournal(legacy: string, holds: { payment: string; refill: string }): string | null {
  if (!existsSync(legacy)) return null;
  const j = (() => {
    try {
      return JSON.parse(readFileSync(legacy, "utf8")) as { txHash?: unknown; until?: unknown; kind?: unknown; amount?: unknown; fee?: unknown };
    } catch {
      return undefined;
    }
  })();
  const kind = j?.kind === "payment" || j?.kind === "refill" ? j.kind : null;
  if (!j || kind === null || typeof j.txHash !== "string" || !/^[0-9a-f]{64}$/.test(j.txHash) || typeof j.until !== "number" || !Number.isFinite(j.until)) {
    throw new Error(`the previous buyer's journal ${legacy} cannot be taken over; not starting until it is checked`);
  }
  const file = holds[kind];
  if (existsSync(file)) {
    throw new Error(`the previous buyer's journal ${legacy} and the hold ${file} both name an outstanding transaction; not starting until they are checked`);
  }
  // The journal's end is a preprod time; the hold's is the slot holding it.
  const until = unixTimeToEnclosingSlot(j.until, SLOT_CONFIG_NETWORK.preprod);
  const amount = typeof j.amount === "string" && /^\d+$/.test(j.amount) ? { amount: j.amount } : {};
  const fee = typeof j.fee === "string" && /^\d+$/.test(j.fee) && j.fee !== "0" ? { fee: j.fee } : {};
  replaceFile(file, JSON.stringify({ txHash: j.txHash, until, ...amount, ...fee }));
  rmSync(legacy);
  return j.txHash;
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
export type Redeemed = "served" | "already redeemed" | `refused (${number})` | "unavailable";

/**
 * Ask the seller to serve the call that payment `txHash` paid for. Only a
 * 200 naming that payment is the call served; the seller's own "payment
 * already used" says it served it before (an answer lost on the way). Any
 * other answer leaves the receipt to ask for again; the payment is never
 * sent again.
 */
export async function redeemCall(sellerUrl: string, txHash: string): Promise<Redeemed> {
  try {
    const answer = await fetch(sellerUrl, { headers: { "x-payment-tx": txHash } });
    const body = (await answer.json().catch(() => ({}))) as { paidWith?: unknown; error?: unknown };
    if (answer.status === 200 && body.paidWith === txHash) return "served";
    if (answer.status === 402 && body.error === "payment already used") return "already redeemed";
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
  const r = await w.refills.hold.gate(w.refills.seen, (refill) =>
    w.payments.hold.gate(w.payments.seen, async (payment) => {
      if (refill.state === "landed") log(`refill ${refill.txHash} landed${moved(refill.details)}`);
      if (refill.state === "lapsed") log(`refill ${refill.txHash} did not land before its validity ended; it can no longer land`);
      if (refill.state === "failed") log(`transaction ${refill.txHash} reached the chain but its scripts failed; only its collateral moved`);
      if (payment.state === "lapsed") log(`payment ${payment.txHash} did not land before its validity ended; it can no longer land`);
      if (payment.state === "failed") log(`transaction ${payment.txHash} reached the chain but its scripts failed; only its collateral moved`);
      if (payment.state === "landed") {
        log(`payment ${payment.txHash} is on chain${moved(payment.details)}`);
        return w.serve(payment.txHash);
      }
      // The queue first: a co-sign that finishes after this read is still
      // seen as waiting, so the balances below never predate its refill.
      const waiting = await w.waiting();
      const s = await w.status();
      log(`round ${round}: budget left ${adaText(s.budgetLeft)}, float ${adaText(s.float)}, in the vault ${adaText(s.vaultBalance)}${s.frozen ? ", fleet FROZEN" : ""}${w.identity ? `; ${w.identity}` : ""}`);
      if (existsSync(w.pauseFile) && waiting === undefined) {
        return log(`paused for another task: nothing of mine is held, unconfirmed or waits for the owner; spending nothing until ${w.pauseFile} is removed`);
      }
      const step = roundStep({ frozen: s.frozen, waiting: waiting !== undefined, round, cosignEvery: w.cosignEvery, float: s.float, price: w.price });
      if (step === "wait-for-owner") return log(`waiting for the owner to co-sign ${waiting}; spending nothing until then`);
      await w.act(step, s);
    }, true),
  );
  if (r.state === "pending") {
    log(`round ${round}: refill ${r.txHash} is not seen on chain yet; spending nothing until it lands or its validity ends`);
  } else if (r.value.state === "pending") {
    log(`round ${round}: payment ${r.value.txHash} is not seen on chain yet; spending nothing until it lands or its validity ends`);
  }
}

/** One slot on preprod, in ms: a request's validity ends within the slot holding its `validUntil`. */
const SLOT_MS = 1000;

/**
 * What the co-sign queue means for vault `name` this round, from the chain
 * tip's time `tipMs` (validated: a tip that cannot be read retires nothing).
 * A request still valid waits for the owner. An expired one is retired only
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
    if (!Number.isSafeInteger(p.validUntil) || tipMs <= p.validUntil + SLOT_MS) {
      waiting ??= p.id;
      continue;
    }
    const shown = await seen(p.id);
    if (shown === null) {
      unresolved.push({ id: p.id, why: "unchecked" });
      waiting ??= p.id;
    } else retire.push({ id: p.id, landed: shown });
  }
  return { waiting, retire, unresolved };
}
