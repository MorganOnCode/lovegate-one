import { describe, expect, it } from "vitest";

import { landRefill, reserveRefill, roundStep } from "./live-round.js";
import { liveStatus } from "./live-status.js";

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
    // 5.50 less the call and the most its network fee may be leaves 4.00 ADA.
    expect(round("5.50")).toBe("buy");
  });

  it("counts a call's network fee: 5.00 ADA less 1 ADA and 0.17 ADA would leave 3.83, under the reserve", () => {
    // Round 1 of the first live run: 5.00 ADA paid a call and left 3.83 ADA
    // (review finding cover-expired-refill-fee-reserve, second round).
    expect(round("5.00")).toBe("refill-reserve");
    expect(round("5.49")).toBe("refill-reserve");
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
    expect(reserveRefill(ada("4.99"), 8n * ADA, ADA)).toBe(6n * ADA);
  });

  // Every refill the agent sends reads the same in the console: its stages,
  // hash and fee, money moving only once it lands, and an unseen landing as
  // unknown rather than a refusal. The waits below stand in for the chain.
  it("reports a refill it sent through to landing, or as unknown when it is not seen", async () => {
    const H = "72f95fe34336b7bcecb53daad2515266aa44c6c258abec795e84008f2621a0ab";
    const ada2 = (q: bigint) => `${(Number(q) / 1e6).toFixed(2)} ADA`;
    const r = { txHash: H, amount: ada("6.45"), fee: ada("1.14") };
    const at = (lines: string[], t0: number) => lines.map((l, i) => `${new Date(t0 + i * 1000).toISOString().replace(".000", "")} ${l}`);
    const t0 = Date.parse("2026-12-11T10:14:00Z");
    const start = [`round 3: budget left 30.00 ADA, float 1.55 ADA, in the vault 267.59 ADA; agent-3, a round every 30 s`, "building a refill of 6.45 ADA from the vault: the float (1.55 ADA) is near its fee reserve"];

    const landed: string[] = [];
    expect(await landRefill((l) => landed.push(l), async () => {}, r, ada2)).toBe(true);
    const ok = liveStatus(at([...start, ...landed], t0), t0 + 10_000);
    expect(ok.payment).toMatchObject({ kind: "refill", stage: 4, hash: H });
    expect(ok.payment?.reached).toHaveLength(4);
    expect(ok.events.at(-1)).toMatchObject({ kind: "refill", hash: H, amount: 6.45, fee: 1.14 });
    expect(ok.state).toBe("between");

    const lost: string[] = [];
    const quiet = console.error;
    console.error = () => {};
    try {
      expect(await landRefill((l) => lost.push(l), async () => Promise.reject(new Error("not seen in 180 s")), r, ada2)).toBe(false);
    } finally {
      console.error = quiet;
    }
    const unknown = liveStatus(at([...start, ...lost], t0), t0 + 10_000);
    expect(unknown.events.filter((e) => e.kind === "refill")).toEqual([]);
    expect(unknown.events.at(-1)).toMatchObject({ kind: "info", hash: H });
    expect(unknown.events.at(-1)?.text).not.toMatch(/refus/);
    expect(unknown.state).toBe("error");
  });
});
