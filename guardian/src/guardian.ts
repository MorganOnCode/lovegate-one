import { JUDGE_FREEZE_RISK, judgeInput, type Judge } from "./judge.js";
import type { VerdictLog } from "./log.js";
import type { FleetReading, Spend } from "./model.js";
import { amount, fleetWave, RULES, spendRules, type Flag, type RuleHit } from "./rules.js";

// One guardian pass: take a fresh reading of every vault, find the spends not
// judged before, run the rules on each in chain order, ask the judge when one
// is kept, and append one verdict. Rules decide first and can freeze alone;
// the judge can add a freeze at risk 80 or more and can never cancel one; with
// no judge, a throttled judge or a failed call, the rules alone decide.

/** At most one judge call per this many ms of the guardian's clock. */
export const JUDGE_MIN_GAP_MS = 30_000;
/** At most this many judge calls per UTC day, counted from the log. */
export const JUDGE_DAILY_CAP = 200;
/**
 * A spend first seen more than this long after its block is history, not
 * news: a guardian starting on a fleet with days of spends, or back from a
 * long stop, takes them as the baseline instead of freezing over them.
 */
export const HISTORY_MS = 60 * 60_000;

export type JudgeRecord =
  | { status: "off" }
  | { status: "skipped"; note: string }
  | { status: "error"; model: string; error: string }
  | { status: "ok"; model: string; risk: number; reason: string; freeze: boolean };

export type Verdict = {
  type: "verdict";
  /** Guardian clock, ISO. */
  at: string;
  action: "watch" | "freeze";
  /** Who asked for the freeze; empty when watching. */
  decidedBy: ("rules" | "judge")[];
  summary: string;
  spends: { vault: string; txHash: string; time: string; amount: string | null; unit: string }[];
  rules: RuleHit[];
  judge: JudgeRecord;
  /** Vaults whose history could not be checked as whole, and why. */
  incomplete: { vault: string; gaps: string[] }[];
};

export type StartLine = { type: "start"; at: string; vaults: string[]; judge: string };
/** Spends taken as history: seen, counted in baselines, never judged. */
export type BaselineLine = { type: "baseline"; at: string; summary: string; spends: Verdict["spends"] };
export type LogLine = Verdict | StartLine | BaselineLine;

export type GuardianOptions = {
  log: VerdictLog;
  judge?: Judge;
  /** The guardian's clock, POSIX ms; replays pass the chain's time. */
  now?: () => number;
};

export class Guardian {
  private readonly seen = new Set<string>();
  private readonly flags: Flag[] = [];
  private judgeCalls: number[] = [];
  /** Spends and hits a throttled judge has not seen yet, for its next call. */
  private pending: { spends: Spend[]; hits: RuleHit[] } = { spends: [], hits: [] };
  private readonly now: () => number;

  constructor(private readonly opts: GuardianOptions) {
    this.now = opts.now ?? Date.now;
    // The log is the memory: spends already judged stay judged, flags still
    // count towards a fleet wave, and judge calls count towards the cap.
    for (const line of opts.log.read()) {
      if (line.type === "start") continue;
      for (const s of line.spends) this.seen.add(s.txHash);
      if (line.type !== "verdict") continue;
      for (const h of line.rules) if (h.rule !== RULES.fleetWave) this.flags.push({ vault: h.vault, time: h.time });
      if (line.judge.status === "ok" || line.judge.status === "error") this.judgeCalls.push(Date.parse(line.at));
    }
  }

  get judgeOn(): boolean {
    return this.opts.judge !== undefined;
  }

  /** Appends the line that says a watch began, with the vaults it covers. */
  start(vaults: string[]): void {
    this.opts.log.append({
      type: "start",
      at: new Date(this.now()).toISOString(),
      vaults,
      judge: this.opts.judge ? `on (${this.opts.judge.model})` : "off: no API key, the rules alone decide",
    });
  }

  /**
   * Judges the spends in `reading` not seen before; undefined when none is
   * recent enough to judge. Older unseen spends are logged as history.
   */
  async pass(reading: FleetReading): Promise<Verdict | undefined> {
    const unseen = reading.vaults
      .flatMap((v) => v.spends.filter((s) => !this.seen.has(s.txHash)))
      .sort((a, b) => a.time - b.time || a.vault.localeCompare(b.vault));
    const units = new Map(reading.vaults.map((v) => [v.terms.name, v.terms.unit]));
    const old = unseen.filter((s) => s.time < reading.at - HISTORY_MS);
    if (old.length > 0) {
      this.opts.log.append({
        type: "baseline",
        at: new Date(this.now()).toISOString(),
        summary: `Took ${old.length} spend${old.length === 1 ? "" : "s"} older than ${HISTORY_MS / 60_000} minutes as history, not judged.`,
        spends: old.map((s) => spendLine(s, units)),
      });
      for (const s of old) this.seen.add(s.txHash);
    }
    const fresh = unseen.filter((s) => s.time >= reading.at - HISTORY_MS);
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

    const judge = await this.askJudge(reading, fresh, hits);
    const byRules = hits.length > 0;
    const byJudge = judge.status === "ok" && judge.freeze && judge.risk >= JUDGE_FREEZE_RISK;
    const decidedBy: Verdict["decidedBy"] = [...(byRules ? (["rules"] as const) : []), ...(byJudge ? (["judge"] as const) : [])];
    const verdict: Verdict = {
      type: "verdict",
      at: new Date(this.now()).toISOString(),
      action: decidedBy.length > 0 ? "freeze" : "watch",
      decidedBy,
      summary: summary(fresh, hits, judge, units),
      spends: fresh.map((s) => spendLine(s, units)),
      rules: hits,
      judge,
      incomplete: reading.vaults.filter((v) => !v.complete).map((v) => ({ vault: v.terms.name, gaps: v.gaps })),
    };
    this.opts.log.append(verdict);
    for (const s of fresh) this.seen.add(s.txHash);
    return verdict;
  }

  private async askJudge(reading: FleetReading, fresh: Spend[], hits: RuleHit[]): Promise<JudgeRecord> {
    const judge = this.opts.judge;
    if (!judge) return { status: "off" };
    const now = this.now();
    const spends = [...this.pending.spends, ...fresh];
    const allHits = [...this.pending.hits, ...hits];
    const today = new Date(now).toISOString().slice(0, 10);
    this.judgeCalls = this.judgeCalls.filter((t) => new Date(t).toISOString().slice(0, 10) === today);
    const last = this.judgeCalls[this.judgeCalls.length - 1];
    let note: string | undefined;
    if (this.judgeCalls.length >= JUDGE_DAILY_CAP) note = `the judge's ${JUDGE_DAILY_CAP} calls for today are used up`;
    else if (last !== undefined && now - last < JUDGE_MIN_GAP_MS) note = `the judge was asked ${Math.round((now - last) / 1000)} s ago; these spends go to its next call`;
    if (note) {
      this.pending = { spends, hits: allHits };
      return { status: "skipped", note };
    }
    this.judgeCalls.push(now);
    this.pending = { spends: [], hits: [] };
    try {
      const a = await judge.judge(judgeInput(reading.vaults, spends, allHits, reading.at));
      return { status: "ok", model: judge.model, risk: a.risk, reason: a.reason, freeze: a.freeze };
    } catch (e) {
      return { status: "error", model: judge.model, error: (e instanceof Error ? e.message : String(e)).slice(0, 300) };
    }
  }
}

function spendLine(s: Spend, units: Map<string, string>): Verdict["spends"][number] {
  return {
    vault: s.vault,
    txHash: s.txHash,
    time: new Date(s.time).toISOString(),
    amount: s.outflow === undefined ? null : s.outflow.toString(),
    unit: units.get(s.vault) ?? "lovelace",
  };
}

function summary(fresh: Spend[], hits: RuleHit[], judge: JudgeRecord, units: Map<string, string>): string {
  const judged = judge.status === "ok" ? ` The judge rated the risk ${judge.risk} of 100: ${judge.reason}` : "";
  if (hits.length > 0) {
    const names = [...new Set(hits.map((h) => h.rule))].join(", ");
    return `Freeze: ${names} fired. ${hits.map((h) => h.text).join(" ")}${judged}`;
  }
  if (judge.status === "ok" && judge.freeze && judge.risk >= JUDGE_FREEZE_RISK) return `Freeze: the judge asked for it.${judged}`;
  const vaults = [...new Set(fresh.map((s) => s.vault))];
  const unit = new Set(vaults.map((v) => units.get(v))).size === 1 ? (units.get(vaults[0]) ?? "lovelace") : undefined;
  const total = fresh.reduce((n, s) => n + Number(s.outflow ?? 0n), 0);
  const sum = unit ? ` (${amount(total, unit)} in all)` : "";
  return `Watching: ${fresh.length} new spend${fresh.length === 1 ? "" : "s"} from ${vaults.join(", ")}${sum}, no rule fired.${judged}`;
}
