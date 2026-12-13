import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { AGENT3, REFILL, REFILL_LEAVES } from "../src/landing/data";
import { Replay, type DemoState } from "../src/landing/replay";

// Intent, from the landing handoff and the replay's own promise: a waiting
// refill request ends only when it is approved, declined, the fleet is
// frozen, its ten-minute deadline passes, or Reset or a Jump to pill starts
// over. No other control ends it or moves its deadline, its countdown keeps
// reading from the deadline, and it is refilled at most once and never after
// it ended. An approval it accepted lands its refill.
//
// Bounded check: every sequence of up to DEPTH controls from CONTROLS, run on
// the real Replay class under a controlled clock, from rest and again from a
// request already waiting.

const DEPTH = 4;
const STARTOVER = new Set(["reset", "jumpAsk", "jumpPay", "jumpHeld", "jumpFreeze"]);
/** Controls a viewer can press, plus three ways time passes: a second, a scene's length, and a tab asleep past the deadline. */
const CONTROLS: Record<string, (r: Replay) => void> = {
  ask: (r) => r.ask(false),
  pay: (r) => r.playPay(false),
  fund: (r) => r.fund(),
  approve: (r) => r.approve(),
  decline: (r) => r.decline(),
  askFreeze: (r) => r.askFreeze(false),
  cancelFreeze: (r) => r.cancelFreeze(),
  doFreeze: (r) => r.doFreeze(),
  unfreeze: (r) => r.unfreeze(),
  reset: (r) => r.reset(),
  jumpAsk: (r) => r.ask(true),
  jumpPay: (r) => r.playPay(true),
  jumpHeld: (r) => r.playHeld(),
  jumpFreeze: (r) => r.askFreeze(true),
  tick: () => vi.advanceTimersByTime(1_000),
  scene: () => vi.advanceTimersByTime(3_000),
  sleep: () => vi.setSystemTime(Date.now() + (REFILL.answerSeconds + 1) * 1_000),
};
const NAMES = Object.keys(CONTROLS);
/** Ends that may close a request, besides its deadline. */
const ENDS = new Set(["approve", "decline", "doFreeze", ...STARTOVER]);

const open = (s: DemoState, now: number) => s.waiting && now < s.deadline;

/** Whether a rise in the budget used is a whole number of recorded refills (each with its fee), never a part of one. */
function wholeRefills(rise: number): boolean {
  return Math.abs(rise - Math.round(rise / REFILL_LEAVES) * REFILL_LEAVES) < 1e-6;
}

/**
 * Refills a step completed, read from the money that moved: the recorded
 * co-signed refill takes REFILL_LEAVES from the vault and gives the wallet
 * the refill less its network fee, both at once. Only one scene runs at a
 * time, so a step moves at most one refill's worth; a debit without its
 * credit, or the reverse, is a broken transfer.
 */
function transfers(pre: DemoState, post: DemoState): number | string {
  const vault = post.vault - pre.vault;
  const wallet = post.wallet - pre.wallet;
  const debit = Math.abs(vault + REFILL_LEAVES) < 1e-6;
  const credit = Math.abs(wallet - (REFILL.amount - REFILL.networkFee)) < 1e-6;
  if (debit && credit) return 1;
  if (debit) return `the vault paid a refill but the wallet moved by ${wallet}`;
  if (vault < -1e-6) return `the vault moved by ${vault}, not a recorded refill`;
  if (wallet > 1e-6) return `the wallet gained ${wallet} with no refill from the vault`;
  return 0;
}

/** Runs one sequence and returns the first broken part of the rule, or null. */
function check(seq: string[]): string | null {
  const replay = new Replay(() => {});
  try {
    // Since the last start-over: approvals made while a request was open and
    // the budget covered it, refills that landed, and requests asked.
    let granted = 0;
    let landed = 0;
    let asked = 0;
    for (const name of seq) {
      const pre = replay.state;
      const before = Date.now();
      const wasOpen = open(pre, before);
      if (name === "approve" && wasOpen && !pre.busy && pre.used + REFILL_LEAVES <= AGENT3.budget + 1e-9) granted += 1;
      CONTROLS[name]!(replay);
      const post = replay.state;
      const now = Date.now();
      if (STARTOVER.has(name)) {
        // A start-over sets its own figures (the budget-held scene starts at two refills used); they are its baseline, not refills.
        granted = 0;
        landed = 0;
        asked = name === "jumpAsk" ? 1 : 0;
        continue;
      }
      if (!pre.waiting && post.waiting) asked += 1;
      if (!wholeRefills(post.used - pre.used)) return `the budget used moved by ${post.used - pre.used}, not a whole number of recorded refills`;
      const n = transfers(pre, post);
      if (typeof n === "string") return `${name}: ${n}`;
      landed += n;
      if (wasOpen && !ENDS.has(name) && now < pre.deadline) {
        if (!post.waiting) return `${name} ended an open request`;
        if (post.deadline !== pre.deadline) return `${name} moved the deadline`;
      }
      if (pre.waiting && !post.waiting && !ENDS.has(name) && now < pre.deadline) return `${name} ended the request before its deadline`;
      if ((name === "tick" || name === "scene") && post.waiting && post.secs !== Math.ceil((post.deadline - now) / 1000)) return `the countdown reads ${post.secs}, not the deadline`;
      if (landed > granted) return `a refill landed without an approval made while its request was open`;
      if (granted > asked) return `one request was approved twice`;
    }
    // Every scene ends within a few seconds: an accepted approval has then
    // landed its refill, unless a start-over came after it.
    const pre = replay.state;
    vi.advanceTimersByTime(5_000);
    if (!wholeRefills(replay.state.used - pre.used)) return `the budget used moved by ${replay.state.used - pre.used}, not a whole number of recorded refills`;
    const n = transfers(pre, replay.state);
    if (typeof n === "string") return `at the end: ${n}`;
    landed += n;
    if (landed !== granted) return `${granted} approvals were accepted but ${landed} refills moved money`;
    return null;
  } finally {
    replay.stop();
  }
}

function* sequences(depth: number, prefix: string[] = []): Generator<string[]> {
  yield prefix;
  if (depth === 0) return;
  for (const name of NAMES) yield* sequences(depth - 1, [...prefix, name]);
}

beforeAll(() => vi.useFakeTimers());
afterAll(() => vi.useRealTimers());

describe("landing replay, every order of controls", () => {
  it(`keeps a waiting request until an answer, a freeze, its deadline or a start-over (every sequence of up to ${DEPTH} of ${NAMES.length} controls)`, () => {
    let cases = 0;
    for (const start of [[], ["ask", "tick"]]) {
      for (const tail of sequences(DEPTH)) {
        const seq = [...start, ...tail];
        cases += 1;
        const broken = check(seq);
        if (broken) expect.fail(`${seq.join(" → ")}: ${broken}`);
      }
    }
    // Two starts, each with every sequence of length 0 to DEPTH.
    const perStart = Array.from({ length: DEPTH + 1 }, (_, n) => NAMES.length ** n).reduce((a, b) => a + b, 0);
    expect(cases).toBe(2 * perStart);
  }, 300_000);
});
