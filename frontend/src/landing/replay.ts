import { AGENT3, FREEZE_SECONDS, PAYMENT, REFILL, REFILL_LEAVES, TXS, type Hash } from "./data";

// The demo in the middle of the landing page: a replay of recorded preprod
// runs of agent-3. Nothing here signs or sends a transaction; each step is a
// state change, timed so the coins and the budget bar move by CSS
// transitions between states.

/** Where a coin sits in the money-flow row: one class per stop in landing.css. */
export type Stop = "p1" | "p2" | "p3" | "p4" | "p5" | "pt" | "pg";
type Status = "live" | "refill" | "wait" | "held" | "frozen" | "low";
type Scene = "rest" | "pay" | "ask" | "held";
type Jump = "" | "pay" | "ask" | "held" | "freeze";

export interface DemoState {
  scene: Scene;
  jump: Jump;
  vault: number;
  wallet: number;
  used: number;
  segs: number;
  /** Track stages done; the stage at this index is the current one. -1 is an empty track. */
  stage: number;
  /** The stage the chain refused, or -1. */
  bad: number;
  labels: readonly string[];
  hashes: Hash[];
  cPos: Stop;
  cOn: boolean;
  cJump: boolean;
  cBad: boolean;
  cLabel: string;
  fPos: Stop;
  fOn: boolean;
  fJump: boolean;
  status: Status;
  doing: string;
  last: string;
  note: string;
  noteCls: "" | "ok";
  waiting: boolean;
  secs: number;
  /** When the waiting request expires, in ms since the epoch: `secs` is read from it, so a suspended tab cannot outlast it. */
  deadline: number;
  confirm: boolean;
  frozen: boolean;
  refused: boolean;
  /** The step card lit as current: 1 fund, 2 spend, 3 approve, 0 none. */
  lit: number;
  busy: boolean;
}

export const STAGES = ["Built", "Signed", "Sent", "On chain"] as const;
const FREEZE_STAGES = ["Propose sent", "Propose on chain", "Apply sent", "Applied on chain"] as const;
const HELD_STAGES = ["Refused at build", "Signed", "Sent", "On chain"] as const;
const DOING = `buying data from a paid API, ${PAYMENT.price} ADA per call`;
const f2 = (n: number) => n.toFixed(2);
/** What every new sequence clears: the last one's track, coins, hashes and result. */
const ACTIVE = { stage: -1, bad: -1, labels: STAGES, hashes: [] as Hash[], cOn: false, cJump: true, cBad: false, fOn: false, fJump: true, refused: false, note: "", noteCls: "" as const };

export function rest(): DemoState {
  return {
    scene: "rest",
    jump: "",
    vault: AGENT3.vault,
    wallet: AGENT3.wallet,
    used: 0,
    segs: 0,
    stage: -1,
    bad: -1,
    labels: STAGES,
    hashes: [],
    cPos: "p1",
    cOn: false,
    cJump: true,
    cBad: false,
    cLabel: "",
    fPos: "p3",
    fOn: false,
    fJump: true,
    status: "live",
    doing: DOING,
    last: AGENT3.lastAction,
    note: "",
    noteCls: "",
    waiting: false,
    secs: REFILL.answerSeconds,
    deadline: 0,
    confirm: false,
    frozen: false,
    refused: false,
    lit: 2,
    busy: false,
  };
}

type Step = [delayMs: number, run: () => void];

/**
 * The replay's state and its scenes. `onChange` runs after every change; the
 * caller paints from `state`. Starting any scene cancels the one in progress.
 */
export class Replay {
  state: DemoState = rest();
  private timers: ReturnType<typeof setTimeout>[] = [];
  private ticker: ReturnType<typeof setInterval> | null = null;
  // A scene's steps check this token, so a step queued by a cancelled scene does nothing.
  private token = 0;

  constructor(private readonly onChange: () => void) {}

  private set(patch: Partial<DemoState>): void {
    this.state = { ...this.state, ...patch };
    this.onChange();
  }

  stop(): void {
    this.token += 1;
    this.timers.forEach(clearTimeout);
    this.timers = [];
    if (this.ticker) clearInterval(this.ticker);
    this.ticker = null;
  }

  /**
   * Runs steps in order, each `delayMs` after the one before. A step due at
   * once runs now, so the state a press claims (busy, the request answered)
   * is set before any other control can act on the state before it.
   */
  private seq(steps: Step[]): void {
    this.stop();
    const token = this.token;
    let at = 0;
    for (const [delay, run] of steps) {
      at += delay;
      if (at === 0) run();
      else this.timers.push(setTimeout(() => token === this.token && run(), at));
    }
  }

  reset(): void {
    this.stop();
    this.set(rest());
  }

  /**
   * One payment. From Jump to (`fresh`) it starts at the figures read;
   * otherwise from the figures shown, which it moves by the recorded payment.
   */
  playPay(fresh: boolean): void {
    const s = this.state;
    if (!fresh && (s.busy || s.waiting || s.frozen)) return;
    const cost = PAYMENT.price + PAYMENT.networkFee;
    if (!fresh && s.wallet - cost < PAYMENT.walletReserve) {
      this.set({
        ...ACTIVE,
        scene: "pay",
        status: "low",
        lit: 2,
        doing: "waiting for a refill: its wallet is near the reserve it keeps for fees",
        note: `Not paying: this call would take agent-3’s wallet (${f2(s.wallet)} test ADA) under the ${PAYMENT.walletReserve} ADA it keeps for network fees, so it waits for a refill. Nothing moved.`,
      });
      return;
    }
    const from = fresh ? rest() : s;
    const start: DemoState = { ...from, ...ACTIVE, scene: "pay", jump: fresh ? "pay" : s.jump, busy: true, stage: 0, status: "live", lit: 2, doing: `paying the data seller ${PAYMENT.price} ADA for a call` };
    this.seq([
      [0, () => this.set(start)],
      [500, () => this.set({ stage: 1 })],
      [500, () => this.set({ stage: 2, cPos: "p4", cOn: true, cJump: true, cLabel: String(PAYMENT.price) })],
      [80, () => this.set({ cPos: "p5", cJump: false })],
      [
        800,
        () =>
          this.set({
            cOn: false,
            stage: 4,
            wallet: start.wallet - cost,
            hashes: [TXS.payment],
            busy: false,
            doing: DOING,
            last: `paid the seller ${PAYMENT.price} ADA · just now`,
            note: `On chain. agent-3’s wallet paid the seller ${PAYMENT.price} ADA and a ${PAYMENT.networkFee.toFixed(2)} ADA network fee, and the seller sent the data.`,
            noteCls: "ok",
          }),
      ],
    ]);
  }

  /**
   * agent-3 asks for a refill over the approval amount. From Jump to (`fresh`)
   * it starts at the figures read; otherwise it keeps the figures shown. The
   * request stays until it is approved, declined or expires.
   */
  ask(fresh: boolean): void {
    const s = this.state;
    if (!fresh && (s.busy || s.frozen || s.waiting)) return;
    this.stop();
    const from = fresh ? rest() : s;
    const deadline = Date.now() + REFILL.answerSeconds * 1000;
    this.set({ ...from, ...ACTIVE, scene: "ask", jump: fresh ? "ask" : s.jump, confirm: fresh ? false : s.confirm, waiting: true, deadline, secs: REFILL.answerSeconds, lit: 3, status: "wait", doing: "spends nothing until you answer" });
    this.ticker = setInterval(() => this.expired(), 1000);
  }

  /** Re-reads the countdown from the deadline; true once the request has expired and gone. */
  private expired(): boolean {
    const s = this.state;
    if (!s.waiting) return false;
    const secs = Math.ceil((s.deadline - Date.now()) / 1000);
    if (secs > 0) {
      if (secs !== s.secs) this.set({ secs });
      return false;
    }
    this.unask(`The request expired after ${REFILL.answerSeconds / 60} minutes, so agent-3 withdrew it. Nothing moved.`);
    return true;
  }

  /** The request goes without a refill; the figures stay. */
  private unask(note: string): void {
    this.stop();
    this.set({ waiting: false, status: "live", lit: 2, doing: DOING, note, noteCls: "" });
  }

  approve(): void {
    if (this.expired()) return;
    const s = this.state;
    if (!s.waiting || s.busy) return;
    // The vault's rules count the refill and its fee against this hour's budget.
    if (s.used + REFILL_LEAVES > AGENT3.budget + 1e-9) return this.refuse({ ...s, waiting: false });
    const after = { vault: s.vault - REFILL_LEAVES, wallet: s.wallet + REFILL.amount - REFILL.networkFee, used: s.used + REFILL_LEAVES, segs: s.segs + 1 };
    this.seq([
      [0, () => this.set({ ...ACTIVE, waiting: false, busy: true, status: "refill", doing: `refilling its wallet with ${REFILL.amount} ADA from the vault`, stage: 0 })],
      [500, () => this.set({ stage: 1 })],
      [500, () => this.set({ stage: 2, cPos: "p2", cOn: true, cJump: true, cLabel: String(REFILL.amount) })],
      [80, () => this.set({ cPos: "p3", cJump: false })],
      [760, () => this.set({ segs: after.segs, used: after.used, fPos: "p3", fOn: true, fJump: true })],
      [80, () => this.set({ cPos: "p4", fPos: "pt", fJump: false })],
      [
        800,
        () =>
          this.set({
            ...after,
            cOn: false,
            fOn: false,
            stage: 4,
            hashes: [TXS.cosigned],
            busy: false,
            status: "live",
            lit: 2,
            doing: DOING,
            last: `got your approved ${REFILL.amount} ADA refill · just now`,
            note: `Approved and on chain: ${REFILL.amount} ADA and a ${f2(REFILL.fee)} ADA protocol fee left the vault. agent-3’s wallet received ${f2(REFILL.amount - REFILL.networkFee)} after paying the refill’s ${f2(REFILL.networkFee)} ADA network fee.`,
            noteCls: "ok",
          }),
      ],
    ]);
  }

  decline(): void {
    if (this.expired() || !this.state.waiting || this.state.busy) return;
    this.unask(`You declined the ${REFILL.amount} ADA refill. Nothing moved.`);
  }

  /** Jump to the budget running out: two approved refills already used this hour, and a third tried. */
  playHeld(): void {
    const two = 2 * REFILL_LEAVES;
    this.refuse({ ...rest(), jump: "held", vault: AGENT3.vault - two, wallet: AGENT3.wallet + 2 * (REFILL.amount - REFILL.networkFee), used: two, segs: 2 });
  }

  /** A refill the budget cannot cover: the vault's rules refuse it when it is built, so nothing is signed or sent. */
  private refuse(from: DemoState): void {
    const start: DemoState = { ...from, ...ACTIVE, scene: "held", busy: true, stage: 0, status: "refill", doing: `trying a ${REFILL.amount} ADA refill over this hour’s budget` };
    this.seq([
      [0, () => this.set(start)],
      [500, () => this.set({ cPos: "p2", cOn: true, cJump: true, cLabel: String(REFILL.amount) })],
      [80, () => this.set({ cPos: "pg", cJump: false })],
      [
        760,
        () =>
          this.set({
            cBad: true,
            bad: 0,
            labels: HELD_STAGES,
            refused: true,
            busy: false,
            status: "held",
            doing: "stopped by its budget until the next hour",
            last: `a ${REFILL.amount} ADA refill was refused · just now`,
          }),
      ],
      [1600, () => this.set({ cOn: false })],
    ]);
  }

  /** Opens the freeze confirmation. From Jump to (`fresh`) it starts at rest; otherwise a waiting request and its countdown carry on. */
  askFreeze(fresh: boolean): void {
    if (fresh) {
      this.stop();
      this.set({ ...rest(), confirm: true, jump: "freeze" });
      return;
    }
    if (this.state.busy || this.state.frozen) return;
    this.set({ confirm: true });
  }

  cancelFreeze(): void {
    this.set({ confirm: false });
  }

  doFreeze(): void {
    if (this.state.busy) return;
    const voided = this.state.waiting;
    this.seq([
      [0, () => this.set({ ...ACTIVE, confirm: false, busy: true, waiting: false, stage: 0, lit: 0, labels: FREEZE_STAGES, doing: "about to be frozen" })],
      [600, () => this.set({ stage: 1 })],
      [700, () => this.set({ stage: 2, hashes: [TXS.freezePropose] })],
      [700, () => this.set({ stage: 3 })],
      [
        700,
        () =>
          this.set({
            stage: 4,
            hashes: [TXS.freezePropose, TXS.freezeApply],
            frozen: true,
            busy: false,
            status: "frozen",
            doing: "paused: its spends from the vault fail while the fleet is frozen",
            note: `All agents are frozen: each agent’s next spend from its vault fails. You can still close a vault, and money already in an agent’s wallet stays spendable. In an earlier preprod run the freeze applied ${FREEZE_SECONDS} seconds after the command.${voided ? " The waiting refill request can no longer be signed; agent-3 asks again after an unfreeze." : ""}`,
          }),
      ],
    ]);
  }

  unfreeze(): void {
    // Unfrozen, there is nothing to undo, and stop() would end a waiting request's countdown.
    if (this.state.busy || !this.state.frozen) return;
    this.stop();
    this.set({ ...ACTIVE, frozen: false, status: "live", lit: 2, doing: DOING, note: "Unfrozen. agent-3 goes back to work on its next round." });
  }

  /** Illustration: no deposit was recorded, so it moves the shown vault by 50 and names no transaction. */
  fund(): void {
    const s = this.state;
    if (s.busy || s.waiting) return;
    this.seq([
      [0, () => this.set({ ...ACTIVE, busy: true, lit: 1, stage: 0 })],
      [500, () => this.set({ stage: 1 })],
      [500, () => this.set({ stage: 2, cPos: "p1", cOn: true, cJump: true, cLabel: "50" })],
      [80, () => this.set({ cPos: "p2", cJump: false })],
      [
        800,
        () =>
          this.set({
            cOn: false,
            stage: 4,
            vault: this.state.vault + 50,
            busy: false,
            lit: this.state.frozen ? 0 : 2,
            note: "Illustration: 50 test ADA added to agent-3’s vault. Owner actions pay no protocol fee. No deposit was recorded for this replay, so no transaction is named.",
            noteCls: "ok",
          }),
      ],
    ]);
  }
}
