import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";
import { contextOf, parseDeployment, Vault } from "agentic-defi-off-chain";

import { readFleet } from "../src/chain.js";

// Intent: review of the guardian: one vault the provider cannot read must not
// blind the guardian to the others. A stand-in provider answers for the
// published preprod record: it fails every read of agent-1's address and says
// agent-2's address holds nothing (it is closed).
describe("reading a fleet", () => {
  it("records one vault's failed read against it and still reads the rest", async () => {
    const d = parseDeployment(readFileSync(new URL("../../deployments/preprod.json", import.meta.url), "utf-8"));
    const bad = new Vault({ provider: {} as never, network: "preprod" }, d.vaults.find((v) => v.name === "agent-1")!, contextOf(d)).address;
    const provider = {
      fetchAddressUTxOs: async (address: string) => {
        if (address === bad) throw new Error("the provider answered 503");
        return [];
      },
      get: async (url: string) => {
        if (url.includes(bad)) throw new Error("the provider answered 503");
        const m = /^addresses\/([^/]+)\/utxos/.exec(url);
        return m ? [] : undefined;
      },
      fetchAddressTxs: async () => [],
      fetchUTxOs: async () => [],
    };
    const reading = await readFleet({ provider: provider as never, network: "preprod" }, d);
    const one = reading.vaults.find((v) => v.terms.name === "agent-1")!;
    const two = reading.vaults.find((v) => v.terms.name === "agent-2")!;
    expect(one.error).toContain("503");
    expect(one.complete).toBe(false);
    expect(two.error).toBeUndefined();
    expect(two.gaps).toEqual(["the vault is closed: the end of its history is not checked"]);
  });
});
