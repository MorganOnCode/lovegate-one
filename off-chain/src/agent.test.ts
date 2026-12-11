import { describe, expect, it } from "vitest";

import { PRE_SIGN_EXIT, queueRow, RefusedBeforeSigning, retireCosigned } from "./agent.js";
import { pendingPath } from "./node.js";

// The co-sign queue's per-row check: a file whose displayed fields are
// missing or unshowable is listed as unusable on its own, so one bad request
// cannot hide the rest in the CLI, the console or the agent's MCP server.

const ID = "ab".repeat(32);
const good = {
  id: ID,
  vault: "agent-1",
  amount: "5000000",
  fee: "1000000",
  unit: "lovelace",
  to: "addr_test1vqfloat",
  txHash: ID,
  partialTx: "84a400",
  validUntil: 1_796_932_990_000,
  createdAt: 1_796_932_000_000,
};
const row = (over: Record<string, unknown>) => queueRow(ID, JSON.stringify({ ...good, ...over }));

describe("queueRow", () => {
  it("accepts a well-formed request under its own file id", () => {
    expect(row({}).request).toEqual(good);
  });

  it("marks a row whose shown fields are missing or out of range, and names why", () => {
    expect(row({ unit: undefined }).problem).toBe("malformed asset unit");
    expect(row({ to: undefined }).problem).toBe("missing destination or transaction");
    // Finite, but past the last moment a Date holds (8.64e15 ms).
    expect(row({ validUntil: 8_640_000_000_000_001 }).problem).toBe("malformed expiry");
    expect(row({ validUntil: 8_640_000_000_000_001 }).request).toBeUndefined();
  });
});

describe("retiring a co-signed request", () => {
  // Review finding verify-cli-refill-identity: the CLI's co-sign, which the
  // hosted signer runs, removes a queue entry only once the chain shows the
  // request's own transaction, whatever hash the submitter answered.
  const OTHER = "cd".repeat(32);

  it("waits for the request's own transaction when the submitter answers another, and keeps the entry while it is not shown", async () => {
    const waited: string[] = [];
    let removed = false;
    const lines: string[] = [];
    await expect(
      retireCosigned(ID, OTHER, async (h) => {
        waited.push(h);
        throw new Error(`tx ${h} was not confirmed in time`);
      }, () => (removed = true), (l) => void lines.push(l)),
    ).rejects.toThrow(`tx ${ID} was not confirmed in time`);
    expect(waited).toEqual([ID]);
    expect(removed).toBe(false);
    expect(lines).toEqual([`the submitter answered ${OTHER}, not the signed request ${ID}; waiting for ${ID} itself`]);
  });

  it("removes the entry once the request's own transaction is shown", async () => {
    let removed = false;
    await retireCosigned(ID, ID, async () => {}, () => (removed = true), () => {});
    expect(removed).toBe(true);
  });
});

describe("a co-sign refused before signing", () => {
  // Review finding classify-pre-sign-refusal-at-source: the CLI says so by
  // its exit code, which the owner signer reads instead of the output's words.
  it("carries the CLI's exit code for an id that names no request", () => {
    let refused: unknown;
    try {
      pendingPath({ network: "preprod" } as Parameters<typeof pendingPath>[0], "../keys");
    } catch (err) {
      refused = err;
    }
    expect(refused).toBeInstanceOf(RefusedBeforeSigning);
    expect((refused as RefusedBeforeSigning).exitCode).toBe(PRE_SIGN_EXIT.notARequest);
  });
});
