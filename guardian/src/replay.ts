import { fromRecording, readingAt, type Recording } from "./chain.js";
import { Guardian, type Verdict } from "./guardian.js";
import type { Judge } from "./judge.js";
import type { VerdictLog } from "./log.js";

/** How often the live guardian reads every vault. */
export const POLL_MS = 20_000;

/**
 * Replays a recording as the guardian's polls would have seen it: one pass at
 * the end of each POLL_MS step that holds a spend, on the chain's clock.
 */
export async function replay(rec: Recording, log: VerdictLog, judge?: Judge): Promise<Verdict[]> {
  const full = fromRecording(rec);
  let clock = 0;
  const guardian = new Guardian({ log, judge, now: () => clock });
  const times = [...new Set(full.vaults.flatMap((v) => v.spends.map((s) => Math.ceil(s.time / POLL_MS) * POLL_MS)))].sort((a, b) => a - b);
  clock = times[0] ?? full.at;
  guardian.start(full.vaults.map((v) => v.terms.name));
  const verdicts: Verdict[] = [];
  for (const t of times) {
    clock = t;
    const v = await guardian.pass(readingAt(full, t));
    if (v) verdicts.push(v);
  }
  return verdicts;
}

