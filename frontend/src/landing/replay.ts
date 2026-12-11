import { AGENT3, FREEZE_SECONDS, REFILL, TXS, type Hash } from "./data";

// The demo in the middle of the landing page: a replay of recorded preprod
// runs of agent-3. Nothing here signs or sends a transaction; each step is a
// state change, timed so the coins and the budget bar move by CSS
// transitions between states.

/** Where a coin sits in the money-flow row: one class per stop in landing.css. */
export type Stop = "p1" | "p2" | "p3" | "p4" | "p5" | "pt" | "pg";
type Status = "live" | "refill" | "wait" | "held" | "frozen";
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
  confirm: boolean;
  frozen: boolean;
  refused: boolean;
  /** The step card lit as current: 1 fund, 2 spend, 3 approve, 0 none. */
  lit: number;
  busy: boolean;
}

export const STAGES = ["Built", "Signed", "Sent", "On chain"] as const;
const FREEZE_STAGES = ["Propose sent", "Propose on chain", "Apply sent", "Applied on chain"] as const;
const DOING = `buying data from a paid API, ${AGENT3.pricePerCall} ADA per call`;
const r2 = (n: number) => Math.round(n * 100) / 100;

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

  /** Runs steps in order, each `delayMs` after the one before. */
  private seq(steps: Step[]): void {
    this.stop();
    const token = this.token;
    let at = 0;
    for (const [delay, run] of steps) {
      at += delay;
      this.timers.push(setTimeout(() => token === this.token && run(), at));
    }
  }

  reset(): void {
    this.stop();
    this.set(rest());
  }

  /** One payment; `fresh` (from Jump to) starts from rest, otherwise from the balances shown. */
  playPay(fresh: boolean): void {
    const s = this.state;
    const keep = !fresh && !s.frozen && !s.waiting && !s.refused && s.wallet >= AGENT3.pricePerCall;
    const base = keep ? { vault: s.vault, wallet: s.wallet, used: s.used, segs: s.segs } : {};
    const start: DemoState = { ...rest(), ...base, scene: "pay", jump: fresh ? "pay" : s.jump, busy: true, stage: 0, doing: `paying the data seller ${AGENT3.pricePerCall} ADA for a call` };
    this.seq([
      [0, () => this.set(start)],
      [500, () => this.set({ stage: 1 })],
      [500, () => this.set({ stage: 2, cPos: "p4", cOn: true, cJump: true, cLabel: String(AGENT3.pricePerCall) })],
      [80, () => this.set({ cPos: "p5", cJump: false })],
      [
        800,
        () =>
          this.set({
            cOn: false,
            stage: 4,
            wallet: r2(start.wallet - AGENT3.pricePerCall),
            hashes: [TXS.payment],
            busy: false,
            doing: DOING,
            last: `paid the seller ${AGENT3.pricePerCall} ADA · just now`,
            note: `On chain. agent-3’s wallet paid the seller ${AGENT3.pricePerCall} ADA and the seller sent the data.`,
            noteCls: "ok",
          }),
      ],
    ]);
  }

  showAsk(): void {
    this.stop();
    this.set({ ...rest(), scene: "ask", jump: "ask", waiting: true, secs: REFILL.answerSeconds, lit: 3, status: "wait", doing: "spends nothing until you answer" });
    this.ticker = setInterval(() => {
      const s = this.state;
      if (!s.waiting) return;
      if (s.secs <= 1) {
        this.stop();
        this.set({ ...rest(), jump: "ask", note: `The request expired after ${REFILL.answerSeconds / 60} minutes, so agent-3 withdrew it. Nothing moved.` });
      } else {
        this.set({ secs: s.secs - 1 });
      }
    }, 1000);
  }

  approve(): void {
    if (!this.state.waiting) return;
    this.seq([
      [0, () => this.set({ waiting: false, busy: true, status: "refill", doing: `refilling its wallet with ${REFILL.amount} ADA from the vault`, stage: 0, hashes: [], note: "" })],
      [500, () => this.set({ stage: 1 })],
      [500, () => this.set({ stage: 2, cPos: "p2", cOn: true, cJump: true, cLabel: String(REFILL.amount) })],
      [80, () => this.set({ cPos: "p3", cJump: false })],
      [760, () => this.set({ segs: 1, used: REFILL.leaves, fPos: "p3", fOn: true, fJump: true })],
      [80, () => this.set({ cPos: "p4", fPos: "pt", fJump: false })],
      [
        800,
        () =>
          this.set({
            cOn: false,
            fOn: false,
            stage: 4,
            vault: REFILL.approvedVault,
            wallet: REFILL.approvedWallet,
            hashes: [TXS.cosigned],
            busy: false,
            status: "live",
            lit: 2,
            doing: DOING,
            last: `got your approved ${REFILL.amount} ADA refill · just now`,
            note: `Approved and on chain: ${REFILL.amount} ADA moved to agent-3’s wallet and a ${REFILL.fee} ADA fee went to the protocol treasury.`,
            noteCls: "ok",
          }),
      ],
    ]);
  }

  decline(): void {
    this.stop();
    this.set({ ...rest(), jump: "ask", note: `You declined the ${REFILL.amount} ADA refill. Nothing moved.` });
  }

  playHeld(): void {
    const start: DemoState = {
      ...rest(),
      scene: "held",
      jump: "held",
      vault: REFILL.heldVault,
      used: REFILL.heldUsed,
      segs: 2,
      busy: true,
      stage: 0,
      status: "refill",
      doing: `trying a third co-signed ${REFILL.amount} ADA refill this hour`,
    };
    this.seq([
      [0, () => this.set(start)],
      [600, () => this.set({ stage: 1 })],
      [500, () => this.set({ stage: 2, cPos: "p2", cOn: true, cJump: true, cLabel: String(REFILL.amount) })],
      [80, () => this.set({ cPos: "pg", cJump: false })],
      [
        760,
        () =>
          this.set({
            cBad: true,
            bad: 2,
            labels: ["Built", "Signed", "Refused by the chain", "On chain"],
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

  askFreeze(fresh: boolean): void {
    this.stop();
    const s = this.state;
    const base = fresh || s.busy || s.waiting ? rest() : {};
    this.set({ ...base, confirm: true, jump: fresh ? "freeze" : s.jump, cOn: false, fOn: false });
  }

  cancelFreeze(): void {
    this.set({ confirm: false });
  }

  doFreeze(): void {
    this.seq([
      [0, () => this.set({ confirm: false, busy: true, waiting: false, refused: false, stage: 0, bad: -1, hashes: [], note: "", lit: 0, labels: FREEZE_STAGES, doing: "about to be frozen" })],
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
            doing: "paused: every vault spend fails while the fleet is frozen",
            note: `All agents are frozen. On preprod this took ${FREEZE_SECONDS} seconds from propose to applied. Money already in an agent’s wallet stays spendable.`,
          }),
      ],
    ]);
  }

  unfreeze(): void {
    this.stop();
    this.set({ ...rest(), note: "Unfrozen. agent-3 goes back to work on its next round." });
  }

  fund(): void {
    if (this.state.busy) return;
    this.seq([
      [0, () => this.set({ busy: true, lit: 1, stage: 0, bad: -1, labels: STAGES, hashes: [], note: "", refused: false })],
      [500, () => this.set({ stage: 1 })],
      [500, () => this.set({ stage: 2, cPos: "p1", cOn: true, cJump: true, cBad: false, cLabel: "50" })],
      [80, () => this.set({ cPos: "p2", cJump: false })],
      [
        800,
        () =>
          this.set({
            cOn: false,
            stage: 4,
            vault: r2(this.state.vault + 50),
            busy: false,
            lit: this.state.frozen ? 0 : 2,
            note: "50 test ADA added to agent-3’s vault. Owner actions pay no protocol fee. Replayed here: no transaction was sent.",
            noteCls: "ok",
          }),
      ],
    ]);
  }
}

/** Hero animation steps, as ms from load; step i+1 begins at HERO_AT[i]. */
export const HERO_AT = [700, 780, 1500, 1580, 2100, 2300, 2380, 3100] as const;
export const HERO_DONE = HERO_AT.length + 1;
