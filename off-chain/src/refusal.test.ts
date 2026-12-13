// Which on-chain check refused an agent spend, named from the script that
// failed and what the spend was built from (the ask: structured refusal
// reasons from the MCP tools, naming the rule that refused). Only a build
// that ran scripts and saw them fail is a refusal; the over-budget refill is
// sent to a devnet in the MCP server's integration test.

import { TxBuildError } from "@meshsdk/transaction";
import { describe, expect, it } from "vitest";

import { chainRefusal, type SpendFacts } from "./refusal.js";

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-12T15:00:00Z");

// A 2 ADA refill on a preprod vault with a 50 ADA daily budget, valid for ten
// minutes: its protocol fee output was 1.13784 ADA, the ledger's minimum for
// the tagged output, above the 1% rate and the 1 ADA floor. Its three
// withdrawals sort with the agent rule second.
const facts: SpendFacts = {
  unit: "lovelace",
  frozen: false,
  validUntil: NOW + 600_000,
  expiresAt: NOW + 7 * DAY,
  outflow: 3_137_840n,
  budgetLeft: 50_000_000n,
  ruleRedeemer: 1,
};

// As TxBuilder.build throws when the evaluator says these scripts failed.
const failed = (...failures: { tag: "SPEND" | "REWARD"; index: number }[]) =>
  new TxBuildError("EVALUATION_FAILED", "script evaluation failed: the validator crashed / exited prematurely", {
    details: {
      tx: "",
      failures: failures.map((f) => ({ ...f, part: f.tag === "SPEND" ? "spend" : "withdrawal", message: "the validator crashed / exited prematurely", logs: [] })),
    } as never,
  });
const wallet = failed({ tag: "SPEND", index: 0 });
const rule = failed({ tag: "REWARD", index: 1 });
const allowList = failed({ tag: "REWARD", index: 0 });

describe("chainRefusal", () => {
  it("names the fleet freeze when the wallet script failed on a frozen fleet", () => {
    expect(chainRefusal({ ...facts, frozen: true }, wallet)?.rule).toBe("fleet-freeze");
  });

  it("names the key expiry when the agent rule failed on a validity window extended past the expiry", () => {
    // The ten-minute window runs nine minutes past a key that expires in one.
    const r = chainRefusal({ ...facts, expiresAt: NOW + 60_000 }, rule);
    expect(r?.rule).toBe("key-expiry");
    expect(r?.why).toContain("2026-12-12T15:01:00.000Z");
  });

  it("names the budget when the agent rule failed on a spend over the budget left", () => {
    const r = chainRefusal({ ...facts, budgetLeft: 3_000_000n }, rule);
    expect(r?.rule).toBe("budget-per-period");
    expect(r?.why).toContain("3137840 lovelace");
  });

  it("names no limit when the script that checks it did not fail", () => {
    // A frozen fleet, but only the agent rule failed.
    expect(chainRefusal({ ...facts, frozen: true }, rule)?.rule).toBe("on-chain");
    // Over the budget, but only the allow-list failed.
    expect(chainRefusal({ ...facts, budgetLeft: 3_000_000n }, allowList)?.rule).toBe("on-chain");
    // A validity ending exactly at the expiry passes that check.
    expect(chainRefusal({ ...facts, expiresAt: facts.validUntil }, rule)?.rule).toBe("on-chain");
  });

  it("is no refusal when no script failed", () => {
    // The evaluator answered without units for a redeemer: no script was seen to fail.
    const noFailures = new TxBuildError("EVALUATION_FAILED", "the evaluator returned no execution units for REWARD redeemer 0", {
      details: { tx: "", failures: [] } as never,
    });
    expect(chainRefusal({ ...facts, frozen: true }, noFailures)).toBeNull();
    expect(chainRefusal({ ...facts, frozen: true }, new Error("Request failed with status code 502"))).toBeNull();
  });
});
