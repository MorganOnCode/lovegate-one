import { JUDGE_FREEZE_RISK, JUDGE_MAX_SPENDS, judgeInput, worstCaseUsd, type Judge } from "./judge.js";
import type { VerdictLog } from "./log.js";
import type { JudgeMeter, Refusal } from "./meter.js";
import { spendKey, type FleetReading, type Spend } from "./model.js";
import { describeFailure, Plain } from "./redact.js";
import { amount, fleetWave, RULES, spendRules, type Flag, type RuleHit } from "./rules.js";

// One guardian pass takes a fresh reading of every vault, runs the rules on
// each spend it has not judged, in chain order, and appends the verdict at
// once: a rule hit is a freeze on its own and never waits for the judge.
// The judge runs apart from the passes, on the spends waiting for it, and
// appends its own line; it can add a freeze at risk 80 or more and can never
// cancel one. With no judge, no budget left or a failed call, the rules alone
// decide. Everything the guardian must remember is in its log, with one
// exception: a judge's answer whose line could not be written is kept in
// memory and written on a later turn; a crash loses it, and after a restart
// its spends, still queued in the log, go to the judge again.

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

/**
 * A spend as the log keeps it. `historyWhole` false: the vault's earlier
 * history had gaps when it was decided, so it is decided again once whole.
 */
export type SpendLine = { vault: string; txHash: string; time: string; amount: string | null; unit: string; historyWhole: boolean };
/** A spend's place in the judge's queue: a judgement settles it only at the same revision. */
export type QueuedSpend = { vault: string; txHash: string; rev: number };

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
  /** "queued" when spends wait for the judge's line; "off" without a judge; "skipped" when none may go to it. */
  judge: JudgeRecord;
  /** The spends of this verdict that wait for the judge, at their queue revision. */
  queued: QueuedSpend[];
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
  /** Every waiting spend this line settles, at the queue revision it was sent at. */
  spends: QueuedSpend[];
  judge: JudgeRecord;
};

/** `judgeFrom`: spends before this time go to the rules alone; a later start on this log keeps it. */
export type StartLine = { type: "start"; at: string; network: string; fleet: string; source: string; vaults: string[]; judge: string; judgeFrom?: string };
/** Spends taken as history: seen, counted in baselines, never judged. */
export type BaselineLine = { type: "baseline"; at: string; summary: string; spends: SpendLine[] };
/** A change in how much of the fleet the guardian can see: which vaults it read, which have gaps. */
export type CoverageLine = {
  type: "coverage";
  at: string;
  summary: string;
  read: string[];
  /** Of the vaults read, those found unchanged, whose last whole history was reused instead of read again. */
  reused?: string[];
  incomplete: { vault: string; gaps: string[] }[];
  error?: string;
};
/** The judge meter began refusing calls for a reason other than pacing, or allows them again. */
export type MeterLine = { type: "meter"; at: string; state: Exclude<Refusal, "gap"> | "ok"; summary: string };
export type LogLine = Verdict | Judgement | StartLine | BaselineLine | CoverageLine | MeterLine;

export type GuardianOptions = {
  log: VerdictLog;
  /** The network and fleet this log belongs to; a log of another is refused. */
  network: string;
  fleet: string;
  judge?: Judge;
  /** Required with a judge: the shared ledger of paid calls. */
  meter?: JudgeMeter;
  /** Where the chain is read from, for the start line, e.g. "preprod via Blockfrost". */
  source?: string;
  /** Spends before this POSIX ms time are decided by the rules alone, never sent to the judge. */
  judgeFrom?: number;
  /** The guardian's clock for its lines, POSIX ms; replays pass the chain's time. */
  now?: () => number;
};

/** A spend waiting for the judge: its place in the queue and the rule hits that came with it. */
type Waiting = { rev: number; time: number; hits: RuleHit[] };

/** What was missing when a spend was decided: it is decided again when either arrives. */
type Seen = { amount: boolean; whole: boolean };

export class Guardian {
  /** Spends decided with their amount and a whole history: never decided again. */
  private readonly settled = new Set<string>();
  /** Spends decided while their amount or earlier history was missing, and what was known. */
  private readonly provisional = new Map<string, Seen>();
  /** Spends waiting for the judge, by identity. */
  private readonly waiting = new Map<string, Waiting>();
  private rev = 0;
  private readonly flags: Flag[] = [];
  private coverage = "";
  /** The meter's last logged state, so a lasting refusal is written once. */
  private meterState: MeterLine["state"] = "ok";
  private judging = false;
  /**
   * The batch at the judge: sent, then answered with a line not yet written.
   * Its exact revisions are never trimmed from the queue, and an answered
   * line is written before any other call is paid for.
   */
  private sent?: { batch: [string, Waiting][]; line?: Judgement };
  private readonly now: () => number;
  /** The judge's start time: the one given, else the one this log was started with. */
  private judgeFrom?: number;

  constructor(private readonly opts: GuardianOptions) {
    if (opts.judge && !opts.meter) throw new Error("A judge needs a meter");
    this.now = opts.now ?? Date.now;
    this.judgeFrom = opts.judgeFrom;
    // The caller claims the log before this (VerdictLog.claim). Lines are
    // replayed in the order written: a judgement settles only the queue
    // revision it was sent, so a spend queued again later waits again.
    for (const line of opts.log.read()) {
      if (line.type === "start") {
        if (line.network !== opts.network || line.fleet !== opts.fleet) {
          throw new Plain(`${opts.log.path} is the log of fleet ${line.fleet} on ${line.network}, not ${opts.fleet} on ${opts.network}`);
        }
        if (opts.judgeFrom === undefined && line.judgeFrom !== undefined) this.judgeFrom = Date.parse(line.judgeFrom);
      } else if (line.type === "coverage") {
        this.coverage = coverageKey(line.read ?? [], line.reused ?? [], line.incomplete, line.error);
      } else if (line.type === "meter") {
        this.meterState = line.state;
      } else if (line.type === "judgement") {
        for (const s of line.spends) this.settle(spendKey(s), s.rev);
      } else if (line.type === "baseline") {
        for (const s of line.spends) this.settled.add(spendKey(s));
      } else {
        for (const s of line.spends) this.mark(spendKey(s), { amount: s.amount !== null, whole: s.historyWhole !== false });
        const times = new Map(line.spends.map((s) => [spendKey(s), Date.parse(s.time)]));
        for (const q of line.queued ?? []) {
          const key = spendKey(q);
          this.waiting.set(key, { rev: q.rev, time: times.get(key) ?? 0, hits: hitsFor(line.rules, q) });
          this.rev = Math.max(this.rev, q.rev);
        }
        for (const h of line.rules) if (h.rule !== RULES.fleetWave) this.flags.push({ vault: h.vault, txHash: h.txHash, time: h.time });
      }
    }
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
      source: this.opts.source ?? "a recording",
      vaults,
      judge: this.opts.judge ? `on (${this.opts.judge.model})` : "off: no API key, the rules alone decide",
      ...(this.judgeFrom !== undefined ? { judgeFrom: new Date(this.judgeFrom).toISOString() } : {}),
    });
  }

  /** Records a reading that failed as a whole, once per distinct failure; `error` must already be safe to log (redact.ts). */
  readFailed(error: string): void {
    this.noteCoverage([], [], [], error);
  }

  /**
   * Runs the rules on the spends in `reading` not judged before and appends
   * their verdict; undefined when none is recent enough to judge. Older
   * unseen spends are logged as history.
   */
  pass(reading: FleetReading): Verdict | undefined {
    // Decisions use only usable vaults; an unusable entry's place label is for coverage alone.
    const usable = reading.vaults.filter((v) => !v.unusable);
    const units = new Map(usable.map((v) => [v.terms.name, v.terms.unit]));
    const whole = new Map(usable.map((v) => [v.terms.name, v.complete]));
    const seen = (s: Spend): Seen => ({ amount: s.outflow !== undefined, whole: whole.get(s.vault) === true });
    const incomplete = reading.vaults.filter((v) => !v.complete).map((v) => ({ vault: v.terms.name, gaps: v.gaps }));
    const read = reading.vaults.filter((v) => !v.error);
    this.noteCoverage(read.map((v) => v.terms.name), read.filter((v) => v.reused).map((v) => v.terms.name), incomplete);
    const unseen = usable
      .flatMap((v) =>
        v.spends.filter((s) => {
          const key = spendKey(s);
          if (this.settled.has(key)) return false;
          // Decided before with something missing: again only once it arrives.
          const before = this.provisional.get(key);
          if (!before) return true;
          const now = seen(s);
          return (now.amount && !before.amount) || (now.whole && !before.whole);
        }),
      )
      .sort((a, b) => a.time - b.time || a.vault.localeCompare(b.vault));
    const old = unseen.filter((s) => s.time < reading.at - HISTORY_MS && !this.provisional.has(spendKey(s)));
    if (old.length > 0) {
      this.opts.log.append({
        type: "baseline",
        at: this.iso(),
        summary: `Took ${old.length} spend${old.length === 1 ? "" : "s"} older than ${HISTORY_MS / 60_000} minutes as history, not judged.`,
        spends: old.map((s) => spendLine(s, units, whole)),
      });
      // History is settled whatever could be read of it: a days-old spend never freezes the fleet.
      for (const s of old) this.settled.add(spendKey(s));
    }
    const fresh = unseen.filter((s) => !old.includes(s));
    if (fresh.length === 0) return undefined;

    const hits: RuleHit[] = [];
    // Kept in memory only once the verdict naming them is in the log, so a restart and a retry agree.
    const flagged: Flag[] = [];
    for (const s of fresh) {
      const v = usable.find((x) => x.terms.name === s.vault)!;
      // The vault's spends before this one, in the chain order the reader gave.
      const prior = v.spends.slice(0, v.spends.indexOf(s));
      const mine = spendRules(v.terms, prior, s, v.complete);
      hits.push(...mine);
      if (mine.length > 0) {
        const flag = { vault: s.vault, txHash: s.txHash, time: s.time };
        const wave = fleetWave([...this.flags, ...flagged], flag);
        if (wave && !hits.some((h) => h.rule === RULES.fleetWave)) hits.push(wave);
        flagged.push(flag);
      }
    }
    const eligible = this.opts.judge ? fresh.filter((s) => s.time >= (this.judgeFrom ?? -Infinity)) : [];
    const queued = eligible.map((s) => ({ vault: s.vault, txHash: s.txHash, rev: ++this.rev }));
    const verdict: Verdict = {
      type: "verdict",
      at: this.iso(),
      action: hits.length > 0 ? "freeze" : "watch",
      decidedBy: hits.length > 0 ? ["rules"] : [],
      summary: summary(fresh, hits, units),
      spends: fresh.map((s) => spendLine(s, units, whole)),
      rules: hits,
      judge: !this.opts.judge
        ? { status: "off" }
        : queued.length > 0
          ? { status: "queued" }
          : { status: "skipped", note: "these spends are before the judge's start time; the rules alone decide them" },
      queued,
      incomplete,
    };
    this.opts.log.append(verdict);
    this.flags.push(...flagged);
    for (const s of fresh) this.mark(spendKey(s), seen(s));
    if (queued.length > 0) this.queue(queued, eligible, hits);
    return verdict;
  }

  /**
   * Asks the judge about the spends waiting for it, when the meter allows a
   * call; undefined when there is nothing to ask, a call is already running or
   * the meter refuses. Passes never wait for this.
   */
  async judgeWaiting(reading: FleetReading): Promise<Judgement | undefined> {
    const judge = this.opts.judge;
    if (!judge || this.judging) return undefined;
    if (this.sent?.line) return this.publish();
    // A trim whose skip line could not be written, here or before a restart, is done
    // first, so the oldest spends past the cap never reach the judge.
    this.trimQueue();
    if (this.waiting.size === 0) return undefined;
    const byKey = new Map(reading.vaults.flatMap((v) => v.spends.map((s) => [spendKey(s), s] as const)));
    // The batch is chosen once: the newest waiting spends the reading holds,
    // up to what one call takes. Exactly these are sent and settled.
    const batch = [...this.waiting.entries()]
      .filter(([k]) => byKey.has(k))
      .sort((a, b) => a[1].time - b[1].time)
      .slice(-JUDGE_MAX_SPENDS);
    if (batch.length === 0) return undefined;
    const spends = batch.map(([k]) => byKey.get(k)!);
    const hits = [...new Map(batch.flatMap(([, w]) => w.hits).map((h) => [`${h.rule}:${h.vault}:${h.txHash ?? h.time}`, h])).values()];
    const input = judgeInput(reading.vaults.filter((v) => !v.unusable), spends, hits, reading.at);
    const reservation = this.opts.meter!.reserve(worstCaseUsd(input));
    this.noteMeter(reservation.ok ? "ok" : reservation.kind, reservation.ok ? "" : reservation.note);
    if (!reservation.ok) return undefined;
    this.sent = { batch };
    this.judging = true;
    let record: JudgeRecord;
    try {
      const a = await judge.judge(input);
      record = { status: "ok", model: judge.model, risk: a.risk, reason: a.reason, freeze: a.freeze };
    } catch (e) {
      record = { status: "error", model: judge.model, error: describeFailure("the judge call", e) };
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
      spends: batch.map(([k, w]) => ({ ...identity(k), rev: w.rev })),
      judge: record,
    };
    this.sent.line = line;
    return this.publish();
  }

  /**
   * Writes a judge's answer whose line could not be written before; needs no
   * chain reading, so a watch can deliver a known freeze while its provider
   * is down. Undefined when no answer waits.
   */
  republish(): Judgement | undefined {
    return this.sent?.line ? this.publish() : undefined;
  }

  private publish(): Judgement {
    const { batch, line } = this.sent!;
    this.opts.log.append(line!);
    this.sent = undefined;
    // A spend queued again while the call ran (its amount read since) keeps waiting.
    for (const [k, w] of batch) this.settle(k, w.rev);
    return line!;
  }

  private queue(queued: QueuedSpend[], spends: Spend[], hits: RuleHit[]): void {
    for (const [i, s] of spends.entries()) this.waiting.set(spendKey(s), { rev: queued[i].rev, time: s.time, hits: hitsFor(hits, s) });
    this.trimQueue();
  }

  /** Leaves the oldest spends past the queue's cap to the rules, once their skip line is written. */
  private trimQueue(): void {
    const over = this.waiting.size - JUDGE_QUEUE_MAX;
    if (over <= 0) return;
    // A revision at the judge is not left to the rules: its own judgement will name it.
    // A newer correction of the same spend can still be trimmed.
    const atJudge = new Set(this.sent?.batch.map(([k, w]) => `${k}#${w.rev}`));
    const dropped = [...this.waiting.entries()]
      .filter(([k, w]) => !atJudge.has(`${k}#${w.rev}`))
      .sort((a, b) => a[1].time - b[1].time)
      .slice(0, over);
    if (dropped.length === 0) return;
    this.opts.log.append({
      type: "judgement",
      at: this.iso(),
      action: "watch",
      decidedBy: [],
      summary: `${dropped.length} spends waited too long for the judge and were left to the rules.`,
      spends: dropped.map(([k, w]) => ({ ...identity(k), rev: w.rev })),
      judge: { status: "skipped", note: `more than ${JUDGE_QUEUE_MAX} spends were waiting` },
    });
    for (const [k] of dropped) this.waiting.delete(k);
  }

  private mark(key: string, seen: Seen): void {
    if (seen.amount && seen.whole) {
      this.settled.add(key);
      this.provisional.delete(key);
    } else {
      this.provisional.set(key, seen);
    }
  }

  /** A judgement settles a waiting spend only at the revision it was sent; older logs carry none. */
  private settle(key: string, rev: number | undefined): void {
    if (rev === undefined || this.waiting.get(key)?.rev === rev) this.waiting.delete(key);
  }

  /** Logs the meter's refusals other than pacing, once each time the reason changes. */
  private noteMeter(state: Refusal | "ok", note: string): void {
    if (state === "gap" || state === this.meterState) return;
    this.opts.log.append({
      type: "meter",
      at: this.iso(),
      state,
      summary: state === "ok" ? "The judge meter allows calls again." : `The judge is paused and the rules alone decide: ${note}`,
    });
    this.meterState = state;
  }

  private noteCoverage(read: string[], reused: string[], incomplete: { vault: string; gaps: string[] }[], error?: string): void {
    const key = coverageKey(read, reused, incomplete, error);
    if (key === this.coverage) return;
    this.opts.log.append({
      type: "coverage",
      at: this.iso(),
      summary: (error
        ? `The fleet could not be read: ${error}`
        : incomplete.length === 0
          ? `Read ${read.join(", ")}; every history reads as complete.`
          : `Read ${read.length === 0 ? "no vault" : read.join(", ")}; not every spend can be seen: ${incomplete.map((v) => v.vault).join(", ")} ${incomplete.length === 1 ? "has" : "have"} gaps.`
      ) + (reused.length > 0 ? ` Unchanged since the last poll: ${reused.join(", ")}.` : ""),
      read,
      reused,
      incomplete,
      ...(error ? { error } : {}),
    });
    this.coverage = key;
  }

  private iso(): string {
    return new Date(this.now()).toISOString();
  }
}

function coverageKey(read: string[], reused: string[], incomplete: { vault: string; gaps: string[] }[], error?: string): string {
  return JSON.stringify({ read, reused, incomplete, error: error ?? null });
}

/** The hits about this spend: its own, and the fleet wave it completed. */
function hitsFor(hits: RuleHit[], s: { vault: string; txHash: string }): RuleHit[] {
  return hits.filter((h) => h.vault === s.vault && h.txHash === s.txHash);
}

/** A spend key back to its vault and transaction; a vault name may itself hold ":". */
function identity(key: string): { vault: string; txHash: string } {
  const at = key.lastIndexOf(":");
  return { vault: key.slice(0, at), txHash: key.slice(at + 1) };
}

function spendLine(s: Spend, units: Map<string, string>, whole: Map<string, boolean>): SpendLine {
  return {
    vault: s.vault,
    txHash: s.txHash,
    time: new Date(s.time).toISOString(),
    amount: s.outflow === undefined ? null : s.outflow.toString(),
    unit: units.get(s.vault) ?? "lovelace",
    historyWhole: whole.get(s.vault) === true,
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
