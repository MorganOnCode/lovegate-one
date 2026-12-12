import { writeFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { fromRecording, readingAt } from "../src/chain.js";
import { Guardian, JUDGE_QUEUE_MAX, type LogLine } from "../src/guardian.js";
import { JUDGE_MODEL, type Judge, type JudgeAnswer } from "../src/judge.js";
import { VerdictLog } from "../src/log.js";
import { judgeBeside } from "../src/main.js";
import { drainStart, freshLog, freshMeter, recorded, replayedDrain } from "./recorded.js";

// Intent: review of the guardian: what the guardian remembers matches what it
// published. A flag, a coverage or meter notice is kept only once its line is
// in the log, so a retry and a restart decide alike; and a one-shot watch
// fails when a judgement cannot be written, while a daemon keeps going.

/** A full disk, as the file system reports it. */
const diskFull = () => Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });

/** A verdict log whose next line of one type cannot be written. */
class FailingLog extends VerdictLog {
  failNext?: LogLine["type"];
  override append(line: LogLine): void {
    if (line.type === this.failNext) {
      this.failNext = undefined;
      throw diskFull();
    }
    super.append(line);
  }
}
const failingLog = () => new FailingLog(freshLog().path);
const quiet: Judge = { model: JUDGE_MODEL, judge: async () => ({ risk: 10, reason: "routine", freeze: false }) };

describe("publication before memory", () => {
  it("counts no fleet wave from a flag whose verdict could not be written", () => {
    // agent-1 and agent-3 each fire burn speed 60 s into the replayed drain.
    const start = drainStart();
    const full = fromRecording(replayedDrain(start));
    const log = failingLog();
    const g = new Guardian({ log, network: "preprod", fleet: "f", now: () => 0 });
    const only = (name: string, t: number) => {
      const r = readingAt(full, t);
      return { ...r, vaults: r.vaults.filter((v) => v.terms.name === name) };
    };
    for (const t of [start, start + 20_000, start + 40_000]) {
      g.pass(only("agent-1", t));
      g.pass(only("agent-3", t));
    }
    log.failNext = "verdict";
    expect(() => g.pass(only("agent-1", start + 60_000))).toThrow(/no space left/);
    const agent3 = g.pass(only("agent-3", start + 60_000));
    expect(agent3?.rules.map((h) => h.rule)).toEqual(["burn-speed"]);
    // Retried, agent-1's freeze is published with the wave both flags now make.
    expect(g.pass(only("agent-1", start + 60_000))?.rules.map((h) => h.rule)).toEqual(["burn-speed", "fleet-wave"]);
  });

  it("writes a coverage notice on the next poll when it could not be written", () => {
    const reading = fromRecording(recorded());
    const log = failingLog();
    const g = new Guardian({ log, network: "preprod", fleet: "f", now: () => reading.at });
    log.failNext = "coverage";
    expect(() => g.pass(reading)).toThrow(/no space left/);
    g.pass(reading);
    expect(log.read().filter((l) => l.type === "coverage")).toHaveLength(1);
  });

  it("writes a meter notice on the next call when it could not be written", async () => {
    const reading = fromRecording(recorded());
    const log = failingLog();
    const meter = freshMeter();
    // A ledger row that cannot be trusted stops the judge until it is repaired.
    writeFileSync(meter.path, "not a ledger row\n");
    const g = new Guardian({ log, network: "preprod", fleet: "f", judge: quiet, meter, now: () => reading.at });
    g.pass(reading);
    log.failNext = "meter";
    await expect(g.judgeWaiting(reading)).rejects.toThrow(/no space left/);
    await g.judgeWaiting(reading);
    expect(log.read().flatMap((l) => (l.type === "meter" ? [l.state] : []))).toEqual(["ledger"]);
  });
});

describe("retrying what could not be written", () => {
  it("publishes the judge's freeze it already has, without paying for another call", async () => {
    const reading = fromRecording(recorded());
    const log = failingLog();
    const answers: JudgeAnswer[] = [{ risk: 92, reason: "drain pattern", freeze: true }, { risk: 5, reason: "routine", freeze: false }];
    let calls = 0;
    const judge: Judge = { model: JUDGE_MODEL, judge: async () => answers[calls++] };
    const g = new Guardian({ log, network: "preprod", fleet: "f", judge, meter: freshMeter(), now: () => reading.at });
    g.pass(reading);
    log.failNext = "judgement";
    await expect(g.judgeWaiting(reading)).rejects.toThrow(/no space left/);
    const retried = await g.judgeWaiting(reading);
    expect([calls, retried?.action, retried?.judge.status === "ok" && retried.judge.risk]).toEqual([1, "freeze", 92]);
    expect(log.read().filter((l) => l.type === "judgement").map((l) => l.action)).toEqual(["freeze"]);
  });

  it("leaves the oldest spends past the queue's cap to the rules before judging, after a restart", async () => {
    // agent-3's last recorded spend, repeated each second past the queue's cap.
    const rec = recorded();
    const v = rec.vaults.find((x) => x.terms.name === "agent-3")!;
    const last = v.spends[v.spends.length - 1];
    v.spends.push(...Array.from({ length: JUDGE_QUEUE_MAX + 5 }, (_, i) => ({ ...last, txHash: `burst-${i}`, time: last.time + (i + 1) * 1_000 })));
    const reading = readingAt(fromRecording(rec), last.time + (JUDGE_QUEUE_MAX + 6) * 1_000);
    const log = failingLog();
    const opts = { log, network: "preprod", fleet: "f", judge: quiet, now: () => reading.at };
    log.failNext = "judgement";
    expect(() => new Guardian({ ...opts, meter: freshMeter() }).pass(reading)).toThrow(/no space left/);
    const restarted = new Guardian({ ...opts, meter: freshMeter() });
    await restarted.judgeWaiting(reading);
    const judged = log.read().flatMap((l) => (l.type === "judgement" ? [l] : []));
    expect(judged.map((l) => l.judge.status)).toEqual(["skipped", "ok"]);
    const skipped = new Set(judged[0].spends.map((s) => s.txHash));
    expect(skipped.has("burst-0")).toBe(true);
    expect(judged[1].spends.some((s) => skipped.has(s.txHash))).toBe(false);
  });
});

describe("the judge beside a watch", () => {
  it("fails a one-shot watch when the judgement cannot be written, and only reports it in a daemon", async () => {
    const reading = fromRecording(recorded());
    const log = failingLog();
    const g = new Guardian({ log, network: "preprod", fleet: "f", judge: quiet, meter: freshMeter(), now: () => reading.at });
    g.pass(reading);
    log.failNext = "judgement";
    await expect(judgeBeside(g, reading, true, () => {})).rejects.toThrow("publishing the judgement failed (ENOSPC)");
    log.failNext = "judgement";
    await expect(judgeBeside(g, reading, false, () => {})).resolves.toBeUndefined();
    // The spends still waited, so the next call judges and publishes them.
    await judgeBeside(g, reading, true, () => {});
    expect(log.read().filter((l) => l.type === "judgement")).toHaveLength(1);
  });
});
