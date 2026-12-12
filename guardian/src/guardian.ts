import { JUDGE_FREEZE_RISK, judgeInput, worstCaseUsd, type Judge } from "./judge.js";
import type { VerdictLog } from "./log.js";
import type { JudgeMeter } from "./meter.js";
import { spendKey, type FleetReading, type Spend } from "./model.js";
import { amount, fleetWave, RULES, spendRules, type Flag, type RuleHit } from "./rules.js";

// One guardian pass takes a fresh reading of every vault, runs the rules on
// each spend it has not judged, in chain order, and appends the verdict at
// once: a rule hit is a freeze on its own and never waits for the judge.
// The judge runs apart from the passes, on the spends waiting for it, and
// appends its own line; it can add a freeze at risk 80 or more and can never
// cancel one. With no judge, no budget left or a failed call, the rules alone
// decide. Everything the guardian must remember is in its log.

/**
 * A spend first seen more than this long after its block is history, not
 * news: a guardian starting on a fleet with days of spends, or back from a
 * long stop, takes them as the baseline instead of freezing over them.
 */
export const HISTORY_MS = 60 * 60_000;
/** Spends waiting for the judge beyond this many are dropped, oldest first, and logged as not judged. */
export const JUDGE_QUEUE_MAX = 200;

export type JudgeRecord =
  | { status: "off" }
  | { status: "queued" }
  | { status: "skipped"; note: string }
  | { status: "error"; model: string; error: string }
  | { status: "ok"; model: string; risk: number; reason: string; freeze: boolean };

export type SpendLine = { vault: string; txHash: string; time: string; amount: string | null; unit: string };

/** The rules' decision on new spends, written as soon as they are read. */
export type Verdict = {
  type: "verdict";
  /** Guardian clock, ISO. */
  at: string;
  action: "watch" | "freeze";
  decidedBy: "rules"[];
  summary: string;
  spends: SpendLine[];
  rules: RuleHit[];
  /** "queued" when the spends wait for the judge's line; "off" without a judge. */
  judge: JudgeRecord;
  /** Vaults whose history could not be checked as whole, and why. */
  incomplete: { vault: string; gaps: string[] }[];
};

/** The judge's decision on the spends it was given, or why it gave none. */
export type Judgement = {
  type: "judgement";
  at: string;
  action: "watch" | "freeze";
  decidedBy: "judge"[];
  summary: string;
  /** Every waiting spend this line settles, by vault and transaction. */
  spends: { vault: string; txHash: string }[];
  judge: JudgeRecord;
};

export type StartLine = { type: "start"; at: string; network: string; fleet: string; vaults: string[]; judge: string };
/** Spends taken as history: seen, counted in baselines, never judged. */
export type BaselineLine = { type: "baseline"; at: string; summary: string; spends: SpendLine[] };
/** A change in how much of the fleet the guardian can see. */
export type CoverageLine = { type: "coverage"; at: string; summary: string; incomplete: { vault: string; gaps: string[] }[]; error?: string };
export type LogLine = Verdict | Judgement | StartLine | BaselineLine | CoverageLine;

export type GuardianOptions = {
  log: VerdictLog;
  /** The network and fleet this log belongs to; a log of another is refused. */
  network: string;
  fleet: string;
  judge?: Judge;
  /** Required with a judge: the shared ledger of paid calls. */
  meter?: JudgeMeter;
  /** The guardian's clock for its lines, POSIX ms; replays pass the chain's time. */
  now?: () => number;
};

export class Guardian {
  /** Spends judged with a known amount: never judged again. */
  private readonly settled = new Set<string>();
  /** Spends judged while their amount was unreadable: judged again once it is read. */
  private readonly provisional = new Set<string>();
  /** Spends waiting for the judge, oldest first. */
  private waiting: string[] = [];
  private readonly flags: Flag[] = [];
  private coverage = coverageKey([]);
  private judging = false;
  private readonly now: () => number;

  constructor(private readonly opts: GuardianOptions) {
    if (opts.judge && !opts.meter) throw new Error("A judge needs a meter");
    this.now = opts.now ?? Date.now;
    const judged = new Set<string>();
    for (const line of opts.log.read()) {
      if (line.type === "start") {
        if (line.network !== opts.network || line.fleet !== opts.fleet) {
          throw new Error(`${opts.log.path} is the log of fleet ${line.fleet} on ${line.network}, not ${opts.fleet} on ${opts.network}`);
        }
      } else if (line.type === "coverage") {
        this.coverage = coverageKey(line.incomplete, line.error);
      } else if (line.type === "judgement") {
        for (const s of line.spends) judged.add(spendKey(s));
      } else {
        for (const s of line.spends) {
          this.markKey(spendKey(s), s.amount !== null);
          if (line.type === "verdict" && line.judge.status === "queued") this.waiting.push(spendKey(s));
        }
        if (line.type === "verdict") {
          for (const h of line.rules) if (h.rule !== RULES.fleetWave) this.flags.push({ vault: h.vault, time: h.time });
        }
      }
    }
    this.waiting = [...new Set(this.waiting.filter((k) => !judged.has(k)))];
  }

  get judgeOn(): boolean {
    return this.opts.judge !== undefined;
  }

  /** Appends the line that says a watch began, with the vaults it covers. */
  start(vaults: string[]): void {
    this.opts.log.append({
      type: "start",
      at: this.iso(),
      network: this.opts.network,
      fleet: this.opts.fleet,
      vaults,
      judge: this.opts.judge ? `on (${this.opts.judge.model})` : "off: no API key, the rules alone decide",
    });
  }

  /** Records a reading that failed as a whole, once per distinct failure. */
  readFailed(error: string): void {
    this.noteCoverage([], error);
  }

  /**
   * Runs the rules on the spends in `reading` not judged before and appends
   * their verdict; undefined when none is recent enough to judge. Older
   * unseen spends are logged as history.
   */
  pass(reading: FleetReading): Verdict | undefined {
    const units = new Map(reading.vaults.map((v) => [v.terms.name, v.terms.unit]));
    const incomplete = reading.vaults.filter((v) => !v.complete).map((v) => ({ vault: v.terms.name, gaps: v.gaps }));
    this.noteCoverage(incomplete);
    const unseen = reading.vaults
      .flatMap((v) =>
        v.spends.filter((s) => {
          const key = spendKey(s);
          if (this.settled.has(key)) return false;
          // Judged before with an unread amount: again only once it is read.
          return !this.provisional.has(key) || s.outflow !== undefined;
        }),
      )
      .sort((a, b) => a.time - b.time || a.vault.localeCompare(b.vault));
    const old = unseen.filter((s) => s.time < reading.at - HISTORY_MS && !this.provisional.has(spendKey(s)));
    if (old.length > 0) {
      this.opts.log.append({
        type: "baseline",
        at: this.iso(),
        summary: `Took ${old.length} spend${old.length === 1 ? "" : "s"} older than ${HISTORY_MS / 60_000} minutes as history, not judged.`,
        spends: old.map((s) => spendLine(s, units)),
      });
      for (const s of old) this.markKey(spendKey(s), s.outflow !== undefined);
    }
    const fresh = unseen.filter((s) => !old.includes(s));
    if (fresh.length === 0) return undefined;

    const hits: RuleHit[] = [];
    for (const s of fresh) {
      const v = reading.vaults.find((x) => x.terms.name === s.vault)!;
      // The vault's spends before this one, in the chain order the reader gave.
      const prior = v.spends.slice(0, v.spends.indexOf(s));
      const mine = spendRules(v.terms, prior, s);
      hits.push(...mine);
      if (mine.length > 0) {
        const flag = { vault: s.vault, time: s.time };
        const wave = fleetWave(this.flags, flag);
        if (wave && !hits.some((h) => h.rule === RULES.fleetWave)) hits.push(wave);
        this.flags.push(flag);
      }
    }
    const verdict: Verdict = {
      type: "verdict",
      at: this.iso(),
      action: hits.length > 0 ? "freeze" : "watch",
      decidedBy: hits.length > 0 ? ["rules"] : [],
      summary: summary(fresh, hits, units),
      spends: fresh.map((s) => spendLine(s, units)),
      rules: hits,
      judge: this.opts.judge ? { status: "queued" } : { status: "off" },
      incomplete,
    };
    this.opts.log.append(verdict);
    for (const s of fresh) this.markKey(spendKey(s), s.outflow !== undefined);
    if (this.opts.judge) this.queue(fresh.map(spendKey));
    return verdict;
  }

  /**
   * Asks the judge about the spends waiting for it, when the meter allows a
   * call; undefined when there is nothing to ask, a call is already running or
   * the meter refuses. Passes never wait for this.
   */
  async judgeWaiting(reading: FleetReading): Promise<Judgement | undefined> {
    const judge = this.opts.judge;
    if (!judge || this.judging || this.waiting.length === 0) return undefined;
    const byKey = new Map(reading.vaults.flatMap((v) => v.spends.map((s) => [spendKey(s), s] as const)));
    const keys = this.waiting.filter((k) => byKey.has(k));
    if (keys.length === 0) return undefined;
    const spends = keys.map((k) => byKey.get(k)!);
    const vaults = new Set(spends.map((s) => s.vault));
    const recent = this.flagsAsHits(reading.at, vaults);
    const input = judgeInput(reading.vaults, spends, recent, reading.at);
    if (!this.opts.meter!.reserve(worstCaseUsd(input)).ok) return undefined;
    this.judging = true;
    let record: JudgeRecord;
    try {
      const a = await judge.judge(input);
      record = { status: "ok", model: judge.model, risk: a.risk, reason: a.reason, freeze: a.freeze };
    } catch (e) {
      record = { status: "error", model: judge.model, error: (e instanceof Error ? e.message : String(e)).slice(0, 300) };
    } finally {
      this.judging = false;
    }
    const freeze = record.status === "ok" && record.freeze && record.risk >= JUDGE_FREEZE_RISK;
    const line: Judgement = {
      type: "judgement",
      at: this.iso(),
      action: freeze ? "freeze" : "watch",
      decidedBy: freeze ? ["judge"] : [],
      summary:
        record.status === "ok"
          ? `${freeze ? "Freeze: the" : "The"} judge rated the risk ${record.risk} of 100: ${record.reason}`
          : `The judge gave no answer, so the rules decided these spends: ${record.status === "error" ? record.error : ""}`,
      spends: spends.map((s) => ({ vault: s.vault, txHash: s.txHash })),
      judge: record,
    };
    this.opts.log.append(line);
    const done = new Set(keys);
    this.waiting = this.waiting.filter((k) => !done.has(k));
    return line;
  }

  /** The rule hits of the last HISTORY_MS on `vaults`, as context for the judge. */
  private flagsAsHits(at: number, vaults: Set<string>): RuleHit[] {
    return this.opts.log
      .read()
      .flatMap((l) => (l.type === "verdict" ? l.rules : []))
      .filter((h) => vaults.has(h.vault) && h.time >= at - HISTORY_MS);
  }

  private queue(keys: string[]): void {
    this.waiting = [...new Set([...this.waiting, ...keys])];
    const over = this.waiting.length - JUDGE_QUEUE_MAX;
    if (over <= 0) return;
    const dropped = this.waiting.slice(0, over);
    this.waiting = this.waiting.slice(over);
    this.opts.log.append({
      type: "judgement",
      at: this.iso(),
      action: "watch",
      decidedBy: [],
      summary: `${dropped.length} spends waited too long for the judge and were left to the rules.`,
      spends: dropped.map((k) => ({ vault: k.slice(0, k.lastIndexOf(":")), txHash: k.slice(k.lastIndexOf(":") + 1) })),
      judge: { status: "skipped", note: `more than ${JUDGE_QUEUE_MAX} spends were waiting` },
    });
  }

  private markKey(key: string, amountKnown: boolean): void {
    if (amountKnown) {
      this.settled.add(key);
      this.provisional.delete(key);
    } else {
      this.provisional.add(key);
    }
  }

  private noteCoverage(incomplete: { vault: string; gaps: string[] }[], error?: string): void {
    const key = coverageKey(incomplete, error);
    if (key === this.coverage) return;
    this.coverage = key;
    this.opts.log.append({
      type: "coverage",
      at: this.iso(),
      summary: error
        ? `The fleet could not be read: ${error}`
        : incomplete.length === 0
          ? "Every vault's history reads as complete again."
          : `Not every spend can be seen: ${incomplete.map((v) => v.vault).join(", ")} ${incomplete.length === 1 ? "has" : "have"} gaps in their history.`,
      incomplete,
      ...(error ? { error } : {}),
    });
  }

  private iso(): string {
    return new Date(this.now()).toISOString();
  }
}

function coverageKey(incomplete: { vault: string; gaps: string[] }[], error?: string): string {
  return JSON.stringify({ incomplete, error: error ?? null });
}

function spendLine(s: Spend, units: Map<string, string>): SpendLine {
  return {
    vault: s.vault,
    txHash: s.txHash,
    time: new Date(s.time).toISOString(),
    amount: s.outflow === undefined ? null : s.outflow.toString(),
    unit: units.get(s.vault) ?? "lovelace",
  };
}

function summary(fresh: Spend[], hits: RuleHit[], units: Map<string, string>): string {
  if (hits.length > 0) {
    const names = [...new Set(hits.map((h) => h.rule))].join(", ");
    return `Freeze: ${names} fired. ${hits.map((h) => h.text).join(" ")}`;
  }
  const vaults = [...new Set(fresh.map((s) => s.vault))];
  const unread = fresh.filter((s) => s.outflow === undefined).length;
  const unit = new Set(vaults.map((v) => units.get(v))).size === 1 ? units.get(vaults[0]) : undefined;
  const sum = unit && unread === 0 ? ` (${amount(fresh.reduce((n, s) => n + s.outflow!, 0n), unit)} in all)` : "";
  const gap = unread > 0 ? ` ${unread} amount${unread === 1 ? "" : "s"} could not be read yet and will be judged again once read.` : "";
  return `Watching: ${fresh.length} new spend${fresh.length === 1 ? "" : "s"} from ${vaults.join(", ")}${sum}, no rule fired.${gap}`;
}
