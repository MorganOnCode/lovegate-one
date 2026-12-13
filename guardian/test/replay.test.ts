import { appendFileSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { fromRecording } from "../src/chain.js";
import { Guardian } from "../src/guardian.js";
import type { FleetReading } from "../src/model.js";
import { replay } from "../src/replay.js";
import { drainStart, freshLog, lastRecordedSpend, recorded, replayedDrain } from "./recorded.js";

// Intent: the approved guardian plan (piece 2): "One normal day must raise no
// alarm; a replayed drain must fire burn speed and fleet wave", with an
// append-only verdict log.
describe("replaying recorded preprod histories", () => {
  it("raises no alarm on the normal day of 12 December", async () => {
    const { verdicts } = await replay(recorded(), freshLog());
    const day = verdicts.filter((v) => v.spends.some((s) => s.time.startsWith("2026-12-12")));
    // agent-3, the hosted demo's live agent, spent six times that day, each read on its own poll.
    expect(day.flatMap((v) => v.spends.map((s) => s.time))).toEqual([
      "2026-12-12T07:47:00.000Z",
      "2026-12-12T13:14:31.000Z",
      "2026-12-12T13:32:23.000Z",
      "2026-12-12T14:19:57.000Z",
      "2026-12-12T15:21:56.000Z",
      "2026-12-12T16:02:07.000Z",
    ]);
    for (const v of day) {
      expect(v.action).toBe("watch");
      expect(v.rules).toEqual([]);
    }
  });

  it("freezes on a replayed drain, naming burn speed and the fleet wave", async () => {
    const start = drainStart();
    const { verdicts } = await replay(replayedDrain(start), freshLog());
    const freezes = verdicts.filter((v) => v.action === "freeze" && v.spends.some((s) => s.txHash.startsWith("drain-")));
    const fired = freezes.flatMap((v) => v.rules);
    expect(fired.filter((h) => h.rule === "burn-speed").map((h) => h.vault)).toEqual(expect.arrayContaining(["agent-1", "agent-3"]));
    const wave = freezes.find((v) => v.rules.some((h) => h.rule === "fleet-wave"))!;
    expect(wave.rules.find((h) => h.rule === "fleet-wave")?.numbers.agents).toBe(2);
    // The wave names the spend that completed it, one of its own verdict's spends.
    expect(wave.spends.map((s) => s.txHash)).toContain(wave.rules.find((h) => h.rule === "fleet-wave")?.txHash);
    expect(freezes[0].decidedBy).toEqual(["rules"]);
    // agent-3's second 8 ADA spend makes 16 ADA in 6 minutes, over half its
    // 30 ADA hour: it lands 45 s into the drain, read on the next 20 s poll.
    expect(Date.parse(freezes[0].at) - start).toBeLessThanOrEqual(60_000);
  });

  it("judges nothing twice when it starts again on the same log", async () => {
    const log = freshLog();
    const first = await replay(recorded(), log);
    const before = readFileSync(log.path, "utf-8");
    const second = await replay(recorded(), log);
    expect(first.verdicts.length).toBeGreaterThan(0);
    expect(second.verdicts).toEqual([]);
    const after = readFileSync(log.path, "utf-8");
    expect(after.startsWith(before)).toBe(true);
    expect(after.slice(before.length).trim().split("\n").map((l) => JSON.parse(l).type)).toEqual(["start"]);
  });

  it("starts again after a write cut short, keeping every whole verdict", async () => {
    const log = freshLog();
    const first = await replay(recorded(), log);
    appendFileSync(log.path, '{"type":"verdict","at":"2026-12-12T16:');
    const second = await replay(recorded(), log);
    expect(second.verdicts).toEqual([]);
    expect(log.read().filter((l) => l.type === "verdict")).toHaveLength(first.verdicts.length);
    expect(log.read().at(-1)?.type).toBe("start");
  });

  // Intent: a bug found running the guardian live on preprod: its first
  // reading judged every spend since the vaults began and froze the fleet
  // over agent-1's opening demo burst two days earlier.
  it("takes spends over an hour old at its first reading as history, not news", () => {
    const log = freshLog();
    const reading = fromRecording(recorded());
    const verdict = new Guardian({ log, network: "preprod", fleet: "f", now: () => reading.at }).pass(reading);
    // Read at 16:18; only agent-3's spends at 15:21 and 16:02 are in the last hour.
    expect(verdict?.spends.map((s) => s.time)).toEqual(["2026-12-12T15:21:56.000Z", "2026-12-12T16:02:07.000Z"]);
    expect(verdict?.action).toBe("watch");
    const baseline = log.read().find((l) => l.type === "baseline");
    expect(baseline?.type === "baseline" && baseline.spends).toHaveLength(12);
  });
});

// Intent: the guardian watches every vault of one fleet, and a verdict must
// be about the fleet it names (review of the guardian's first version).
describe("what the log keeps apart and keeps whole", () => {
  const at = (r: FleetReading, t: number): FleetReading => ({ at: t, vaults: r.vaults.map((v) => ({ ...v, spends: v.spends.filter((s) => s.time <= t) })) });

  it("refuses a log that belongs to another fleet", () => {
    const log = freshLog();
    new Guardian({ log, network: "preprod", fleet: "fleet-a" }).start(["agent-1"]);
    expect(() => new Guardian({ log, network: "preprod", fleet: "fleet-b" })).toThrow(/fleet-a/);
    expect(() => new Guardian({ log, network: "devnet", fleet: "fleet-a" })).toThrow(/preprod/);
  });

  it("judges each vault's part of one transaction, read on different polls", () => {
    const r = fromRecording(recorded());
    const t = lastRecordedSpend() + 60_000;
    const shared = { txHash: "a-joint-spend", time: t, outflow: 2_000_000n, payout: 1_000_000n, recipients: [], signedBy: ["agent"] as const };
    const one = { ...r, vaults: r.vaults.map((v) => (v.terms.name === "agent-1" ? { ...v, spends: [...v.spends, { ...shared, vault: "agent-1", signedBy: ["agent" as const] }] } : v)) };
    const both = { ...one, vaults: one.vaults.map((v) => (v.terms.name === "agent-3" ? { ...v, spends: [...v.spends, { ...shared, vault: "agent-3", signedBy: ["agent" as const] }] } : v)) };
    const g = new Guardian({ log: freshLog(), network: "preprod", fleet: "f", now: () => t });
    const joint = (v?: { spends: { vault: string; txHash: string }[] }) => v?.spends.filter((s) => s.txHash === shared.txHash).map((s) => s.vault);
    expect(joint(g.pass(at(one, t)))).toEqual(["agent-1"]);
    expect(joint(g.pass(at(both, t + 20_000)))).toEqual(["agent-3"]);
  });

  // Intent: review of the guardian: a first payment decided while earlier
  // history had gaps is decided again once the history reads whole.
  it("freezes on a new payee once a history with gaps reads whole", () => {
    const r = fromRecording(recorded());
    const t = lastRecordedSpend() + 60_000;
    const stranger = r.vaults.find((v) => v.terms.name === "agent-1")!.terms.float;
    const base = r.vaults.find((v) => v.terms.name === "agent-3")!.spends.at(-1)!;
    const pay = { ...base, txHash: "to-a-stranger", time: t, recipients: [stranger], signedBy: ["agent" as const], outflow: 8_000_000n, payout: 7_900_000n };
    const withPay = (complete: boolean): FleetReading => ({
      at: t + 20_000,
      vaults: r.vaults.map((v) => (v.terms.name === "agent-3" ? { ...v, complete, gaps: complete ? [] : ["earlier history is missing"], spends: [...v.spends, pay] } : v)),
    });
    const g = new Guardian({ log: freshLog(), network: "preprod", fleet: "f", now: () => t + 20_000 });
    const first = g.pass(withPay(false));
    expect(first?.rules.map((h) => h.rule)).not.toContain("new-payee");
    expect(first?.spends.find((s) => s.txHash === "to-a-stranger")?.historyWhole).toBe(false);
    expect(g.pass({ ...withPay(false), at: t + 40_000 })).toBeUndefined();
    const whole = g.pass({ ...withPay(true), at: t + 60_000 });
    expect(whole?.rules.find((h) => h.rule === "new-payee")?.txHash).toBe("to-a-stranger");
  });

  // Intent: review of the guardian: a vault that cannot be read leaves its
  // siblings judged, and unchanged vaults are named as reused, not inferred.
  it("judges a healthy sibling beside a failed vault and names reused histories", () => {
    const r = fromRecording(recorded());
    const t = lastRecordedSpend() + 60_000;
    const base = r.vaults.find((v) => v.terms.name === "agent-3")!.spends.at(-1)!;
    const fresh = { ...base, txHash: "sibling-spend", time: t };
    const reading: FleetReading = {
      at: t + 20_000,
      vaults: r.vaults.map((v) =>
        v.terms.name === "agent-1"
          ? { ...v, complete: false, gaps: ["reading the vault's current output failed (ECONNREFUSED)"], error: "reading the vault's current output failed (ECONNREFUSED)" }
          : v.terms.name === "agent-3"
            ? { ...v, spends: [...v.spends, fresh] }
            : { ...v, reused: true },
      ),
    };
    const log = freshLog();
    const g = new Guardian({ log, network: "preprod", fleet: "f", now: () => t + 20_000 });
    const verdict = g.pass(reading);
    expect(verdict?.spends.map((s) => s.txHash)).toContain("sibling-spend");
    expect(verdict?.spends.filter((s) => s.vault === "agent-1")).toEqual([]);
    const coverage = log.read().filter((l) => l.type === "coverage").at(-1);
    expect(coverage?.type === "coverage" && [coverage.read, coverage.reused]).toEqual([["agent-2", "agent-3"], ["agent-2"]]);
  });

  it("judges a spend again once its unread amount can be read, and logs the gap", () => {
    const r = fromRecording(recorded());
    const last = r.vaults.find((v) => v.terms.name === "agent-3")!.spends.at(-1)!;
    const unread = { ...r, vaults: r.vaults.map((v) => (v.terms.name === "agent-3" ? { ...v, complete: false, gaps: ["a transaction could not be read in full"], spends: v.spends.map((s) => (s === last ? { ...s, outflow: undefined, payout: undefined } : s)) } : v)) };
    const log = freshLog();
    const g = new Guardian({ log, network: "preprod", fleet: "f", now: () => r.at });
    const first = g.pass({ ...unread, at: r.at });
    expect(first?.spends.find((s) => s.txHash === last.txHash)?.amount).toBeNull();
    expect(g.pass({ ...unread, at: r.at + 20_000 })).toBeUndefined();
    const again = g.pass({ ...r, at: r.at + 40_000 });
    // Both of agent-3's fresh spends were decided on a history with gaps, so
    // both are decided again once it reads whole; the unread amount now reads.
    expect(again?.spends.map((s) => s.vault)).toEqual(["agent-3", "agent-3"]);
    expect(again?.spends.find((s) => s.txHash === last.txHash)?.amount).toBe("8000000");
    expect(again?.spends.every((s) => s.historyWhole)).toBe(true);
    expect(g.pass({ ...r, at: r.at + 60_000 })).toBeUndefined();
    const coverage = log.read().filter((l) => l.type === "coverage").map((l) => (l.type === "coverage" ? l.incomplete.map((v) => v.vault) : []));
    expect(coverage).toEqual([["agent-2", "agent-3"], ["agent-2"]]);
    g.readFailed("Blockfrost answered 503");
    g.readFailed("Blockfrost answered 503");
    expect(log.read().filter((l) => l.type === "coverage" && l.error)).toHaveLength(1);
  });
});
