import { appendFileSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { fromRecording } from "../src/chain.js";
import { Guardian } from "../src/guardian.js";
import { replay } from "../src/replay.js";
import { freshLog, lastRecordedSpend, recorded, replayedDrain } from "./recorded.js";

// Intent: the approved guardian plan (piece 2): "One normal day must raise no
// alarm; a replayed drain must fire burn speed and fleet wave."
describe("replaying recorded preprod histories", () => {
  it("raises no alarm on a normal recorded day", async () => {
    const verdicts = await replay(recorded(), freshLog());
    const normalDay = verdicts.filter((v) => v.spends.every((s) => s.time.startsWith("2026-12-12")));
    // agent-3, the hosted demo's live agent, spent six times that day.
    expect(normalDay.flatMap((v) => v.spends)).toHaveLength(6);
    for (const v of normalDay) {
      expect(v.action).toBe("watch");
      expect(v.rules).toEqual([]);
    }
  });

  it("freezes on a replayed drain, naming burn speed and the fleet wave", async () => {
    const start = lastRecordedSpend() + 6 * 3600_000;
    const verdicts = await replay(replayedDrain(start), freshLog());
    const drain = verdicts.filter((v) => v.spends.some((s) => s.txHash.startsWith("drain-")));
    const freezes = drain.filter((v) => v.action === "freeze");
    const fired = freezes.flatMap((v) => v.rules);
    expect(fired.filter((h) => h.rule === "burn-speed").map((h) => h.vault)).toEqual(expect.arrayContaining(["agent-1", "agent-3"]));
    const wave = fired.find((h) => h.rule === "fleet-wave");
    expect(wave?.numbers.agents).toBe(2);
    expect(freezes[0].decidedBy).toEqual(["rules"]);
    // agent-3's second 8 ADA spend makes 16 ADA in 6 minutes, over half its
    // 30 ADA hour: the first freeze comes 45 s into the drain (its 15 s
    // offset plus one 30 s step), on the guardian's next 20 s poll.
    expect(Date.parse(freezes[0].at) - start).toBeLessThanOrEqual(60_000);
  });

  it("judges nothing twice when it starts again on the same log", async () => {
    const log = freshLog();
    const first = await replay(recorded(), log);
    const before = readFileSync(log.path, "utf-8");
    const second = await replay(recorded(), log);
    expect(first.length).toBeGreaterThan(0);
    expect(second).toEqual([]);
    const after = readFileSync(log.path, "utf-8");
    expect(after.startsWith(before)).toBe(true);
    // The second run adds only its start line.
    expect(after.slice(before.length).trim().split("\n").map((l) => JSON.parse(l).type)).toEqual(["start"]);
  });

  it("starts again after a write cut short, keeping every whole verdict", async () => {
    const log = freshLog();
    const first = await replay(recorded(), log);
    appendFileSync(log.path, '{"type":"verdict","at":"2026-12-12T16:');
    const second = await replay(recorded(), log);
    expect(second).toEqual([]);
    const lines = log.read();
    expect(lines.filter((l) => l.type === "verdict")).toHaveLength(first.length);
    expect(lines.at(-1)?.type).toBe("start");
  });

  // Intent: a bug found running the guardian live on preprod: its first
  // reading judged every spend since the vaults began and froze the fleet
  // over agent-1's opening demo burst two days earlier.
  it("takes spends over an hour old at its first reading as history, not news", async () => {
    const log = freshLog();
    const reading = fromRecording(recorded());
    const g = new Guardian({ log, now: () => reading.at });
    const verdict = await g.pass(reading);
    // Read at 16:18; only agent-3's spends at 15:21 and 16:02 are in the last hour.
    expect(verdict?.spends.map((s) => s.time)).toEqual(["2026-12-12T15:21:56.000Z", "2026-12-12T16:02:07.000Z"]);
    expect(verdict?.action).toBe("watch");
    const lines = log.read();
    expect(lines.map((l) => l.type)).toEqual(["baseline", "verdict"]);
    expect(lines[0].type === "baseline" && lines[0].spends).toHaveLength(12);
  });
});
