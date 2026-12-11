import { describe, expect, it } from "vitest";

import { settleWalletCosign } from "../src/wallet";

// A refill the owner co-signed with the browser wallet: its queue entry tells
// the agent the refill still waits, so it goes only once the chain shows the
// refill at the float and the vault (review finding
// retain-browser-cosign-until-ready).

const HASH = "c6eddfe0f627fb9961995024a206112d898ac536171acc6e79ea9485d27ab1f9";

describe("a refill co-signed with the browser wallet", () => {
  it("stays in the queue until the float and the vault show it", async () => {
    let shown!: () => void;
    const showing = new Promise<void>((r) => (shown = r));
    const removed: string[] = [];
    const settled = settleWalletCosign(HASH, () => showing, async () => void removed.push(HASH), () => {});
    await new Promise((r) => setTimeout(r, 0));
    expect(removed).toEqual([]);
    shown();
    await settled;
    expect(removed).toEqual([HASH]);
  });

  it("stays in the queue when the chain does not show it in time", async () => {
    const removed: string[] = [];
    const says: string[] = [];
    await settleWalletCosign(HASH, () => Promise.reject(new Error(`Timed out waiting for transaction ${HASH}`)), async () => void removed.push(HASH), (t) => void says.push(t));
    expect(removed).toEqual([]);
    expect(says.at(-1)).toBe("Submitted c6eddfe0…7ab1f9, not yet readable at the float and the vault, so it stays in the queue. Do not co-sign it again; the agent retires it once the chain settles it.");
  });
});
