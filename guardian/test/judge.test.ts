import { describe, expect, it } from "vitest";

import { Guardian, JUDGE_MIN_GAP_MS } from "../src/guardian.js";
import { ClaudeJudge, JUDGE_MODEL, type Judge, type JudgeAnswer, type JudgeInput } from "../src/judge.js";
import { replay } from "../src/replay.js";
import { fromRecording } from "../src/chain.js";
import { freshLog, lastRecordedSpend, recorded, replayedDrain } from "./recorded.js";

// Intent: the approved guardian plan's judge: claude-opus-5-5 at low effort
// with structured output, fed numbers only, never transaction text; it can add
// a freeze at risk 80 or more and never cancel one; with no key, or after any
// error, the rules alone decide; at most one call per 30 seconds.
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

/** A judge that answers the same every time, without HTTP. */
const fixed = (a: JudgeAnswer): Judge => ({ model: JUDGE_MODEL, judge: async (_i: JudgeInput) => a });

const drainStart = () => lastRecordedSpend() + 6 * 3600_000;

describe("the Claude judge", () => {
  it("asks claude-opus-5-5 at low effort for the fixed schema, with numbers and no chain text", async () => {
    const { judge, bodies } = claudeStandIn({ risk: 95, reason: "agent-B spent 16 ADA in a minute.", freeze: true });
    const rec = replayedDrain(drainStart());
    await replay(rec, freshLog(), judge);
    const body = bodies[bodies.length - 1];
    expect(body.model).toBe("claude-opus-5-5");
    expect(body.output_config).toMatchObject({ effort: "low", format: { type: "json_schema" } });
    expect(body.fallbacks).toBe("default");
    const sent = JSON.stringify(body.messages);
    const reading = fromRecording(rec);
    for (const v of reading.vaults) {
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

  it("adds a freeze at risk 80 and not at 79 when no rule fired", async () => {
    const at80 = await replay(recorded(), freshLog(), fixed({ risk: 80, reason: "r", freeze: true }));
    const quiet80 = at80.find((v) => v.rules.length === 0)!;
    expect(quiet80.action).toBe("freeze");
    expect(quiet80.decidedBy).toEqual(["judge"]);
    const at79 = await replay(recorded(), freshLog(), fixed({ risk: 79, reason: "r", freeze: true }));
    expect(at79.find((v) => v.rules.length === 0)!.action).toBe("watch");
  });

  it("cannot cancel a freeze the rules asked for", async () => {
    const verdicts = await replay(replayedDrain(drainStart()), freshLog(), fixed({ risk: 0, reason: "looks normal", freeze: false }));
    const ruled = verdicts.filter((v) => v.rules.length > 0);
    expect(ruled.length).toBeGreaterThan(0);
    for (const v of ruled) {
      expect(v.action).toBe("freeze");
      expect(v.decidedBy).toEqual(["rules"]);
    }
  });

  it("leaves the rules to decide when the call fails", async () => {
    const { judge } = claudeStandIn(() => new Response(JSON.stringify({ type: "error", error: { type: "api_error", message: "down" } }), { status: 400 }));
    const verdicts = await replay(replayedDrain(drainStart()), freshLog(), judge);
    const ruled = verdicts.filter((v) => v.rules.length > 0 && v.judge.status === "error");
    expect(ruled.length).toBeGreaterThan(0);
    expect(ruled.every((v) => v.action === "freeze")).toBe(true);
  });

  it("refuses an answer outside the schema, and the rules decide", async () => {
    const { judge } = claudeStandIn({ risk: 140, reason: "x", freeze: true });
    const verdicts = await replay(recorded(), freshLog(), judge);
    const quiet = verdicts.filter((v) => v.rules.length === 0);
    expect(quiet.every((v) => v.judge.status === "error" && v.action === "watch")).toBe(true);
  });

  it("is off without a key, and the rules alone decide", async () => {
    const verdicts = await replay(replayedDrain(drainStart()), freshLog());
    expect(verdicts.every((v) => v.judge.status === "off")).toBe(true);
    expect(verdicts.some((v) => v.action === "freeze" && v.decidedBy.join() === "rules")).toBe(true);
  });

  it("waits 30 seconds between calls and sends the waiting spends on the next one", async () => {
    const calls: JudgeInput[] = [];
    const judge: Judge = { model: JUDGE_MODEL, judge: async (i) => (calls.push(i), { risk: 10, reason: "r", freeze: false }) };
    const reading = fromRecording(replayedDrain(drainStart()));
    let clock = drainStart();
    const g = new Guardian({ log: freshLog(), judge, now: () => clock });
    const at = (t: number) => ({ at: t, vaults: reading.vaults.map((v) => ({ ...v, spends: v.spends.filter((s) => s.time <= t) })) });
    await g.pass(at(clock));
    clock += 20_000;
    const skipped = await g.pass(at(clock));
    expect(skipped?.judge.status).toBe("skipped");
    clock += JUDGE_MIN_GAP_MS;
    const third = await g.pass(at(clock));
    expect(calls).toHaveLength(2);
    // The second call carries the spends the skipped pass held back.
    const sentSpends = calls[1].agents.reduce((n, a) => n + a.newSpends.length, 0);
    expect(sentSpends).toBe(skipped!.spends.length + third!.spends.length);
  });
});
