import { describe, expect, it } from "vitest";

import { reserveRefill, roundStep } from "./live-round.js";

// The live demo's float drained while the owner left 9 ADA refill requests
// unanswered: each expired, the agent kept paying 1 ADA calls, and at
// 1.55 ADA the float could no longer pay a refill's own fee (about 3.3 ADA
// with change), so no refill could be built again. Floats below are the live
// log's.
const ADA = 1_000_000n;
const ada = (text: string) => BigInt(Math.round(Number(text) * 1e6));
const round = (float: string, over: Partial<Parameters<typeof roundStep>[0]> = {}) =>
  roundStep({ frozen: false, waiting: false, round: 3, cosignEvery: 6, float: ada(float), price: ADA, ...over });

describe("a live demo round", () => {
  it("refills before a call would eat the fee reserve, after an unanswered request expired", () => {
    // Round 68: the float held 3.89 ADA and the agent paid another call.
    expect(round("3.89")).toBe("refill-reserve");
    // Where the live float ended, unable to build any refill.
    expect(round("1.55")).toBe("refill-reserve");
  });

  it("still pays calls while the float keeps its reserve", () => {
    expect(round("12.07")).toBe("buy");
    expect(round("5.00")).toBe("buy");
  });

  it("keeps the owner's turn first: a waiting request or a freeze spends nothing, whatever the float", () => {
    expect(round("1.55", { waiting: true })).toBe("wait-for-owner");
    expect(round("1.55", { frozen: true })).toBe("probe-frozen");
  });

  it("keeps the scheduled co-sign request when the float can pay its fee", () => {
    expect(round("10.73", { round: 2 })).toBe("ask-cosign");
    expect(round("4.99", { round: 2 })).toBe("refill-reserve");
  });

  // A co-sign threshold of 0 ADA is allowed: every refill then needs the
  // owner, and the reserve refill must still ask for a real amount.
  it("asks for a positive refill back up to the float's target, whatever the co-sign threshold", () => {
    expect(reserveRefill(ada("1.55"), 8n * ADA, ADA)).toBe(ada("6.45"));
    expect(reserveRefill(ada("4.99"), 8n * ADA, ADA)).toBe(5n * ADA);
  });
});
