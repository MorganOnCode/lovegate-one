import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { liveRound, RefillHold, sendRefill } from "./live-round.js";
import { liveStatus } from "./live-status.js";

// The approved console design maps the live agent's log lines to what the
// page shows: "submitted a … payment" is Paying at Sent, "payment …
// confirmed" is On chain, a refill line is Refilling, an owner request is
// Waiting for you, "fleet frozen" is Frozen, and a refill the budget stops is
// Limit held; "building" and "signed" lines make Built and Signed real. Lines
// below are from the preprod demo's own log, or in the format live-agent.ts
// writes them.

const T = (iso: string) => Date.parse(iso);
const PAY = "ced65af999ede460eb4d380d49b166d9cb4a064cbffcad23898f69e0ca2b9332";
const ASK = "fb542ff2562590dea70cb5644450cf1a5f4a517fef645cca5267d08d18d0309a";
const REFILL = "72f95fe34336b7bcecb53daad2515266aa44c6c258abec795e84008f2621a0ab";

const start = [
  "2026-12-11T10:00:00Z live agent for agent-3 on preprod: a round every 30 s, a co-sign request every 6 rounds",
  "2026-12-11T10:13:58Z round 31: budget left 19.86 ADA, float 16.74 ADA, in the vault 267.59 ADA",
];

describe("the live agent's status, read from its log", () => {
  // The console's figures must be the followed vault's own: a loop started
  // for another vault does not inherit the last loop's balances.
  it("drops the last loop's figures, payments and last action when a loop starts for another vault, and keeps them for the same one", () => {
    const paid = [
      "2026-12-11T10:14:00Z building a 1.00 ADA payment for a call",
      `2026-12-11T10:14:03Z submitted a 1.00 ADA payment for a call: ${PAY}`,
      `2026-12-11T10:14:20Z payment ${PAY} confirmed; seller receipt served`,
    ];
    const other = ["2026-12-11T10:15:00Z live agent for agent-1 on preprod: a round every 30 s, a co-sign request every 6 rounds"];
    const switched = liveStatus([...start, ...paid, ...other], T("2026-12-11T10:15:01Z"));
    expect([switched.figures, switched.payments, switched.last, switched.events]).toEqual([null, [], null, []]);
    const same = ["2026-12-11T10:15:00Z live agent for agent-3 on preprod: a round every 30 s, a co-sign request every 6 rounds"];
    expect(liveStatus([...start, ...same], T("2026-12-11T10:15:01Z")).figures?.vault).toBe(267.59);
  });

  it("follows one payment through Built, Signed, Sent and On chain", () => {
    const lines = [...start, "2026-12-11T10:14:00Z building a 1.00 ADA payment for a call"];
    const now = T("2026-12-11T10:14:01Z");
    const built = liveStatus(lines, now);
    expect(built.vault).toBe("agent-3");
    expect([built.state, built.payment?.stage]).toEqual(["paying", 0]);

    lines.push(`2026-12-11T10:14:02Z signed the payment: ${PAY}`);
    expect(liveStatus(lines, now).payment).toEqual({
      kind: "payment",
      stage: 1,
      hash: PAY,
      since: T("2026-12-11T10:14:02Z"),
      reached: [T("2026-12-11T10:14:00Z"), T("2026-12-11T10:14:02Z")],
    });

    lines.push(`2026-12-11T10:14:04Z submitted a 1.00 ADA payment for a call: ${PAY}`);
    expect(liveStatus(lines, now).payment?.stage).toBe(2);

    lines.push(`2026-12-11T10:15:07Z payment ${PAY} confirmed; seller receipt refused (402)`);
    const done = liveStatus(lines, T("2026-12-11T10:15:10Z"));
    expect(done.state).toBe("between");
    expect(done.payment?.stage).toBe(4);
    // Every stage keeps its time, so a page that polled once still steps through them all.
    expect(done.payment?.reached).toEqual([T("2026-12-11T10:14:00Z"), T("2026-12-11T10:14:02Z"), T("2026-12-11T10:14:04Z"), T("2026-12-11T10:15:07Z")]);
    expect(done.payments).toEqual([{ at: T("2026-12-11T10:15:07Z"), hash: PAY, amount: 1 }]);
    expect(done.last).toEqual({ at: T("2026-12-11T10:15:07Z"), text: "paid the seller 1 ADA for a call", hash: PAY });
    // Resting: the next round starts one round after its last line.
    expect(done.nextRoundAt).toBe(T("2026-12-11T10:15:37Z"));
  });

  // The meter counts payments that landed, not seller answers: a payment on
  // chain whose receipt could not be read still moves its money.
  it("counts a confirmed payment whose seller receipt could not be read", () => {
    const lines = [
      ...start,
      "2026-12-11T10:14:00Z building a 1.00 ADA payment for a call",
      `2026-12-11T10:14:04Z submitted a 1.00 ADA payment for a call: ${PAY}`,
      `2026-12-11T10:15:07Z payment ${PAY} confirmed; seller receipt unavailable`,
    ];
    const s = liveStatus(lines, T("2026-12-11T10:15:10Z"));
    expect(s.payments).toEqual([{ at: T("2026-12-11T10:15:07Z"), hash: PAY, amount: 1 }]);
    expect(s.events.at(-1)).toMatchObject({ kind: "pay", amount: 1, text: "Paid the seller 1 ADA for a call. The seller's answer could not be read." });

    const unseen = liveStatus([...lines.slice(0, 3), `2026-12-11T10:19:04Z payment ${PAY} submitted; its confirmation could not be checked`], T("2026-12-11T10:19:05Z"));
    expect(unseen.payments).toEqual([]);
    expect(unseen.events.at(-1)).toMatchObject({ kind: "info", hash: PAY });
  });

  // The agent keeps a fee reserve in its wallet: below it, the round refills
  // instead of paying, and those lines must read as a refill or a request.
  it("reads the fee-reserve refill as a request for you or as money that landed", () => {
    const asked = liveStatus([...start, `2026-12-11T10:14:05Z the float (1.55 ADA) is near its fee reserve; its 8.00 ADA refill needs the owner: ${ASK}`], T("2026-12-11T10:14:06Z"));
    expect([asked.state, asked.waitingFor]).toEqual(["waiting", ASK]);
    expect(asked.events.at(-1)).toMatchObject({ kind: "ask" });

    const landed = liveStatus([...start, `2026-12-11T10:14:40Z the float (3.89 ADA) was near its fee reserve: refilled 8.00 ADA without a co-sign: ${REFILL}`], T("2026-12-11T10:14:41Z"));
    expect(landed.events.at(-1)).toMatchObject({ kind: "refill", hash: REFILL, amount: 8 });
  });

  // A refill that lands on the way to a payment keeps its finished track
  // beside the payment's, so a page that polled once still shows the refill
  // reach On chain before the payment starts.
  it("keeps a refill that landed on the way to a payment until the round ends", () => {
    const lines = [
      ...start,
      "2026-12-11T10:14:00Z building a 1.00 ADA payment for a call",
      `2026-12-11T10:14:03Z refilling the float with 6.60 ADA from the vault, fee 1.14 ADA: ${REFILL}`,
      `2026-12-11T10:15:01Z refilled the float from the vault: ${REFILL}`,
      `2026-12-11T10:15:03Z signed the payment: ${PAY}`,
    ];
    const s = liveStatus(lines, T("2026-12-11T10:15:04Z"));
    expect(s.earlier).toMatchObject({ kind: "refill", stage: 4, hash: REFILL });
    expect(s.payment).toMatchObject({ kind: "payment", stage: 1, hash: PAY, reached: [T("2026-12-11T10:14:00Z"), T("2026-12-11T10:15:03Z")] });
    const next = liveStatus([...lines, "2026-12-11T10:16:00Z round 32: budget left 19.86 ADA, float 16.74 ADA, in the vault 267.59 ADA"], T("2026-12-11T10:16:01Z"));
    expect(next.earlier).toBeNull();
  });

  // The agent checks each built call against the outputs it spends and stops
  // a refill no budget left can pay: both stop before anything is sent.
  it("reads the reserve checks before sending as held or not paid, with nothing sent", () => {
    const paid = liveStatus([...start, "2026-12-11T10:14:00Z building a 1.00 ADA payment for a call", "2026-12-11T10:14:02Z not paying: this call (fee 0.17 ADA) would take the float (5.10 ADA) under its 4.00 ADA reserve"], T("2026-12-11T10:14:03Z"));
    expect([paid.state, paid.payment, paid.payments]).toEqual(["between", null, []]);
    expect(paid.events.at(-1)?.text).toMatch(/Nothing was sent/);

    const held = liveStatus([...start, "2026-12-11T10:14:00Z not sent: the float (3.20 ADA) is near its fee reserve, and no refill of at least a call, its fee and the reserve fits the budget left this period (4.10 ADA)"], T("2026-12-11T10:14:01Z"));
    expect(held.state).toBe("held");
    expect(held.events.at(-1)).toMatchObject({ kind: "held" });
  });

  // A transaction whose outcome is unknown holds every later round until it
  // settles, so an unknown outcome never leads to a second withdrawal. That
  // wait is the chain's, not the owner's.
  it("checks the chain while its last transaction is unsettled, without saying it waits for you", () => {
    const lines = [...start, `2026-12-11T10:14:30Z holding: transaction ${REFILL} was sent and is not seen on chain yet; spending nothing until it lands or lapses`];
    const held = liveStatus(lines, T("2026-12-11T10:14:31Z"));
    expect([held.state, held.payment, held.waitingFor]).toEqual(["confirming", null, null]);
    expect(held.doing).toBe("Checking the chain for its transaction 72f95fe3…");
    lines.push(`2026-12-11T10:15:00Z holding: transaction ${REFILL} is on chain, but the chain's address index does not show it yet; spending nothing until it does`);
    expect(liveStatus(lines, T("2026-12-11T10:15:01Z")).state).toBe("confirming");
    lines.push(`2026-12-11T10:15:30Z holding: transaction ${REFILL} could not be looked up on chain; spending nothing until it can`);
    const unread = liveStatus(lines, T("2026-12-11T10:15:31Z"));
    expect([unread.state, unread.doing]).toEqual(["confirming", "Checking the chain for its transaction 72f95fe3…: the lookup failed, so it will try again"]);
  });

  it("says a transaction that never landed, or whose scripts failed, moved nothing but what it did", () => {
    const lines = [...start, `2026-12-11T10:15:00Z transaction ${REFILL} sent earlier did not land before it lapsed`];
    expect(liveStatus(lines, T("2026-12-11T10:15:01Z")).events[0]).toMatchObject({ kind: "info", text: "Its transaction 72f95fe3… never landed and can no longer: nothing moved.", hash: REFILL });
    lines.push(`2026-12-11T10:16:00Z transaction ${PAY} reached the chain but its scripts failed; only its collateral moved`);
    const failed = liveStatus(lines, T("2026-12-11T10:16:01Z"));
    expect(failed.state).toBe("between");
    expect(failed.payments).toEqual([]);
    expect(failed.events.at(-1)).toMatchObject({ kind: "info", text: "Its transaction ced65af9… was refused by the vault's on-chain rules: only its collateral moved." });
  });

  // A late confirmation is logged as its round would have logged it, so it
  // counts as a paid call or a landed refill once, even when a restart logs
  // it again before its journal is removed.
  it("counts a payment or a refill confirmed after its round gave up once, and keeps its track through the next round", () => {
    const lines = [
      ...start,
      `2026-12-11T10:14:04Z submitted a 1.00 ADA payment for a call: ${PAY}`,
      `2026-12-11T10:19:04Z payment ${PAY} submitted; its confirmation could not be checked`,
      `2026-12-11T10:19:34Z holding: transaction ${PAY} was sent and is not seen on chain yet; spending nothing until it lands or lapses`,
      `2026-12-11T10:20:04Z payment ${PAY} confirmed`,
      "2026-12-11T10:20:05Z round 33: budget left 19.86 ADA, float 15.57 ADA, in the vault 267.59 ADA",
    ];
    const s = liveStatus(lines, T("2026-12-11T10:20:06Z"));
    expect(s.payments.map((p) => [p.hash, p.amount])).toEqual([[PAY, 1]]);
    // A page polling after the round line still sees it reach the chain.
    expect(s.payment).toMatchObject({ kind: "payment", stage: 4, hash: PAY });
    lines.push(`2026-12-11T10:20:06Z payment ${PAY} confirmed`, `2026-12-11T10:20:07Z seller receipt for payment ${PAY}: served`);
    lines.push(`2026-12-11T10:21:00Z refilling the float with 6.60 ADA from the vault, fee 1.14 ADA: ${REFILL}`, `2026-12-11T10:21:00Z refilled the float from the vault: ${REFILL}`);
    lines.push(`2026-12-11T10:21:30Z refilling the float with 6.60 ADA from the vault, fee 1.14 ADA: ${REFILL}`, `2026-12-11T10:21:30Z refilled the float from the vault: ${REFILL}`);
    const again = liveStatus(lines, T("2026-12-11T10:21:31Z"));
    expect(again.payments.map((p) => p.hash)).toEqual([PAY]);
    expect(again.events.filter((e) => e.kind === "pay")).toMatchObject([{ hash: PAY, text: "Paid the seller 1 ADA for a call. The seller sent the data." }]);
    expect(again.events.filter((e) => e.kind === "refill").map((e) => e.hash)).toEqual([REFILL]);
    // The next payment starts its own track; the landed one stays beside it until a page has drawn it.
    const next = liveStatus([...lines, "2026-12-11T10:22:00Z building a 1.00 ADA payment for a call"], T("2026-12-11T10:22:01Z"));
    expect(next.payment).toMatchObject({ kind: "payment", stage: 0 });
    expect(next.earlier).toMatchObject({ kind: "refill", stage: 4, hash: REFILL });
  });

  // The agent hears a transaction's hash as it is handed to the provider: a
  // lost answer after that is an unknown outcome, never "nothing was sent".
  it("checks the chain at once for a transaction sent whose answer was lost", () => {
    const s = liveStatus(
      [...start, `2026-12-11T10:14:05Z transaction ${REFILL} was sent, but its answer was lost; it will be checked on chain before anything else is spent`],
      T("2026-12-11T10:14:06Z"),
    );
    expect([s.state, s.doing, s.waitingFor]).toEqual(["confirming", "Checking the chain for its transaction 72f95fe3…", null]);
    expect(s.events.at(-1)).toMatchObject({ kind: "info", hash: REFILL });
    expect(s.events.at(-1)?.text).not.toMatch(/nothing was sent/i);
  });

  it("dates a stage the log skipped with the stage after it, so the track still passes through it", () => {
    // Logs written before the signed line existed go from building to submitted.
    const s = liveStatus(
      [...start, "2026-12-11T10:14:00Z building a 1.00 ADA payment for a call", `2026-12-11T10:14:04Z submitted a 1.00 ADA payment for a call: ${PAY}`],
      T("2026-12-11T10:14:05Z"),
    );
    expect(s.payment?.reached).toEqual([T("2026-12-11T10:14:00Z"), T("2026-12-11T10:14:04Z"), T("2026-12-11T10:14:04Z")]);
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

  // A refill on its way is
  // progress; money moves only when it lands, and a timeout is unknown.
  it("moves a refill's money only when it lands, with its amount and fee", () => {
    const lines = [...start, "2026-12-11T10:14:00Z building a 1.00 ADA payment for a call", `2026-12-11T10:14:03Z refilling the float with 6.60 ADA from the vault, fee 1.14 ADA: ${REFILL}`];
    const sent = liveStatus(lines, T("2026-12-11T10:14:10Z"));
    expect(sent.state).toBe("refilling");
    expect(sent.events.filter((e) => e.kind === "refill")).toEqual([]);

    const landed = liveStatus([...lines, `2026-12-11T10:15:01Z refilled the float from the vault: ${REFILL}`], T("2026-12-11T10:15:02Z"));
    expect(landed.events.at(-1)).toMatchObject({ kind: "refill", hash: REFILL, amount: 6.6, fee: 1.14 });

    const lost = liveStatus([...lines, `2026-12-11T10:19:03Z sent a refill of the float (${REFILL}) but did not see it land in time; no payment this round`], T("2026-12-11T10:19:04Z"));
    expect(lost.state).toBe("confirming");
    expect(lost.events.at(-1)).toMatchObject({ kind: "info", hash: REFILL });
    expect(lost.events.at(-1)?.amount).toBeUndefined();
  });

  // Once the start line leaves the log's tail, every round line still names
  // the vault and the pace.
  it("knows the vault and the pace from a round line alone", () => {
    const s = liveStatus(["2026-12-11T12:00:00Z round 140: budget left 22.00 ADA, float 5.10 ADA, in the vault 310.00 ADA; agent-3, a round every 30 s"], T("2026-12-11T12:00:05Z"));
    expect([s.vault, s.roundSeconds, s.nextRoundAt]).toEqual(["agent-3", 30, T("2026-12-11T12:00:30Z")]);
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
    expect(expired.events.at(-1)).toMatchObject({ kind: "ask", at: T("2026-12-11T10:28:05Z") });
    expect(expired.events.at(-1)?.text).toContain("expired");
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
    expect(frozen.events.at(-1)).toMatchObject({ kind: "stop", at: T("2026-12-11T09:06:02Z") });

    // The agent's own check stops the refill before anything is sent:
    // held, and said so.
    const held = liveStatus(
      [...start, "2026-12-11T10:14:00Z building a 1.00 ADA payment for a call", "2026-12-11T10:14:09Z not sent: a refill with its fee would exceed the budget left this period"],
      T("2026-12-11T10:14:10Z"),
    );
    expect([held.state, held.payment]).toEqual(["held", null]);
    expect(held.events.at(-1)?.text).toContain("Nothing was sent");
    const empty = liveStatus([...start, "2026-12-11T10:14:09Z not sent: the vault holds too little for a refill with its fee"], T("2026-12-11T10:14:10Z"));
    expect(empty.events.at(-1)?.text).toContain("the vault holds too little");
  });

  it("says no loop runs when the log has been silent for far longer than a round", () => {
    const s = liveStatus(start, T("2026-12-11T11:00:00Z"));
    expect([s.running, s.nextRoundAt]).toEqual([false, null]);
  });

  // The buyer holds a payment or refill whose answer was lost until the chain
  // settles it (live-round.ts, live-agent.ts): the console must say it is
  // checking the chain, count a held payment once it is found on chain, and
  // say a lapsed one moved nothing. Lines in the format those files write.
  it("follows a held payment or refill through the recovering buyer's own lines", () => {
    const lines = [
      ...start,
      "2026-12-11T10:14:00Z building a 1.00 ADA payment for a call",
      `2026-12-11T10:14:03Z a 1.00 ADA payment for a call was sent as ${PAY}, outcome unknown; nothing more is spent until the chain shows it or its validity ends`,
    ];
    const held = liveStatus(lines, T("2026-12-11T10:14:04Z"));
    expect([held.state, held.doing, held.payments]).toEqual(["confirming", "Checking the chain for its payment ced65af9…", []]);

    lines.push(`2026-12-11T10:14:30Z round 32: payment ${PAY} is not seen on chain yet; spending nothing until it lands or its validity ends`);
    expect(liveStatus(lines, T("2026-12-11T10:14:31Z")).state).toBe("confirming");

    lines.push(`2026-12-11T10:15:00Z payment ${PAY} is on chain`, `2026-12-11T10:15:01Z payment ${PAY} confirmed; the seller's receipt could not be read`);
    const paid = liveStatus(lines, T("2026-12-11T10:15:02Z"));
    expect(paid.payments).toEqual([{ at: T("2026-12-11T10:15:00Z"), hash: PAY, amount: 1 }]);
    expect(paid.events.at(-1)?.text).toBe("Paid the seller 1 ADA for a call. The seller's answer could not be read.");

    lines.push(
      "2026-12-11T10:15:30Z building a refill of 5.00 ADA from the vault",
      `2026-12-11T10:15:33Z refilling the float with 5.00 ADA from the vault, fee 0.05 ADA: ${REFILL}`,
      `2026-12-11T10:18:33Z refill ${REFILL} was sent but not seen landing in time; outcome unknown, not sent again`,
      `2026-12-11T10:19:00Z refill ${REFILL} did not land before its validity ended; it can no longer land`,
    );
    const lapsed = liveStatus(lines, T("2026-12-11T10:19:01Z"));
    expect(lapsed.events.filter((e) => e.kind === "refill")).toEqual([]);
    expect(lapsed.events.at(-1)?.text).toBe("Its refill 72f95fe3… never landed and can no longer: nothing moved.");
  });

  it("reads a refill that landed and an approved request that landed, in the recovering buyer's words", () => {
    const lines = [
      ...start,
      `2026-12-11T10:14:00Z asked the owner to co-sign a refill of 13.00 ADA (the float, 1.20 ADA, is near its fee reserve): ${ASK}`,
    ];
    const asked = liveStatus(lines, T("2026-12-11T10:14:01Z"));
    expect([asked.state, asked.waitingFor]).toEqual(["waiting", ASK]);
    lines.push(`2026-12-11T10:16:00Z my co-sign request ${ASK} was co-signed and landed`);
    expect(liveStatus(lines, T("2026-12-11T10:16:01Z")).waitingFor).toBeNull();

    lines.push(
      "2026-12-11T10:16:30Z building a refill of 5.00 ADA from the vault",
      `2026-12-11T10:16:33Z refilling the float with 5.00 ADA from the vault, fee 0.05 ADA: ${REFILL}`,
      `2026-12-11T10:16:50Z refill ${REFILL} landed`,
    );
    const landed = liveStatus(lines, T("2026-12-11T10:16:51Z"));
    expect(landed.events.filter((e) => e.kind === "refill")).toEqual([
      { at: T("2026-12-11T10:16:50Z"), kind: "refill", text: "Its refill of 5 ADA from the vault landed in its wallet, under the approval limit; 0.05 ADA fee to the protocol.", hash: REFILL, amount: 5, fee: 0.05 },
    ]);
  });

  // After a restart the log's tail can lack the lines that built a held
  // transaction: the buyer says what it moved on the line that settles it.
  it("moves a refill or a payment found after a restart by the amounts on its own line, once", () => {
    const lines = [
      ...start,
      `2026-12-11T10:14:00Z refill ${REFILL} landed: 5.00 ADA, fee 0.05 ADA`,
      `2026-12-11T10:14:30Z refill ${REFILL} landed: 5.00 ADA, fee 0.05 ADA`,
      `2026-12-11T10:15:00Z payment ${PAY} is on chain: 1.00 ADA, fee 0.17 ADA`,
      `2026-12-11T10:15:01Z seller receipt for payment ${PAY}: already redeemed`,
    ];
    const s = liveStatus(lines, T("2026-12-11T10:15:02Z"));
    expect(s.events.filter((e) => e.kind === "refill").map((e) => [e.amount, e.fee])).toEqual([[5, 0.05]]);
    expect(s.payments).toEqual([{ at: T("2026-12-11T10:15:00Z"), hash: PAY, amount: 1 }]);
    expect(s.events.at(-1)?.text).toBe("Paid the seller 1 ADA for a call. The seller had already sent the data.");
  });

  // A retried receipt that succeeded must replace the
  // failure shown first on the same payment, which moves no money again.
  it("shows a retried seller receipt's latest answer on its payment, with the payment counted once", () => {
    const lines = [
      ...start,
      `2026-12-11T10:14:00Z payment ${PAY} confirmed`,
      `2026-12-11T10:14:01Z seller receipt for payment ${PAY}: unavailable`,
      `2026-12-11T10:14:31Z seller receipt for payment ${PAY}: pending`,
    ];
    expect(liveStatus(lines, T("2026-12-11T10:14:32Z")).events.at(-1)?.text).toBe("Paid the seller 1 ADA for a call. The seller is still checking the payment.");
    lines.push(`2026-12-11T10:15:01Z seller receipt for payment ${PAY}: served`);
    const s = liveStatus(lines, T("2026-12-11T10:15:02Z"));
    expect(s.events.filter((e) => e.kind === "pay").map((e) => e.text)).toEqual(["Paid the seller 1 ADA for a call. The seller sent the data."]);
    expect(s.payments).toHaveLength(1);
  });

  // Rounds held on an unsettled transaction can fill the
  // log's tail; the lines the agent writes then still name its vault and pace.
  it("knows the loop's vault and pace from a tail made only of the agent's own held-round lines", async () => {
    const produced: string[] = [];
    const held = new RefillHold(async () => 0);
    held.dispatching(PAY, 600);
    for (let n = 40; n < 43; n++) {
      await liveRound(n, {
        refills: { hold: new RefillHold(async () => 0), seen: async () => null },
        payments: { hold: held, seen: async () => null },
        serve: async () => {},
        waiting: async () => undefined,
        status: async () => {
          throw new Error("a held round reads no balances");
        },
        act: async () => {},
        pauseFile: join(tmpdir(), "no-such-pause-file"),
        cosignEvery: 6,
        price: 1_000_000n,
        log: (l) => produced.push(`2026-12-11T10:2${n - 40}:00Z ${l}`),
        identity: "agent-3, a round every 30 s",
      });
    }
    const s = liveStatus(produced, T("2026-12-11T10:22:01Z"));
    expect([s.vault, s.roundSeconds, s.state]).toEqual(["agent-3", 30, "confirming"]);
  });

  // The agent's own refill shows its real Signed stage, the
  // moment its signed bytes leave for the submitter, not one made up when it
  // is submitted; and a chain wait that times out moves no money and claims
  // no refusal.
  it("follows the agent's own refill through Built and Signed from its producer, and reads a timed-out wait as unknown", async () => {
    const produced: string[] = [];
    let second = 0;
    const log = (l: string) => produced.push(`2026-12-11T10:30:${String(second++).padStart(2, "0")}Z ${l}`);
    const hold = new RefillHold(async () => 0);
    await sendRefill(
      hold,
      {
        feeSettings: async () => undefined,
        refillCost: async () => ({ feeFromVault: 1_140_000n }),
        requestRefill: async (amount) => {
          // The vault's own client signs, then hands the bytes to the hold's submitter.
          hold.dispatching(REFILL, 600);
          expect(produced.map((l) => l.slice(21))).toEqual([`building a refill of 6.00 ADA from the vault: the float (4.99 ADA) is near its fee reserve`, `signed the refill: ${REFILL}`]);
          return { status: "submitted", txHash: REFILL, amount, fee: 1_140_000n };
        },
      },
      6_000_000n,
      {
        what: "a refill of 6.00 ADA (the float, 4.99 ADA, is near its fee reserve)",
        why: "the float (4.99 ADA) is near its fee reserve",
        wait: async () => {
          throw new Error("tx was not confirmed in time");
        },
        log,
      },
    );
    const lines = [...start, ...produced];
    const signed = liveStatus(lines.slice(0, start.length + 2), T("2026-12-11T10:30:02Z"));
    expect([signed.payment?.kind, signed.payment?.stage, signed.payment?.hash]).toEqual(["refill", 1, REFILL]);
    const s = liveStatus(lines, T("2026-12-11T10:30:05Z"));
    expect(s.state).toBe("confirming");
    expect(s.events.filter((e) => e.kind === "refill" || e.kind === "held")).toEqual([]);
    expect(s.events.map((e) => e.text)).toEqual(["It sent a refill from the vault but did not see it land in time; its outcome is not known yet."]);
    // Still held with what it moves, so no second refill goes while it may land.
    expect(hold.open).toMatchObject({ txHash: REFILL, amount: "6000000", fee: "1140000" });
    expect(() => hold.dispatching("9c".repeat(32), 600)).toThrow(`transaction ${REFILL} is not settled yet; nothing was sent`);
    // Still held with what it moves, for the round that finds it.
    expect(hold.open).toEqual({ txHash: REFILL, until: 600, amount: "6000000", fee: "1140000" });
  });

  // A handover pause is the agent's own choice, not a limit the vault held.
  it("reads a handover pause as paused, not as a limit held", () => {
    const s = liveStatus([...start, "2026-12-11T10:14:00Z paused for another task: nothing of mine is held, unconfirmed or waits for the owner; spending nothing until live-agent-pause-agent-3 is removed"], T("2026-12-11T10:14:01Z"));
    expect([s.state, s.doing]).toEqual(["paused", "Paused: its wallet is lent to another task"]);
  });

  it("skips lines it does not know, such as a key's text, rather than show them", () => {
    const s = liveStatus([...start, "2026-12-11T10:14:00Z OWNER_MNEMONIC=abandon ability able"], T("2026-12-11T10:14:01Z"));
    expect(JSON.stringify(s)).not.toContain("abandon");
    expect(s.lastLineAt).toBe(T("2026-12-11T10:14:00Z"));
  });
});
