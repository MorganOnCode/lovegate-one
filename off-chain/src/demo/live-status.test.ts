import { describe, expect, it } from "vitest";

import { liveStatus } from "./live-status.js";

// The approved console plan (HACK-34, builder spec items 2 to 4) maps the live
// agent's log lines to what the page shows: "submitted a … payment" is Paying
// at Sent, "payment … confirmed" is On chain, a refill line is Refilling, an
// owner request is Waiting for you, "fleet frozen" is Frozen, and "refused:
// over the budget" is Limit held; "building" and "signed" lines make Built and
// Signed real. Lines below are from the preprod demo's own log, except the
// building, signed and refilling lines, which live-agent.ts writes from this
// change on, in its own format.

const T = (iso: string) => Date.parse(iso);
const PAY = "ced65af999ede460eb4d380d49b166d9cb4a064cbffcad23898f69e0ca2b9332";
const ASK = "fb542ff2562590dea70cb5644450cf1a5f4a517fef645cca5267d08d18d0309a";
const REFILL = "72f95fe34336b7bcecb53daad2515266aa44c6c258abec795e84008f2621a0ab";

const start = [
  "2026-12-11T10:00:00Z live agent for agent-3 on preprod: a round every 30 s, a co-sign request every 6 rounds",
  "2026-12-11T10:13:58Z round 31: budget left 19.86 ADA, float 16.74 ADA, in the vault 267.59 ADA",
];

describe("the live agent's status, read from its log", () => {
  it("follows one payment through Built, Signed, Sent and On chain", () => {
    const lines = [...start, "2026-12-11T10:14:00Z building a 1.00 ADA payment for a call"];
    const now = T("2026-12-11T10:14:01Z");
    const built = liveStatus(lines, now);
    expect(built.vault).toBe("agent-3");
    expect([built.state, built.payment?.stage]).toEqual(["paying", 0]);

    lines.push(`2026-12-11T10:14:02Z signed the payment: ${PAY}`);
    expect(liveStatus(lines, now).payment).toEqual({ stage: 1, hash: PAY, since: T("2026-12-11T10:14:02Z") });

    lines.push(`2026-12-11T10:14:04Z submitted a 1.00 ADA payment for a call: ${PAY}`);
    expect(liveStatus(lines, now).payment?.stage).toBe(2);

    lines.push(`2026-12-11T10:15:07Z payment ${PAY} confirmed; seller receipt refused (402)`);
    const done = liveStatus(lines, T("2026-12-11T10:15:10Z"));
    expect(done.state).toBe("between");
    expect(done.payment?.stage).toBe(4);
    expect(done.payments).toEqual([{ at: T("2026-12-11T10:15:07Z"), hash: PAY, amount: 1 }]);
    expect(done.last).toEqual({ at: T("2026-12-11T10:15:07Z"), text: "paid the seller 1 ADA for a call", hash: PAY });
    // Resting: the next round starts one round after its last line.
    expect(done.nextRoundAt).toBe(T("2026-12-11T10:15:37Z"));
  });

  it("reads the figures of the latest round", () => {
    expect(liveStatus(start, T("2026-12-11T10:14:00Z")).figures).toEqual({
      at: T("2026-12-11T10:13:58Z"),
      budgetLeft: 19.86,
      wallet: 16.74,
      vault: 267.59,
      frozen: false,
    });
  });

  it("shows a refill from the vault while it is on its way, with its amount and fee", () => {
    const s = liveStatus(
      [...start, "2026-12-11T10:14:00Z building a 1.00 ADA payment for a call", `2026-12-11T10:14:03Z refilling the float with 6.60 ADA from the vault, fee 1.14 ADA: ${REFILL}`],
      T("2026-12-11T10:14:10Z"),
    );
    expect(s.state).toBe("refilling");
    expect(s.events.at(-1)).toMatchObject({ kind: "refill", hash: REFILL, amount: 6.6, fee: 1.14 });
  });

  it("waits for the owner while a request is queued, and stops waiting when it expires", () => {
    const lines = [
      ...start,
      `2026-12-11T10:17:26Z asked the owner to co-sign a refill of 9.00 ADA: ${ASK}`,
      "2026-12-11T10:19:33Z round 33: budget left 19.86 ADA, float 15.57 ADA, in the vault 267.59 ADA",
      `2026-12-11T10:19:34Z waiting for the owner to co-sign ${ASK}; spending nothing until then`,
    ];
    const waiting = liveStatus(lines, T("2026-12-11T10:19:40Z"));
    expect([waiting.state, waiting.waitingFor]).toEqual(["waiting", ASK]);

    lines.push(
      "2026-12-11T10:28:04Z round 37: budget left 19.86 ADA, float 15.57 ADA, in the vault 267.59 ADA",
      `2026-12-11T10:28:05Z removed my expired co-sign request ${ASK}`,
    );
    const expired = liveStatus(lines, T("2026-12-11T10:28:06Z"));
    expect([expired.state, expired.waitingFor]).toEqual(["between", null]);
  });

  it("reads a frozen fleet and a budget refusal", () => {
    const frozen = liveStatus(
      [
        ...start,
        "2026-12-11T09:06:00Z round 12: budget left 30.00 ADA, float 10.82 ADA, in the vault 277.72 ADA, fleet FROZEN",
        "2026-12-11T09:06:02Z fleet frozen: purchases paused; a 1 ADA withdrawal from the vault is refused by its on-chain rules",
      ],
      T("2026-12-11T09:06:05Z"),
    );
    expect(frozen.state).toBe("frozen");
    expect(frozen.figures?.frozen).toBe(true);

    const held = liveStatus([...start, "2026-12-11T10:14:00Z building a 1.00 ADA payment for a call", "2026-12-11T10:14:09Z refused: over the budget left this period"], T("2026-12-11T10:14:10Z"));
    expect([held.state, held.payment]).toEqual(["held", null]);
    expect(held.events.at(-1)?.kind).toBe("held");
  });

  it("says no loop runs when the log has been silent for far longer than a round", () => {
    const s = liveStatus(start, T("2026-12-11T11:00:00Z"));
    expect([s.running, s.nextRoundAt]).toEqual([false, null]);
  });

  it("skips lines it does not know, such as a key's text, rather than show them", () => {
    const s = liveStatus([...start, "2026-12-11T10:14:00Z OWNER_MNEMONIC=abandon ability able"], T("2026-12-11T10:14:01Z"));
    expect(JSON.stringify(s)).not.toContain("abandon");
    expect(s.lastLineAt).toBe(T("2026-12-11T10:14:00Z"));
  });
});
