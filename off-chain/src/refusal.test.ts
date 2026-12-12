// Which on-chain check refused an agent spend, named from what the failed
// spend was built from (the ask: structured refusal reasons from the MCP
// tools, naming the rule that refused). Only a build that ran scripts and saw
// them fail is a refusal; the over-budget refill is sent to a devnet in the
// MCP server's integration test.

import { TxBuildError } from "@meshsdk/transaction";
import { describe, expect, it } from "vitest";

import { chainRefusal, type SpendFacts } from "./refusal.js";

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-12T15:00:00Z");

// A 2 ADA refill on a preprod vault with a 50 ADA daily budget: its protocol
// fee output was 1.13784 ADA, the ledger's minimum for the tagged output,
// above the 1% rate and the 1 ADA floor.
const facts: SpendFacts = {
  unit: "lovelace",
  frozen: false,
  now: NOW,
  expiresAt: NOW + 7 * DAY,
  outflow: 3_137_840n,
  budgetLeft: 50_000_000n,
};

// As TxBuilder.build throws when the evaluator says a script failed.
const scriptFailed = new TxBuildError("EVALUATION_FAILED", "script evaluation failed: the validator crashed / exited prematurely", {
  details: { tx: "", failures: [{ tag: "REWARD", index: 0, message: "the validator crashed / exited prematurely", logs: [] }] } as never,
});

describe("chainRefusal", () => {
  it("names the fleet freeze when the spend read a frozen fleet", () => {
    expect(chainRefusal({ ...facts, frozen: true }, scriptFailed)?.rule).toBe("fleet-freeze");
  });

  it("names the key expiry when the spend started at or after the key's expiry", () => {
    const r = chainRefusal({ ...facts, expiresAt: NOW - DAY }, scriptFailed);
    expect(r?.rule).toBe("key-expiry");
    expect(r?.why).toContain("2026-12-11T15:00:00.000Z");
  });

  it("names the budget when the spend with its fee is more than the budget left in its period", () => {
    const r = chainRefusal({ ...facts, budgetLeft: 3_000_000n }, scriptFailed);
    expect(r?.rule).toBe("budget-per-period");
    expect(r?.why).toContain("3137840 lovelace");
  });

  it("names no limit when the spend's inputs pass every one it checks", () => {
    expect(chainRefusal(facts, scriptFailed)?.rule).toBe("on-chain");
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
