import { describe, expect, it } from "vitest";

import { settleWalletCosign, signAndSubmitPartial } from "../src/wallet";

// A refill the owner co-signed with the browser wallet: its queue entry tells
// the agent the refill still waits, so it goes only once the chain shows the
// request's own transaction at the float and the vault, and a removal that
// fails is told apart from the refill (review findings
// retain-browser-cosign-until-ready, verify-wallet-refill-identity and
// report-wallet-cleanup-separately), and a submit whose answer was lost is
// settled by the request's hash, never by a second signature
// (distinguish-wallet-dispatch-from-answer).

const HASH = "c6eddfe0f627fb9961995024a206112d898ac536171acc6e79ea9485d27ab1f9";
const OTHER = "5750c87e0f627fb9961995024a206112d898ac536171acc6e79ea9485d27ab1f";

function cleanup(answer: () => Promise<Response>) {
  const removed: string[] = [];
  const says: string[] = [];
  return { removed, says, remove: async () => (removed.push(HASH), answer()), say: (t: string) => void says.push(t) };
}
const ok = async () => new Response("{}", { status: 200 });

describe("a refill co-signed with the browser wallet", () => {
  it("stays in the queue until the float and the vault show it", async () => {
    let shown!: () => void;
    const showing = new Promise<void>((r) => (shown = r));
    const c = cleanup(ok);
    const settled = settleWalletCosign(HASH, HASH, () => showing, c.remove, c.say);
    await new Promise((r) => setTimeout(r, 0));
    expect(c.removed).toEqual([]);
    shown();
    await settled;
    expect(c.removed).toEqual([HASH]);
    expect(c.says.at(-1)).toBe("Co-signed refill c6eddfe0…7ab1f9 landed and left the queue.");
  });

  it("stays in the queue when the chain does not show it in time", async () => {
    const c = cleanup(ok);
    await settleWalletCosign(HASH, HASH, () => Promise.reject(new Error(`tx ${HASH} was not confirmed in time`)), c.remove, c.say);
    expect(c.removed).toEqual([]);
    expect(c.says.at(-1)).toBe("Submitted c6eddfe0…7ab1f9, not yet readable at the float and the vault, so it stays in the queue. Do not co-sign it again; the agent retires it once the chain settles it.");
  });

  it("stays in the queue, its fate unknown, when the wallet answers another transaction", async () => {
    const c = cleanup(ok);
    const waited: string[] = [];
    await settleWalletCosign(HASH, OTHER, async () => void waited.push(OTHER), c.remove, c.say);
    expect(waited).toEqual([]);
    expect(c.removed).toEqual([]);
    expect(c.says.at(-1)).toBe("The wallet answered transaction 5750c87e…27ab1f, not the request's c6eddfe0…7ab1f9: whether the request went is unknown, so it stays in the queue. Check the chain before co-signing it again.");
  });

  it("says the refill landed and the removal failed when the queue refuses it", async () => {
    const c = cleanup(async () => new Response('{"error":"x"}', { status: 500 }));
    await settleWalletCosign(HASH, HASH, async () => {}, c.remove, c.say);
    expect(c.says.at(-1)).toBe("Co-signed refill c6eddfe0…7ab1f9 landed, but the queue refused to remove it (status 500), so it still shows there. Do not co-sign it again; the agent retires it.");
  });

  it("says the refill landed and the removal got no answer when the request fails", async () => {
    const c = cleanup(() => Promise.reject(new TypeError("Failed to fetch")));
    await settleWalletCosign(HASH, HASH, async () => {}, c.remove, c.say);
    expect(c.says.at(-1)).toBe("Co-signed refill c6eddfe0…7ab1f9 landed, but removing it from the queue got no answer (Failed to fetch), so it may still show there. Do not co-sign it again; the agent retires it.");
  });
});

describe("a co-sign submit whose answer was lost", () => {
  // The smallest transaction CBOR: a body with no inputs, outputs or fee to
  // speak of, an empty witness set, valid, no auxiliary data.
  const TX = "84a3008001800200a0f5f6";
  const wallet = (signTx: () => Promise<string>, submitTx: () => Promise<string>) =>
    ({ name: "test wallet", api: { signTx, submitTx } }) as unknown as Parameters<typeof signAndSubmitPartial>[0];

  it("is told apart from a refusal before anything went", async () => {
    const lost = { dispatched: false };
    await expect(
      signAndSubmitPartial(wallet(async () => "a0", () => Promise.reject(new TypeError("Failed to fetch"))), TX, undefined, () => (lost.dispatched = true)),
    ).rejects.toThrow("Failed to fetch");
    expect(lost.dispatched).toBe(true);
    const refused = { dispatched: false };
    await expect(
      signAndSubmitPartial(wallet(() => Promise.reject(new Error("user declined")), async () => HASH), TX, undefined, () => (refused.dispatched = true)),
    ).rejects.toThrow("user declined");
    expect(refused.dispatched).toBe(false);
  });

  it("leaves the queue only once the chain shows the request's own transaction", async () => {
    const c = cleanup(ok);
    await settleWalletCosign(HASH, undefined, async () => {}, c.remove, c.say);
    expect(c.removed).toEqual([HASH]);
    expect(c.says[0]).toBe("The submit of c6eddfe0…7ab1f9 got no answer, so it may have gone: it leaves the queue once the float and the vault show it…");
    expect(c.says.at(-1)).toBe("Co-signed refill c6eddfe0…7ab1f9 landed and left the queue.");
  });

  it("stays in the queue, and asks for no second signature, while the chain does not show it", async () => {
    const c = cleanup(ok);
    await settleWalletCosign(HASH, undefined, () => Promise.reject(new Error(`tx ${HASH} was not confirmed in time`)), c.remove, c.say);
    expect(c.removed).toEqual([]);
    // Review finding retain-wallet-unknown-after-timeout: still unknown, never "Submitted".
    expect(c.says.at(-1)).toBe(
      "The submit of c6eddfe0…7ab1f9 got no answer and the float and the vault do not show it yet, so whether it went is unknown and it stays in the queue. Do not co-sign it again; the agent retires it once the chain settles it.",
    );
  });
});
