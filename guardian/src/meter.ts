import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { OwnedLock } from "./lock.js";

// The judge's spending meter: a ledger of every paid call attempt, shared by
// every guardian process of this computer's account (watch and replay, any
// fleet, any checkout), kept outside every working copy. An
// attempt is written before it is sent, at its worst-case cost, on the wall
// clock, so a crash, a retry or a second process can never spend past the
// limits the owner chose: $4 and 200 calls per UTC day, 30 seconds apart.

export const JUDGE_DAILY_USD = 4;
export const JUDGE_DAILY_CAP = 200;
export const JUDGE_MIN_GAP_MS = 30_000;
/** The ledger's one place for the account; GUARDIAN_METER moves it. */
export function meterPath(): string {
  return process.env.GUARDIAN_METER?.trim() || join(homedir(), ".config", "lg1-guardian", "judge-meter.jsonl");
}

export type Reservation = { ok: true } | { ok: false; note: string };

export class JudgeMeter {
  constructor(
    readonly path: string,
    private readonly clock: () => number = Date.now,
  ) {}

  /** Writes one attempt at `usd` if every limit allows it, all under one lock. */
  reserve(usd: number): Reservation {
    return this.locked(() => {
      const now = this.clock();
      const today = new Date(now).toISOString().slice(0, 10);
      const rows = this.rows();
      if (rows === undefined) return { ok: false, note: `the judge meter at ${this.path} has a line it cannot read, so no call is allowed until it is checked` };
      const last = rows.reduce((m, r) => Math.max(m, r.at), -Infinity);
      const todays = rows.filter((r) => new Date(r.at).toISOString().slice(0, 10) === today);
      const spent = todays.reduce((n, r) => n + r.usd, 0);
      if (now - last < JUDGE_MIN_GAP_MS) return { ok: false, note: `the judge was asked ${Math.round((now - last) / 1000)} s ago; it waits ${JUDGE_MIN_GAP_MS / 1000} s between calls` };
      if (todays.length >= JUDGE_DAILY_CAP) return { ok: false, note: `the judge's ${JUDGE_DAILY_CAP} calls for today are used up` };
      if (spent + usd > JUDGE_DAILY_USD) return { ok: false, note: `a call could cost up to $${usd.toFixed(3)}, and $${spent.toFixed(2)} of today's $${JUDGE_DAILY_USD} is reserved` };
      mkdirSync(dirname(this.path), { recursive: true });
      appendFileSync(this.path, `${JSON.stringify({ at: now, usd })}\n`, { flag: "a" });
      return { ok: true };
    });
  }

  /** Every reservation, or undefined when any line cannot be read: an unread line may be a spent call. */
  private rows(): { at: number; usd: number }[] | undefined {
    if (!existsSync(this.path)) return [];
    const rows: { at: number; usd: number }[] = [];
    for (const l of readFileSync(this.path, "utf-8").split("\n")) {
      if (l === "") continue;
      try {
        const r = JSON.parse(l) as { at: number; usd: number };
        if (!Number.isFinite(r.at) || !Number.isFinite(r.usd)) return undefined;
        rows.push(r);
      } catch {
        return undefined;
      }
    }
    return rows;
  }

  private locked<T>(fn: () => T): T {
    const lock = new OwnedLock(`${this.path}.lock`);
    const deadline = Date.now() + 5_000;
    while (!lock.tryTake()) {
      if (Date.now() > deadline) throw new Error(`the judge meter at ${this.path} stayed locked`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
    try {
      return fn();
    } finally {
      lock.release();
    }
  }
}
