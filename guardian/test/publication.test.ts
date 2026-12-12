import { writeFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { fromRecording, readingAt } from "../src/chain.js";
import { Guardian, JUDGE_QUEUE_MAX, type LogLine } from "../src/guardian.js";
import { JUDGE_MODEL, type Judge, type JudgeAnswer } from "../src/judge.js";
import { VerdictLog } from "../src/log.js";
import { judgeBeside, keepDelivering, poll } from "../src/main.js";
import type { FleetReading } from "../src/model.js";
import { drainStart, freshLog, freshMeter, recorded, replayedDrain } from "./recorded.js";

// Intent: review of the guardian: what the guardian remembers matches what it
// published. A flag, a coverage or meter notice is kept only once its line is
// in the log, so a retry and a restart decide alike; and a one-shot watch
// fails when a judgement cannot be written, while a daemon keeps going.

/** A full disk, as the file system reports it. */
const diskFull = () => Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });

/** A verdict log whose next line of one type cannot be written, or, while broken, no line. */
class FailingLog extends VerdictLog {
  failNext?: LogLine["type"];
  broken = false;
  override append(line: LogLine): void {
    if (this.broken) throw diskFull();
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

  it("delivers a kept freeze on its own timer while a fleet read stalls, once the disk recovers", async () => {
    const reading = fromRecording(recorded());
    const log = failingLog();
    let calls = 0;
    const judge: Judge = { model: JUDGE_MODEL, judge: async () => (calls++, { risk: 92, reason: "drain pattern", freeze: true }) };
    const g = new Guardian({ log, network: "preprod", fleet: "f", judge, meter: freshMeter(), now: () => reading.at });
    g.pass(reading);
    log.broken = true;
    await expect(judgeBeside(g, reading, false, () => {})).resolves.toBeUndefined();
    // The next fleet read never answers, as with a provider that hangs.
    void poll(g, () => new Promise<FleetReading>(() => {}), false, () => {});
    const shown: string[] = [];
    const stop = keepDelivering(g, 10, (j) => shown.push(j.action));
    try {
      // The disk stays full for several tries; each is reported and the timer keeps going.
      await new Promise((r) => setTimeout(r, 60));
      expect(shown).toEqual([]);
      log.broken = false;
      for (let i = 0; i < 100 && shown.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
    } finally {
      stop();
    }
    expect([shown, calls]).toEqual([["freeze"], 1]);
    expect(log.read().filter((l) => l.type === "judgement").map((l) => l.action)).toEqual(["freeze"]);
  });

  it("logs a failed write as a write failure, never as a fleet that could not be read", async () => {
    const reading = fromRecording(recorded());
    const log = failingLog();
    const g = new Guardian({ log, network: "preprod", fleet: "f", now: () => reading.at });
    log.failNext = "verdict";
    await expect(poll(g, async () => reading, true, () => {})).rejects.toThrow("writing the poll's log lines failed (ENOSPC)");
    log.failNext = "verdict";
    await poll(g, async () => reading, false, () => {});
    expect(log.read().filter((l) => l.type === "coverage" && l.error !== undefined)).toEqual([]);
    // The next poll decides the spends whose verdict was not written.
    await poll(g, async () => reading, false, () => {});
    expect(log.read().filter((l) => l.type === "verdict")).toHaveLength(1);
  });

  it("asks the judge nothing on a poll whose verdict was not written, and judges the corrected spend once its verdict is", async () => {
    const reading = fromRecording(recorded());
    // The newest spend is first read without its amount, then with it.
    const newest = reading.vaults.flatMap((v) => v.spends).sort((x, y) => y.time - x.time)[0];
    const unread = { ...reading, vaults: reading.vaults.map((v) => ({ ...v, spends: v.spends.map((x) => (x === newest ? { ...x, outflow: undefined } : x)) })) };
    const log = failingLog();
    const meter = freshMeter();
    let calls = 0;
    const judge: Judge = { model: JUDGE_MODEL, judge: async () => (calls++, { risk: 10, reason: "routine", freeze: false }) };
    const g = new Guardian({ log, network: "preprod", fleet: "f", judge, meter, now: () => reading.at });
    // A ledger row the meter cannot trust holds the judge back, so the spends stay queued.
    writeFileSync(meter.path, "not a ledger row\n");
    await (await poll(g, async () => unread, false, () => {})).judging;
    writeFileSync(meter.path, "");
    log.failNext = "verdict";
    await (await poll(g, async () => reading, false, () => {})).judging;
    expect(calls).toBe(0);
    await (await poll(g, async () => reading, false, () => {})).judging;
    expect(calls).toBe(1);
    const revs = (type: "verdict" | "judgement") =>
      log.read().flatMap((l) => (l.type === "verdict" && type === "verdict" ? l.queued : l.type === "judgement" && type === "judgement" ? l.spends : []).filter((x) => x.txHash === newest.txHash).map((x) => x.rev));
    // Judged once, at the revision queued with its amount known.
    expect(revs("judgement")).toEqual([revs("verdict").at(-1)]);
  });

  it("logs a failed read as a fleet that could not be read, and a daemon goes on when that line fails too", async () => {
    const log = failingLog();
    const g = new Guardian({ log, network: "preprod", fleet: "f", now: () => Date.parse("2026-12-13T09:00:00Z") });
    const refused = () => Promise.reject(Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }));
    log.broken = true;
    await expect(poll(g, refused, false, () => {})).resolves.toBeDefined();
    log.broken = false;
    await poll(g, refused, false, () => {});
    expect(log.read().flatMap((l) => (l.type === "coverage" ? [l.error] : []))).toEqual(["reading the fleet failed (ECONNREFUSED)"]);
  });

  it("never leaves a spend at the judge to the rules when the queue overflows during the call", async () => {
    // agent-3's last recorded spend, repeated each second to fill the queue while the judge thinks.
    const rec = recorded();
    const v = rec.vaults.find((x) => x.terms.name === "agent-3")!;
    const last = v.spends[v.spends.length - 1];
    v.spends.push(...Array.from({ length: JUDGE_QUEUE_MAX }, (_, i) => ({ ...last, txHash: `burst-${i}`, time: last.time + (i + 1) * 1_000 })));
    const full = fromRecording(rec);
    const before = readingAt(full, last.time);
    const after = readingAt(full, last.time + (JUDGE_QUEUE_MAX + 1) * 1_000);
    let answer!: () => void;
    const thinking = new Promise<void>((done) => (answer = done));
    const judge: Judge = { model: JUDGE_MODEL, judge: async () => (await thinking, { risk: 10, reason: "routine", freeze: false }) };
    const log = freshLog();
    const g = new Guardian({ log, network: "preprod", fleet: "f", judge, meter: freshMeter(), now: () => after.at });
    g.pass(before);
    const call = g.judgeWaiting(before);
    g.pass(after);
    answer();
    const judged = await call;
    const skip = log.read().flatMap((l) => (l.type === "judgement" && l.judge.status === "skipped" ? l.spends : []));
    expect(skip.length).toBeGreaterThan(0);
    const sent = new Set(judged!.spends.map((s) => `${s.vault}:${s.txHash}`));
    expect(skip.filter((s) => sent.has(`${s.vault}:${s.txHash}`))).toEqual([]);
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
    // The daemon kept the answer, so the next turn writes that same line; no new call is paid for.
    await judgeBeside(g, reading, true, () => {});
    expect(log.read().filter((l) => l.type === "judgement")).toHaveLength(1);
  });
});
