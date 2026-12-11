// What the live demo agent does in a round, apart from the chain reads that
// decide it, so the order of its choices can be checked on its own.

import { existsSync, readFileSync, rmSync } from "node:fs";

import { resolveTxHash } from "@meshsdk/core";
import { deserializeTx } from "@meshsdk/core-cst";

import { replaceFile } from "../node.js";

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
 * A refill the agent sent and has not seen land. Its hash and the slot its
 * signed validity ends at are held from the moment its bytes go to the
 * submitter, before the submit can answer or fail, and while it is held the
 * agent builds no other refill: it is released only once the chain shows it,
 * or once the chain's tip is past that slot and a lookup made after that
 * shows it absent. A lookup that fails proves nothing and keeps it held.
 * With `file`, the hold outlives the process: a restart picks it up again,
 * and a file that cannot be read stops the agent rather than being ignored.
 */
export class RefillHold {
  private held: { txHash: string; until: number } | undefined;
  private dispatched: string | undefined;

  /** `chainSlot` reads the chain tip's slot, the clock the validity is in. */
  constructor(
    private readonly chainSlot: () => Promise<number>,
    private readonly file?: string,
  ) {
    if (file && existsSync(file)) {
      const h = (() => {
        try {
          return JSON.parse(readFileSync(file, "utf8")) as { txHash?: unknown; until?: unknown };
        } catch {
          return undefined;
        }
      })();
      if (typeof h?.txHash !== "string" || !/^[0-9a-f]{64}$/.test(h.txHash) || !Number.isSafeInteger(h.until)) {
        throw new Error(`the refill hold in ${file} cannot be read; not starting until it is checked`);
      }
      this.held = { txHash: h.txHash, until: h.until as number };
    }
  }

  get open(): { txHash: string; until: number } | undefined {
    return this.held;
  }

  private set(held: { txHash: string; until: number } | undefined): void {
    if (this.file) {
      if (held) replaceFile(this.file, JSON.stringify(held));
      else rmSync(this.file, { force: true });
    }
    this.held = held;
  }

  /**
   * The provider a refill is built and submitted through: every submit is
   * held by its hash and signed validity end first. A lost answer, a timeout
   * or a 5xx after the bytes left cannot tell whether the transaction reached
   * the node. A refill with no validity end, or a hold that cannot be saved,
   * is not sent.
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
    if (!Number.isSafeInteger(until)) throw new Error("a refill without a validity end is not sent");
    this.set({ txHash, until });
    this.dispatched = txHash;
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
    const settled = await this.settle(seen);
    if (settled.state === "landed") this.release(settled.txHash);
    return settled;
  }

  /** As `check`, but a landed transaction stays held until `release`. */
  private async settle(
    seen: (txHash: string) => Promise<boolean | null>,
  ): Promise<{ state: "none" } | { state: "landed" | "lapsed" | "pending"; txHash: string }> {
    if (!this.held) return { state: "none" };
    const { txHash, until } = this.held;
    // The tip is read first: a 404 counts as absence only when the lookup
    // came after the validity had ended.
    const expired = await this.chainSlot().then(
      (slot) => slot > until,
      () => false,
    );
    const shown = await seen(txHash);
    const state = shown === true ? "landed" : shown === false && expired ? "lapsed" : "pending";
    if (state === "lapsed") this.set(undefined);
    return { state, txHash };
  }

  /** Stop holding `txHash`, unless another transaction was sent since. */
  private release(txHash: string): void {
    if (this.held?.txHash === txHash) this.set(undefined);
  }

  /**
   * One round's spending, behind the hold: while a refill is held, `spend`
   * is not called and the round only reports it. One that landed is released
   * only after `spend` has handled it (a paid call's receipt asked for), so a
   * restart in between finds it held again rather than forgetting it.
   */
  async gate<T>(
    seen: (txHash: string) => Promise<boolean | null>,
    spend: (settled: { state: "none" | "landed" | "lapsed"; txHash?: string }) => Promise<T>,
  ): Promise<{ state: "pending"; txHash: string } | { state: "spent"; value: T }> {
    const held = await this.settle(seen);
    if (held.state === "pending") return { state: "pending", txHash: held.txHash };
    const value = await spend(held as { state: "none" | "landed" | "lapsed"; txHash?: string });
    if (held.state === "landed") this.release(held.txHash);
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

/**
 * Ask the seller to serve the call that payment `txHash` paid for, and say how
 * it answered. The payment is already confirmed when this is asked, so the
 * line reports the receipt apart from it; a failed request is never paid again.
 */
export async function serveCall(sellerUrl: string, txHash: string): Promise<string> {
  try {
    const answer = await fetch(sellerUrl, { headers: { "x-payment-tx": txHash } });
    return `payment ${txHash} confirmed; seller receipt ${answer.status === 200 ? "served" : `refused (${answer.status})`}`;
  } catch (err) {
    console.error(journalLine("seller receipt", err));
    return `payment ${txHash} confirmed; the seller's receipt could not be read`;
  }
}

/**
 * The end of a call whose payment's submit was answered: wait for the
 * payment, ask the seller for the call's receipt, and only then stop holding
 * it, so a restart in between finds the paid call again. A payment not seen
 * in time stays held, and the round that finds it on chain serves it.
 */
export async function finishCall(
  hold: RefillHold,
  txHash: string,
  w: { confirm: (txHash: string) => Promise<void>; serve: (txHash: string) => Promise<void>; log: (line: string) => void },
): Promise<void> {
  try {
    await w.confirm(txHash);
  } catch (err) {
    console.error(journalLine("payment confirmation", err));
    return w.log(`payment ${txHash} submitted; its confirmation could not be read yet; nothing more is spent until the chain shows it or its validity ends`);
  }
  await w.serve(txHash);
  hold.landed();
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
    refills: { hold: RefillHold; seen: (txHash: string) => Promise<boolean | null> };
    payments: { hold: RefillHold; seen: (txHash: string) => Promise<boolean | null> };
    serve: (txHash: string) => Promise<void>;
    waiting: () => Promise<string | undefined>;
    status: () => Promise<RoundStatus>;
    act: (step: Exclude<RoundStep, "wait-for-owner">, s: RoundStatus) => Promise<void>;
    pauseFile: string;
    cosignEvery: number;
    price: bigint;
    log: (line: string) => void;
  },
): Promise<void> {
  const { log } = w;
  const r = await w.refills.hold.gate(w.refills.seen, (refill) =>
    w.payments.hold.gate(w.payments.seen, async (payment) => {
      if (refill.state === "landed") log(`refill ${refill.txHash} landed`);
      if (refill.state === "lapsed") log(`refill ${refill.txHash} did not land before its validity ended; it can no longer land`);
      if (payment.state === "lapsed") log(`payment ${payment.txHash} did not land before its validity ended; it can no longer land`);
      if (payment.state === "landed") {
        log(`payment ${payment.txHash} is on chain`);
        return w.serve(payment.txHash!);
      }
      // The queue first: a co-sign that finishes after this read is still
      // seen as waiting, so the balances below never predate its refill.
      const waiting = await w.waiting();
      const s = await w.status();
      log(`round ${round}: budget left ${adaText(s.budgetLeft)}, float ${adaText(s.float)}, in the vault ${adaText(s.vaultBalance)}${s.frozen ? ", fleet FROZEN" : ""}`);
      if (existsSync(w.pauseFile) && waiting === undefined) {
        return log(`paused for another task: nothing of mine is held, unconfirmed or waits for the owner; spending nothing until ${w.pauseFile} is removed`);
      }
      const step = roundStep({ frozen: s.frozen, waiting: waiting !== undefined, round, cosignEvery: w.cosignEvery, float: s.float, price: w.price });
      if (step === "wait-for-owner") return log(`waiting for the owner to co-sign ${waiting}; spending nothing until then`);
      await w.act(step, s);
    }),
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
