import { readFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Recording } from "../src/chain.js";
import { VerdictLog } from "../src/log.js";
import { JudgeMeter } from "../src/meter.js";

/**
 * The live demo's three preprod vaults as the history reader read them on
 * 12 Dec 2026: agent-1 (30 ADA a day), agent-2 (closed, no spends) and
 * agent-3 (30 ADA an hour, the hosted demo's live agent). Real chain data.
 */
export function recorded(): Recording {
  return JSON.parse(readFileSync(new URL("./fixtures/preprod-live.json", import.meta.url), "utf-8")) as Recording;
}

export function freshLog(): VerdictLog {
  return new VerdictLog(join(mkdtempSync(join(tmpdir(), "guardian-")), "verdicts.jsonl"));
}

/** A judge meter in a fresh folder whose clock moves 31 s per call, past the 30 s gap. */
export function freshMeter(): JudgeMeter {
  let t = Date.parse("2026-12-13T00:00:00Z");
  return new JudgeMeter(join(mkdtempSync(join(tmpdir(), "meter-")), "meter.jsonl"), () => (t += 31_000));
}

/**
 * A hijacked fleet replayed from the recording: from `start`, agent-1 and
 * agent-3 each repeat their own recorded agent-signed spends (same amounts,
 * payees and signers) every 30 seconds, until the next one would pass the
 * vault's per-period budget, which the chain would refuse. Only the timing is
 * changed. A hijacker holds the agent key, not the owner's, so co-signed
 * spends are left out.
 */
export function replayedDrain(start: number): Recording {
  const rec = recorded();
  const vaults = rec.vaults.map((v) => {
    if (v.terms.name !== "agent-1" && v.terms.name !== "agent-3") return v;
    const own = v.spends.filter((s) => JSON.stringify(s.signedBy) === JSON.stringify(["agent"]));
    const drain: typeof v.spends = [];
    let spent = 0n;
    for (let i = 0; ; i++) {
      const s = own[i % own.length];
      if (spent + BigInt(s.outflow!) > BigInt(v.terms.maxSpend)) break;
      spent += BigInt(s.outflow!);
      // The two vaults alternate, 15 s apart, so each spends every 30 s.
      const offset = v.terms.name === "agent-1" ? 0 : 15_000;
      drain.push({ ...s, txHash: `drain-${v.terms.name}-${i}`, time: start + offset + i * 30_000 });
    }
    return { ...v, spends: [...v.spends, ...drain] };
  });
  return { ...rec, vaults };
}

/** POSIX ms of the last recorded spend. */
export function lastRecordedSpend(): number {
  return Math.max(...recorded().vaults.flatMap((v) => v.spends.map((s) => s.time)));
}

/**
 * The first UTC midnight after the recording: the start of a period for both
 * agent-1 (daily) and agent-3 (hourly), where a drain's budget is fresh.
 */
export function drainStart(): number {
  const day = 86_400_000;
  return (Math.floor(lastRecordedSpend() / day) + 1) * day;
}
