import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { fromRecording, parseFleetRecord, readFleet, recordSummary, toRecording, type HistoryCache, type VaultOpener } from "../src/chain.js";
import { Guardian } from "../src/guardian.js";
import { replay } from "../src/replay.js";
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

  // Intent: review of the guardian: a budget that is blank or negative is no
  // budget, while an explicit zero is one; and no two vaults share a decision key.
  it("refuses blank and negative budgets, keeps a zero one, and keeps ambiguous names out of decisions", () => {
    const [v1, v2] = published.vaults;
    const { record, broken } = parseFleetRecord(JSON.stringify({
      ...published,
      vaults: [
        { ...v1, name: "agent-blank", maxSpend: "" },
        { ...v1, name: "agent-negative", maxSpend: "-5" },
        { ...v1, name: "agent-zero", maxSpend: "0" },
        { ...v2, name: "agent-twin" },
        { ...v2, name: "agent-twin" },
        { ...v2, name: undefined },
        { ...v2, name: "entry 6" },
      ],
    }));
    // A vault really named "entry 6" is kept: place labels never reach decisions.
    expect(record.vaults.map((v) => [v.name, v.maxSpend])).toEqual([["agent-zero", 0n], ["entry 6", BigInt(v2.maxSpend)]]);
    expect(broken.map((b) => b.name)).toEqual(["entry 1 (agent-blank)", "entry 2 (agent-negative)", "entry 4 (agent-twin)", "entry 5 (agent-twin)", "entry 6"]);
    expect(broken.filter((b) => b.error.endsWith("another entry has the same name")).map((b) => b.name)).toEqual(["entry 4 (agent-twin)", "entry 5 (agent-twin)"]);
  });

  // Intent: review of the guardian: a healthy vault whose name equals a
  // rejected entry's place label keeps its own terms in decisions, in a
  // recording and in its replay.
  it("keeps a healthy vault's own terms beside a rejected entry carrying its name as label", async () => {
    const [v1, v2] = published.vaults;
    const { record, broken } = parseFleetRecord(JSON.stringify({ ...published, vaults: [{ ...v2, name: "twin" }, { ...v2, name: "twin" }, { ...v1, name: "entry 1 (twin)" }] }));
    expect([record.vaults.map((v) => v.name), broken.map((b) => b.name)]).toEqual([["entry 1 (twin)"], ["entry 1 (twin)", "entry 2 (twin)"]]);
    const t = Date.parse("2026-12-13T09:00:00Z");
    const opener: VaultOpener = () => ({
      key: "healthy",
      tip: async () => "a#0",
      history: async () => ({ spends: [{ txHash: "e".repeat(64), time: t - 60_000, outflow: 2_000_000n, payout: 1_900_000n, recipients: [v1.float], signedBy: ["agent"] }], complete: true, gaps: [] }) as never,
    });
    const reading = { ...(await readFleet({ provider: {} as never, network: "preprod" }, record, {}, new Map(), opener, broken)), at: t };
    const verdict = new Guardian({ log: freshLog(), network: "preprod", fleet: "f", now: () => t }).pass(reading);
    expect(verdict?.spends.map((s) => [s.vault, s.historyWhole, s.unit])).toEqual([["entry 1 (twin)", true, "lovelace"]]);
    const recording = JSON.parse(JSON.stringify(toRecording(reading, "preprod", "a deployment record")));
    const back = fromRecording(recording);
    expect(back.vaults.map((v) => [v.terms.name, v.terms.maxSpend, v.complete])).toEqual([["entry 1 (twin)", BigInt(v1.maxSpend), true]]);
    // The replay of that recording decides the healthy vault's spend on its own terms.
    const replayed = await replay(recording, freshLog());
    expect(replayed.verdicts.flatMap((x) => x.spends.map((s) => [s.vault, s.historyWhole, s.unit]))).toEqual([["entry 1 (twin)", true, "lovelace"]]);
    // Intent: review of the guardian: record says which vaults it wrote and which entries it left out.
    expect(recordSummary(toRecording(reading, "preprod", "a deployment record"), reading, "fleet.json")).toBe(
      "Recorded 1 vault to fleet.json: entry 1 (twin): 1 spend. Left out 2 unusable entries, which replay will not watch: entry 1 (twin), entry 2 (twin)",
    );
  });

  it("isolates malformed entries, reuses unchanged histories and judges a changed vault", async () => {
    const { record, broken } = parseFleetRecord(text);
    expect(record.vaults.map((v) => v.name)).toEqual(["agent-1", "agent-2"]);
    expect(broken).toEqual([
      { name: "entry 1", error: "reading the vault's entry in the record failed: its budget is not a whole number of zero or more" },
      { name: "entry 3 (agent-bad)", error: "reading the vault's entry in the record failed: its budget is not a whole number of zero or more" },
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
      { read: ["agent-1", "agent-2"], reused: [], failed: ["entry 1", "entry 3 (agent-bad)"] },
      { read: ["agent-1", "agent-2"], reused: ["agent-1"], failed: ["entry 1", "entry 3 (agent-bad)"] },
      { read: ["agent-1", "agent-2"], reused: [], failed: ["entry 1", "entry 3 (agent-bad)"] },
    ]);
  });
});
