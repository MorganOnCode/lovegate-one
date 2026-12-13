import { fromRecording, jobFor, readingAt, type Recording } from "./chain.js";
import { Guardian, type Judgement, type Verdict } from "./guardian.js";
import type { Judge } from "./judge.js";
import type { VerdictLog } from "./log.js";
import type { JudgeMeter } from "./meter.js";

/** How often the live guardian reads every vault. */
export const POLL_MS = 20_000;

/**
 * Replays a recording as the guardian's polls would have seen it: one pass at
 * the end of each POLL_MS step that holds a spend, on the chain's clock, then
 * the judge when one is given. The judge's meter keeps its own clock, the wall
 * clock unless a test gives another, so a replay spends no more than a watch.
 */
export async function replay(
  rec: Recording,
  log: VerdictLog,
  judge?: { judge: Judge; meter: JudgeMeter },
  /** Spends before this POSIX ms time go to the rules alone, so a drill's paid calls go to the drill. */
  judgeFrom?: number,
  /** The owner's job descriptions by vault, from their jobs file; a recording carries none. */
  jobs: Record<string, string> = {},
): Promise<{ verdicts: Verdict[]; judgements: Judgement[] }> {
  await log.claim();
  try {
    return await run(rec, log, judge, judgeFrom, jobs);
  } finally {
    log.release();
  }
}

async function run(rec: Recording, log: VerdictLog, judge: { judge: Judge; meter: JudgeMeter } | undefined, judgeFrom: number | undefined, jobs: Record<string, string>) {
  const read = fromRecording(rec);
  const full = { ...read, vaults: read.vaults.map((v) => (jobFor(jobs, v.terms.name) ? { ...v, terms: { ...v.terms, job: jobFor(jobs, v.terms.name) } } : v)) };
  let clock = 0;
  const guardian = new Guardian({ log, network: rec.network, fleet: `replay:${rec.recordedAt}`, judge: judge?.judge, meter: judge?.meter, judgeFrom, now: () => clock });
  const times = [...new Set(full.vaults.flatMap((v) => v.spends.map((s) => Math.ceil(s.time / POLL_MS) * POLL_MS)))].sort((a, b) => a - b);
  clock = times[0] ?? full.at;
  guardian.start(full.vaults.map((v) => v.terms.name));
  const verdicts: Verdict[] = [];
  const judgements: Judgement[] = [];
  for (const t of times) {
    clock = t;
    const reading = readingAt(full, t);
    const v = guardian.pass(reading);
    if (v) verdicts.push(v);
    const j = await guardian.judgeWaiting(reading);
    if (j) judgements.push(j);
  }
  return { verdicts, judgements };
}
