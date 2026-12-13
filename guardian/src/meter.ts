import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { describeFailure } from "./redact.js";

// The judge's spending meter: a ledger of every paid call attempt, shared by
// every guardian process of this computer's account (watch and replay, any
// fleet, any checkout), kept outside every working copy. An attempt is
// written before it is sent, at its worst-case cost, on the wall clock.
//
// It needs no lock. Appends to one file land whole and in one order, and
// every process reads that order the same way: walking the ledger from the
// top, a row is granted only if the limits still allow it after the rows
// granted before it. A process appends its row, then reads where it landed;
// two processes racing for the last slot cannot both be granted, and a
// process that dies holds nothing. Limits: $4 and 200 calls per UTC day,
// 30 seconds apart.

export const JUDGE_DAILY_USD = 4;
export const JUDGE_DAILY_CAP = 200;
export const JUDGE_MIN_GAP_MS = 30_000;

/** The ledger's one place for the account; GUARDIAN_METER moves it. */
export function meterPath(): string {
  return process.env.GUARDIAN_METER?.trim() || join(homedir(), ".config", "lg1-guardian", "judge-meter.jsonl");
}

/** gap: the 30 s pace; cap and budget: the day's limits; ledger: the ledger cannot be read or trusted; invalid: a cost or clock reading that is no amount or time. */
export type Refusal = "gap" | "cap" | "budget" | "ledger" | "invalid";
export type Reservation = { ok: true } | { ok: false; kind: Refusal; note: string };

type Row = { at: number; usd: number; id: string };
/** The latest time a Date can hold, in ms; past it a day cannot be named. */
const MAX_TIME = 8.64e15;
const isTime = (at: unknown): at is number => typeof at === "number" && Number.isFinite(at) && at > 0 && at <= MAX_TIME;
const isCost = (usd: unknown): usd is number => typeof usd === "number" && Number.isFinite(usd) && usd > 0;
const day = (at: number) => new Date(at).toISOString().slice(0, 10);

/** What the rows granted so far add up to: the last grant, and each UTC day's calls and dollars. */
class Tally {
  last?: number;
  readonly days = new Map<string, { calls: number; usd: number }>();
  readonly ids = new Set<string>();

  /** What the limits say of a row of `usd` at `at`, after the rows granted so far. */
  check(at: number, usd: number): Reservation {
    if (this.last !== undefined && at - this.last < JUDGE_MIN_GAP_MS) return { ok: false, kind: "gap", note: `the judge was asked ${Math.max(0, Math.round((at - this.last) / 1000))} s ago; it waits ${JUDGE_MIN_GAP_MS / 1000} s between calls` };
    const today = this.days.get(day(at)) ?? { calls: 0, usd: 0 };
    if (today.calls >= JUDGE_DAILY_CAP) return { ok: false, kind: "cap", note: `the judge's ${JUDGE_DAILY_CAP} calls for today are used up` };
    if (today.usd + usd > JUDGE_DAILY_USD) return { ok: false, kind: "budget", note: `a call could cost up to $${usd.toFixed(3)}, and $${today.usd.toFixed(2)} of today's $${JUDGE_DAILY_USD} is reserved` };
    return { ok: true };
  }

  grant(r: Row): void {
    const today = this.days.get(day(r.at)) ?? { calls: 0, usd: 0 };
    this.days.set(day(r.at), { calls: today.calls + 1, usd: today.usd + r.usd });
    this.last = r.at;
    this.ids.add(r.id);
  }
}

export class JudgeMeter {
  constructor(
    readonly path: string,
    private readonly clock: () => number = Date.now,
    /** Appends one ledger line; another process's row can land just before it. */
    private readonly write: (line: string) => void = (line) => {
      mkdirSync(dirname(path), { recursive: true });
      appendFileSync(path, line, { flag: "a" });
    },
  ) {}

  /** Reserves one attempt at `usd`; ok only when the ledger's order grants it. */
  reserve(usd: number): Reservation {
    // Checked before anything is written: a bad row would stop every later call.
    if (!isCost(usd)) return { ok: false, kind: "invalid", note: `a judge call cannot cost ${usd}` };
    const at = this.clock();
    if (!isTime(at)) return { ok: false, kind: "invalid", note: `the meter's clock gave ${at}, which is no time` };
    const before = this.granted();
    if (!(before instanceof Tally)) return before;
    // Ask first without writing, so a refused poll leaves no row behind.
    const ask = before.check(at, usd);
    if (!ask.ok) return ask;
    const id = randomBytes(12).toString("hex");
    try {
      this.write(`${JSON.stringify({ at, usd, id })}\n`);
    } catch (e) {
      return { ok: false, kind: "ledger", note: describeFailure(`writing the judge meter at ${this.path}`, e) };
    }
    const after = this.granted();
    if (!(after instanceof Tally)) return after;
    if (after.ids.has(id)) return { ok: true };
    // Another process's row landed first and took what this one asked for.
    return after.check(at, usd);
  }

  /** The rows the ledger's order grants, or a refusal when any line cannot be trusted. */
  private granted(): Tally | Reservation {
    const granted = new Tally();
    if (!existsSync(this.path)) return granted;
    let text: string;
    try {
      text = readFileSync(this.path, "utf-8");
    } catch (e) {
      return { ok: false, kind: "ledger", note: describeFailure(`reading the judge meter at ${this.path}`, e) };
    }
    for (const line of text.split("\n")) {
      if (line === "") continue;
      let r: Partial<Row> | null;
      try {
        r = JSON.parse(line) as Partial<Row> | null;
      } catch {
        return this.damaged();
      }
      // A row that could lower the day's total or move its clock is not trusted.
      if (typeof r !== "object" || r === null || !isTime(r.at) || !isCost(r.usd) || typeof r.id !== "string") return this.damaged();
      if (granted.check(r.at, r.usd).ok) granted.grant(r as Row);
    }
    return granted;
  }

  private damaged(): Reservation {
    return { ok: false, kind: "ledger", note: `the judge meter at ${this.path} has a line it cannot trust, so no call is allowed until it is checked` };
  }
}
