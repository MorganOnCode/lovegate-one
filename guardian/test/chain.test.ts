import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";
import { parseDeployment } from "agentic-defi-off-chain";

import { readFleet, type VaultOpener } from "../src/chain.js";

// Intent: review of the guardian: one vault that cannot be set up or read must
// not blind the guardian to the others; a history read that stopped partway
// is a failed read, not a quiet gap; and a provider error never carries the
// provider's key, which a Demeter address holds in its host name.
// The published preprod record and one more vault, read through stand-in
// vault sources, so the test needs neither a provider nor the blueprint.
describe("reading a fleet", () => {
  /** The published record (agent-1, agent-2) with a third vault beside them, a copy of agent-2's entry. */
  const record = () => {
    const d = parseDeployment(readFileSync(new URL("../../deployments/preprod.json", import.meta.url), "utf-8"));
    return { ...d, vaults: [...d.vaults, { ...d.vaults[1], name: "agent-3" }] };
  };
  // A made-up key in the shape a Demeter host name carries one.
  const secretHost = "preprodq1w2e3r4t5y6u7i8o9p0asdfghjk.blockfrost-m1.demeter.run";

  const opener: VaultOpener = (_input, _d, v) => {
    if (v.name === "agent-1") {
      const e = Object.assign(new Error(`request to https://${secretHost}/api/v0/addresses failed`), { status: 503 });
      throw e;
    }
    return {
      key: v.name,
      tip: async () => (v.name === "agent-2" ? "closed" : "abc#0"),
      history: async () =>
        v.name === "agent-2"
          ? { spends: [], complete: false, gaps: ["the vault is closed: the end of its history is not checked"] }
          : { spends: [], complete: false, gaps: [`the history could not be read to the end: getaddrinfo ENOTFOUND ${secretHost}`] },
    };
  };

  it("records each vault's failure against it, redacted, and still reads the rest", async () => {
    const reading = await readFleet({ provider: {} as never, network: "preprod" }, record(), {}, new Map(), opener);
    const [one, two, three] = ["agent-1", "agent-2", "agent-3"].map((n) => reading.vaults.find((v) => v.terms.name === n)!);
    expect(one.error).toBe("opening the vault failed (HTTP 503): request to <provider address> failed");
    expect(one.complete).toBe(false);
    expect(two.error).toBeUndefined();
    expect(two.gaps).toEqual(["the vault is closed: the end of its history is not checked"]);
    expect(three.error).toBe("reading the vault's history failed: the history could not be read to the end: getaddrinfo ENOTFOUND <provider host>");
    expect(JSON.stringify(reading, (_k, x) => (typeof x === "bigint" ? x.toString() : x))).not.toContain("q1w2e3r4");
  });
});
