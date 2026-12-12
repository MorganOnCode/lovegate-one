import { describe, expect, it } from "vitest";

import { fromRecording } from "../src/chain.js";
import type { Spend, VaultReading } from "../src/model.js";
import { fleetWave, spendRules } from "../src/rules.js";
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
  });

  it("new payee: an address never paid, taking over 7.5 ADA of 30", () => {
    const v = agent3();
    // agent-1's float: a real preprod address agent-3 never paid and is not set up to pay.
    const stranger = fromRecording(recorded()).vaults.find((x) => x.terms.name === "agent-1")!.terms.float;
    expect(fired(v, next(v, 3600_000, { recipients: [stranger], outflow: 7_500_000n }))).not.toContain("new-payee");
    expect(fired(v, next(v, 3600_000, { recipients: [stranger], outflow: 7_500_001n }))).toContain("new-payee");
    expect(fired(v, next(v, 3600_000, { recipients: [v.terms.float], outflow: 8n * ADA }))).not.toContain("new-payee");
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

  it("fleet wave: a second agent flagged within 10 minutes", () => {
    const t = Date.parse("2026-12-12T16:00:00Z");
    expect(fleetWave([{ vault: "agent-1", time: t }], { vault: "agent-1", time: t + 60_000 })).toBeUndefined();
    expect(fleetWave([{ vault: "agent-1", time: t }], { vault: "agent-3", time: t + 600_001 })).toBeUndefined();
    expect(fleetWave([{ vault: "agent-1", time: t }], { vault: "agent-3", time: t + 600_000 })?.numbers.agents).toBe(2);
  });
});
