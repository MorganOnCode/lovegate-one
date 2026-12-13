import { describe, expect, it } from "vitest";

import { fromRecording } from "../src/chain.js";
import type { Spend, VaultReading } from "../src/model.js";
import { busiestHour, fleetWave, spendRules } from "../src/rules.js";
import { recorded } from "./recorded.js";

// Intent: the six rules of the approved guardian plan, each at the figure the
// plan names: burn speed (over 50% of a period's budget in 10% of it), size
// jump (over 5 times the median), new payee (over 25% of the budget), cadence
// (over 3 times the busiest earlier hour), a spend within an hour of a limits
// change or key expiry, and a fleet wave (2 agents flagged within 10 minutes).
// Each starts from agent-3's recorded preprod history (30 ADA an hour).

const agent3 = (): VaultReading => fromRecording(recorded()).vaults.find((v) => v.terms.name === "agent-3")!;
const ADA = 1_000_000n;
/** The vault's last recorded agent-signed spend, re-sent `ms` after the last spend. */
function next(v: VaultReading, ms: number, change: Partial<Spend> = {}): Spend {
  const base = v.spends.filter((s) => JSON.stringify(s.signedBy) === '["agent"]').at(-1)!;
  return { ...base, txHash: `next-${ms}`, time: v.spends.at(-1)!.time + ms, ...change };
}
const fired = (v: VaultReading, s: Spend, prior = v.spends) => spendRules(v.terms, prior, s).map((h) => h.rule);

describe("the six rules", () => {
  it("passes agent-3's next ordinary spend", () => {
    const v = agent3();
    expect(fired(v, next(v, 3600_000))).toEqual([]);
  });

  it("burn speed: over 15 ADA of a 30 ADA hour inside 6 minutes", () => {
    const v = agent3();
    const first = next(v, 3600_000, { outflow: 8n * ADA });
    const atLimit = next(v, 3600_000 + 300_000, { outflow: 7n * ADA });
    expect(fired(v, atLimit, [...v.spends, first])).not.toContain("burn-speed");
    const over = next(v, 3600_000 + 300_000, { outflow: 7n * ADA + 1n });
    expect(fired(v, over, [...v.spends, first])).toContain("burn-speed");
    const later = next(v, 3600_000 + 361_000, { outflow: 8n * ADA });
    expect(fired(v, later, [...v.spends, first])).not.toContain("burn-speed");
  });

  it("size jump: over 5 times the median of agent-3's spends", () => {
    const v = agent3();
    // The recorded outflows' median is 10.13784 ADA.
    expect(fired(v, next(v, 3600_000, { outflow: 50_689_200n }))).not.toContain("size-jump");
    expect(fired(v, next(v, 3600_000, { outflow: 50_689_201n }))).toContain("size-jump");
    // With one earlier spend its amount is the median; with two, their mean, exactly.
    const [a, b] = v.spends;
    expect(fired(v, next(v, 3600_000, { outflow: 5n * a.outflow! + 1n }), [a])).toContain("size-jump");
    const m2 = a.outflow! + b.outflow!;
    expect(fired(v, next(v, 3600_000, { outflow: (5n * m2) / 2n }), [a, b])).not.toContain("size-jump");
    expect(fired(v, next(v, 3600_000, { outflow: (5n * m2) / 2n + 1n }), [a, b])).toContain("size-jump");
  });

  it("new payee: a first payment over 7.5 ADA of 30, an allow-listed seller included", () => {
    const v = agent3();
    // agent-1's float: a real preprod address agent-3 never paid.
    const stranger = fromRecording(recorded()).vaults.find((x) => x.terms.name === "agent-1")!.terms.float;
    const seller = v.terms.knownPayees.find((p) => p !== v.terms.float)!;
    expect(fired(v, next(v, 3600_000, { recipients: [stranger], payout: 7_500_000n }))).not.toContain("new-payee");
    expect(fired(v, next(v, 3600_000, { recipients: [stranger], payout: 7_500_001n }))).toContain("new-payee");
    expect(fired(v, next(v, 3600_000, { recipients: [seller], payout: 7_500_001n }))).toContain("new-payee");
    expect(fired(v, next(v, 3600_000, { recipients: [v.terms.float], payout: 8n * ADA }))).not.toContain("new-payee");
    // Two new payees: neither one's share is known, so neither is guessed from their sum.
    expect(fired(v, next(v, 3600_000, { recipients: [stranger, seller], payout: 8n * ADA }))).not.toContain("new-payee");
    // Paid together with a known payee, the new payee's share is unknown.
    const known = v.spends.flatMap((s) => s.recipients).find((r) => r !== v.terms.float) ?? v.terms.float;
    expect(fired(v, next(v, 3600_000, { recipients: [known, stranger], payout: 8n * ADA }))).not.toContain("new-payee");
  });

  it("compares exactly at token amounts too large for a float", () => {
    const v = { ...agent3(), terms: { ...agent3().terms, unit: "token", maxSpend: 2n ** 60n } };
    const half = 2n ** 59n;
    const s = next(v, 3600_000, { outflow: half });
    expect(spendRules(v.terms, [], s).map((h) => h.rule)).not.toContain("burn-speed");
    expect(spendRules(v.terms, [], { ...s, outflow: half + 1n }).map((h) => h.rule)).toContain("burn-speed");
  });

  it("cadence: more than 3 times the busiest earlier hour's spends", () => {
    const v = agent3();
    // agent-3's busiest recorded hour held 2 spends, so 7 in an hour fires and 6 do not.
    const burst = Array.from({ length: 6 }, (_, i) => next(v, 3600_000 + i * 60_000, { outflow: ADA }));
    expect(fired(v, burst[5], [...v.spends, ...burst.slice(0, 5)])).not.toContain("cadence");
    const seventh = next(v, 3600_000 + 6 * 60_000, { outflow: ADA });
    expect(fired(v, seventh, [...v.spends, ...burst])).toContain("cadence");
  });

  it("near change: an agent spend within an hour after a limits change or before key expiry", () => {
    const v = agent3();
    const change = v.terms.limitsChangedAt.at(-1)!;
    const after = (ms: number) => ({ ...next(v, 0), txHash: `c${ms}`, time: change + ms });
    expect(fired(v, after(3600_000), [])).toContain("near-change");
    expect(fired(v, after(3600_001), [])).not.toContain("near-change");
    const beforeExpiry = { ...next(v, 0), time: v.terms.expiresAt - 3600_000 };
    expect(fired(v, beforeExpiry, [])).toContain("near-change");
    // A spend the owner co-signed was approved by the owner's key.
    expect(fired(v, { ...after(60_000), signedBy: ["agent", "owner"] }, [])).not.toContain("near-change");
  });

  // Intent: review of the guardian: a vault whose budget is zero must not
  // stop the guardian, and its share is shown as having no value, not guessed.
  it("fires on a zero budget without dividing by it", () => {
    const v = { ...agent3(), terms: { ...agent3().terms, maxSpend: 0n } };
    const hits = spendRules(v.terms, v.spends, next(v, 3600_000));
    const burn = hits.find((h) => h.rule === "burn-speed")!;
    expect(burn.numbers.sharePercent).toBeNull();
    expect(burn.text).toContain("which allows nothing");
  });

  // Intent: review of the guardian: with earlier history missing, the median,
  // the busiest hour and the payees paid before are not known, so size jump,
  // cadence and new payee wait; burn speed stands on what was read.
  it("on a history with gaps, fires only the rules that stand on what was read", () => {
    const v = agent3();
    const stranger = fromRecording(recorded()).vaults.find((x) => x.terms.name === "agent-1")!.terms.float;
    // 60 ADA at once to a stranger, after three times the busiest earlier hour's spends inside one hour:
    // every rule but near-change fires on a whole history.
    const n = 3 * busiestHour(v.spends);
    const burst = Array.from({ length: n }, (_, i) => next(v, 3600_000 + (i + 1) * 30_000, { txHash: `b${i}` }));
    const s = next(v, 3600_000 + (n + 1) * 30_000, { recipients: [stranger], outflow: 60n * ADA, payout: 59n * ADA });
    const prior = [...v.spends, ...burst];
    expect(spendRules(v.terms, prior, s, true).map((h) => h.rule).sort()).toEqual(["burn-speed", "cadence", "new-payee", "size-jump"]);
    expect(spendRules(v.terms, prior, s, false).map((h) => h.rule)).toEqual(["burn-speed"]);
  });

  it("fleet wave: a second agent flagged within 10 minutes", () => {
    const t = Date.parse("2026-12-12T16:00:00Z");
    const first = { vault: "agent-1", txHash: "a1", time: t };
    expect(fleetWave([first], { vault: "agent-1", txHash: "a2", time: t + 60_000 })).toBeUndefined();
    expect(fleetWave([first], { vault: "agent-3", txHash: "c1", time: t + 600_001 })).toBeUndefined();
    const wave = fleetWave([first], { vault: "agent-3", txHash: "c1", time: t + 600_000 });
    expect(wave?.numbers.agents).toBe(2);
    // Review of the guardian: the wave names the spend that completed it, so the judge's batch can carry it.
    expect(wave?.txHash).toBe("c1");
  });
});
