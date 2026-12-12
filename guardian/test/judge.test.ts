import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { fromRecording, readingAt } from "../src/chain.js";
import { Guardian } from "../src/guardian.js";
import { ClaudeJudge, JUDGE_MAX_TOKENS, JUDGE_MODEL, worstCaseUsd, type Judge, type JudgeAnswer, type JudgeInput } from "../src/judge.js";
import { JudgeMeter } from "../src/meter.js";
import { replay } from "../src/replay.js";
import { drainStart, freshLog, freshMeter, recorded, replayedDrain } from "./recorded.js";

// Intent: the approved guardian plan's judge: claude-opus-5-5 at low effort
// with structured output, fed numbers only, never transaction text; a rule
// freezes on its own and the judge can add a freeze at risk 80 or more, never
// cancel one; with no key, or after any error, the rules alone decide; at most
// one call per 30 seconds, 200 a day and about $4 a day.
// These run against a stand-in for the Claude API: they prove what the
// guardian sends and does with an answer, not what a real model answers.

/** A stand-in for the Messages endpoint that records each request body. */
function claudeStandIn(answer: JudgeAnswer | (() => Response)) {
  const bodies: Record<string, unknown>[] = [];
  const fetch = async (_url: string | URL | Request, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    if (typeof answer === "function") return answer();
    const message = {
      id: "msg_standin",
      type: "message",
      role: "assistant",
      model: JUDGE_MODEL,
      content: [{ type: "text", text: JSON.stringify(answer) }],
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    };
    return new Response(JSON.stringify(message), { status: 200, headers: { "content-type": "application/json" } });
  };
  return { judge: new ClaudeJudge({ apiKey: "test-key", fetch: fetch as typeof globalThis.fetch }), bodies };
}

const fixed = (a: JudgeAnswer): Judge => ({ model: JUDGE_MODEL, judge: async (_i: JudgeInput) => a });
const meterFile = () => join(mkdtempSync(join(tmpdir(), "meter-")), "meter.jsonl");

describe("the Claude judge", () => {
  it("asks claude-opus-5-5 at low effort for the fixed schema, with numbers and no chain text", async () => {
    const { judge, bodies } = claudeStandIn({ risk: 95, reason: "agent-C spent 16 ADA in a minute.", freeze: true });
    const rec = replayedDrain(drainStart());
    await replay(rec, freshLog(), { judge, meter: freshMeter() });
    expect(bodies.length).toBeGreaterThan(0);
    const body = bodies[bodies.length - 1];
    expect(body.model).toBe("claude-opus-5-5");
    expect(body.max_tokens).toBe(JUDGE_MAX_TOKENS);
    expect(body.output_config).toMatchObject({ effort: "low", format: { type: "json_schema" } });
    expect(body.fallbacks).toBe("default");
    const sent = JSON.stringify(bodies);
    for (const v of fromRecording(rec).vaults) {
      expect(sent).not.toContain(v.terms.name);
      expect(sent).not.toContain(v.terms.float);
      for (const s of v.spends) {
        expect(sent).not.toContain(s.txHash);
        for (const r of s.recipients) expect(sent).not.toContain(r);
      }
    }
    // Vaults go by their place in the reading: agent-1 is agent-A, agent-3 agent-C.
    expect(sent).toMatch(/agent-A|agent-C/);
  });

  it("writes a rule freeze before the judge answers", async () => {
    let release!: (a: JudgeAnswer) => void;
    const slow: Judge = { model: JUDGE_MODEL, judge: () => new Promise((r) => (release = r)) };
    const log = freshLog();
    const full = fromRecording(replayedDrain(drainStart()));
    const g = new Guardian({ log, network: "preprod", fleet: "f", judge: slow, meter: freshMeter(), now: () => drainStart() });
    // agent-1's first drain spend, at the drain's start, goes to the judge, which does not answer yet.
    g.pass(readingAt(full, drainStart() + 20_000));
    const pending = g.judgeWaiting(readingAt(full, drainStart() + 20_000));
    const freeze = g.pass(readingAt(full, drainStart() + 60_000));
    expect(freeze?.action).toBe("freeze");
    expect(log.read().some((l) => l.type === "verdict" && l.action === "freeze")).toBe(true);
    release({ risk: 0, reason: "fine", freeze: false });
    await pending;
  });

  it("adds a freeze at risk 80 and not at 79 when no rule fired", async () => {
    const at80 = await replay(recorded(), freshLog(), { judge: fixed({ risk: 80, reason: "r", freeze: true }), meter: freshMeter() });
    expect(at80.judgements.length).toBeGreaterThan(0);
    expect(at80.judgements.every((j) => j.action === "freeze" && j.decidedBy.join() === "judge")).toBe(true);
    const at79 = await replay(recorded(), freshLog(), { judge: fixed({ risk: 79, reason: "r", freeze: true }), meter: freshMeter() });
    expect(at79.judgements.every((j) => j.action === "watch")).toBe(true);
  });

  it("cannot cancel a freeze the rules asked for", async () => {
    const log = freshLog();
    const { verdicts } = await replay(replayedDrain(drainStart()), log, { judge: fixed({ risk: 0, reason: "looks normal", freeze: false }), meter: freshMeter() });
    const ruled = verdicts.filter((v) => v.rules.length > 0);
    expect(ruled.length).toBeGreaterThan(0);
    expect(ruled.every((v) => v.action === "freeze" && v.decidedBy.join() === "rules")).toBe(true);
    // The log only grows: the judge's watch is a later line, the freeze stays.
    const lines = log.read();
    expect(lines.filter((l) => l.type === "verdict" && l.action === "freeze")).toHaveLength(ruled.length);
  });

  it("leaves the rules to decide when the call fails or answers outside the schema", async () => {
    const down = claudeStandIn(() => new Response(JSON.stringify({ type: "error", error: { type: "api_error", message: "down" } }), { status: 500 }));
    const failed = await replay(replayedDrain(drainStart()), freshLog(), { judge: down.judge, meter: freshMeter() });
    expect(failed.judgements.length).toBeGreaterThan(0);
    expect(failed.judgements.every((j) => j.judge.status === "error" && j.action === "watch")).toBe(true);
    expect(failed.verdicts.some((v) => v.action === "freeze")).toBe(true);
    // No SDK retry: one attempt per meter reservation.
    expect(down.bodies).toHaveLength(failed.judgements.length);
    const odd = claudeStandIn({ risk: 140, reason: "x", freeze: true });
    const bad = await replay(recorded(), freshLog(), { judge: odd.judge, meter: freshMeter() });
    expect(bad.judgements.every((j) => j.judge.status === "error" && j.action === "watch")).toBe(true);
  });

  it("is off without a key, and the rules alone decide", async () => {
    const { verdicts, judgements } = await replay(replayedDrain(drainStart()), freshLog());
    expect(judgements).toEqual([]);
    expect(verdicts.every((v) => v.judge.status === "off")).toBe(true);
    expect(verdicts.some((v) => v.action === "freeze")).toBe(true);
  });

  it("keeps waiting spends in the log, judged by the next guardian on it", async () => {
    const log = freshLog();
    const full = fromRecording(replayedDrain(drainStart()));
    const t = drainStart() + 60_000;
    const busy = new JudgeMeter(meterFile(), () => t);
    busy.reserve(0.01);
    const first = new Guardian({ log, network: "preprod", fleet: "f", judge: fixed({ risk: 5, reason: "r", freeze: false }), meter: busy, now: () => t });
    const v = first.pass(readingAt(full, t));
    expect(await first.judgeWaiting(readingAt(full, t))).toBeUndefined();
    const calls: JudgeInput[] = [];
    const second = new Guardian({ log, network: "preprod", fleet: "f", judge: { model: JUDGE_MODEL, judge: async (i) => (calls.push(i), { risk: 5, reason: "r", freeze: false }) }, meter: freshMeter(), now: () => t });
    const j = await second.judgeWaiting(readingAt(full, t));
    expect(j?.spends.map((s) => s.txHash).sort()).toEqual(v!.spends.map((s) => s.txHash).sort());
    expect(calls).toHaveLength(1);
  });
});

describe("the judge meter", () => {
  it("allows one call per 30 s on the wall clock, shared by every guardian on the file", () => {
    const file = meterFile();
    let now = Date.parse("2026-12-13T10:00:00Z");
    const a = new JudgeMeter(file, () => now);
    const b = new JudgeMeter(file, () => now);
    expect(a.reserve(0.01).ok).toBe(true);
    now += 29_999;
    expect(b.reserve(0.01).ok).toBe(false);
    now += 1;
    expect(b.reserve(0.01).ok).toBe(true);
  });

  it("keeps its count across a restart and a replay on the same file", async () => {
    const file = meterFile();
    let now = Date.parse("2026-12-13T10:00:00Z");
    const before = new JudgeMeter(file, () => now);
    expect(before.reserve(3.99).ok).toBe(true);
    now += 60_000;
    // A new process, and a replay on the fixture's own clock, read the same ledger on the wall clock.
    const after = new JudgeMeter(file, () => now);
    expect(after.reserve(0.02).ok).toBe(false);
    const calls: JudgeInput[] = [];
    const judge: Judge = { model: JUDGE_MODEL, judge: async (i) => (calls.push(i), { risk: 1, reason: "r", freeze: false }) };
    await replay(replayedDrain(drainStart()), freshLog(), { judge, meter: after });
    expect(calls).toEqual([]);
  });

  it("stops at $4 and at 200 calls a UTC day, and starts again the next day", () => {
    let now = Date.parse("2026-12-13T00:00:00Z");
    const m = new JudgeMeter(meterFile(), () => (now += 31_000));
    expect(m.reserve(1.5).ok).toBe(true);
    expect(m.reserve(1.5).ok).toBe(true);
    expect(m.reserve(1.01).ok).toBe(false);
    expect(m.reserve(1).ok).toBe(true);
    let calls = 0;
    const n = new JudgeMeter(meterFile(), () => (now += 31_000));
    now = Date.parse("2026-12-14T00:00:00Z");
    while (n.reserve(0.001).ok) calls++;
    expect(calls).toBe(200);
    now = Date.parse("2026-12-15T00:00:00Z");
    expect(n.reserve(0.001).ok).toBe(true);
  });

  it("prices a call at its worst case: the full output cap and one token per two characters", async () => {
    const full = fromRecording(replayedDrain(drainStart()));
    const t = drainStart() + 10 * 60_000;
    const reading = readingAt(full, t);
    const spends = reading.vaults.flatMap((v) => v.spends);
    const { judgeInput } = await import("../src/judge.js");
    const usd = worstCaseUsd(judgeInput(reading.vaults, spends, [], t));
    // 1,500 output tokens at $20 a million is $0.03; 40 spends of input add about a cent.
    expect(usd).toBeGreaterThan(0.03);
    expect(usd).toBeLessThan(0.05);
  });

  it("sends at most the 40 newest waiting spends in one call", async () => {
    const { judgeInput } = await import("../src/judge.js");
    const reading = fromRecording(recorded());
    const agent3 = reading.vaults.find((v) => v.terms.name === "agent-3")!;
    // 50 waiting spends: agent-3's recorded ones, repeated a minute apart.
    const waiting = Array.from({ length: 50 }, (_, i) => ({ ...agent3.spends[i % agent3.spends.length], txHash: `w${i}`, time: reading.at - (50 - i) * 60_000 }));
    const input = judgeInput(reading.vaults, waiting, [], reading.at);
    const sent = input.agents.flatMap((a) => a.newSpends);
    expect(sent).toHaveLength(40);
    expect(Math.max(...sent.map((s) => s.minutesBeforeReading))).toBe(40);
  });
});
