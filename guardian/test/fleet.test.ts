import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { parseFleetRecord, readFleet, type HistoryCache, type VaultOpener } from "../src/chain.js";
import { Guardian } from "../src/guardian.js";
import { freshLog } from "./recorded.js";

// Intent: review of the guardian: a malformed vault entry in the deployment
// record is that vault's failure, never the fleet's; idle polls reuse each
// unchanged vault's history instead of reading it again, and a changed vault
// is read again and judged. This reads the published preprod record's text,
// with two malformed entries added, through the guardian's own record reader,
// and counts the history reads a stand-in chain answers.
describe("a fleet read from its record over several polls", () => {
  const published = JSON.parse(readFileSync(new URL("../../deployments/preprod.json", import.meta.url), "utf-8"));
  const text = JSON.stringify({
    ...published,
    // A null before the good vaults, and a budget that is not a number between them.
    vaults: [null, published.vaults[0], { ...published.vaults[1], name: "agent-bad", maxSpend: "thirty" }, published.vaults[1]],
  });

  it("isolates malformed entries, reuses unchanged histories and judges a changed vault", async () => {
    const { record, broken } = parseFleetRecord(text);
    expect(record.vaults.map((v) => v.name)).toEqual(["agent-1", "agent-2"]);
    expect(broken).toEqual([
      { name: "vault 1", error: "reading the vault's entry in the record failed: its fields are not a whole vault entry" },
      { name: "agent-bad", error: "reading the vault's entry in the record failed (SyntaxError)" },
    ]);

    const historyReads: string[] = [];
    let tip = "a#0";
    const spends: { txHash: string; time: number; outflow: bigint; payout: bigint; recipients: string[]; signedBy: ["agent"] }[] = [];
    const opener: VaultOpener = (_input, _d, v) => ({
      key: v.name,
      tip: async () => (v.name === "agent-1" ? tip : "closed"),
      history: async () => {
        historyReads.push(v.name);
        return v.name === "agent-1"
          ? ({ spends: [...spends], complete: true, gaps: [] } as never)
          : { spends: [], complete: false, gaps: ["the vault is closed: the end of its history is not checked"] };
      },
    });
    const cache: HistoryCache = new Map();
    const t0 = Date.parse("2026-12-13T09:00:00Z");
    let now = t0;
    const log = freshLog();
    const g = new Guardian({ log, network: "preprod", fleet: "f", now: () => now });
    const poll = async () => g.pass({ ...(await readFleet({ provider: {} as never, network: "preprod" }, record, {}, cache, opener, broken)), at: now });

    expect(await poll()).toBeUndefined();
    now += 20_000;
    expect(await poll()).toBeUndefined();
    // agent-1 pays 2 ADA to its float: its output changes.
    spends.push({ txHash: "f".repeat(64), time: now + 5_000, outflow: 2_000_000n, payout: 1_900_000n, recipients: [record.vaults[0].float], signedBy: ["agent"] });
    tip = "b#0";
    now += 20_000;
    const verdict = await poll();

    // Read on the first poll, reused on the idle one, read again after its output changed;
    // agent-2 is closed and its history, never whole, is read each poll.
    expect(historyReads).toEqual(["agent-1", "agent-2", "agent-2", "agent-1", "agent-2"]);
    expect(verdict?.spends.map((s) => [s.vault, s.amount])).toEqual([["agent-1", "2000000"]]);
    const coverage = log.read().flatMap((l) => (l.type === "coverage" ? [{ read: l.read, reused: l.reused, failed: l.incomplete.filter((v) => v.gaps.some((x) => x.includes("failed"))).map((v) => v.vault) }] : []));
    expect(coverage).toEqual([
      { read: ["agent-1", "agent-2"], reused: [], failed: ["vault 1", "agent-bad"] },
      { read: ["agent-1", "agent-2"], reused: ["agent-1"], failed: ["vault 1", "agent-bad"] },
      { read: ["agent-1", "agent-2"], reused: [], failed: ["vault 1", "agent-bad"] },
    ]);
  });
});
