// The live demo agent's log (live-agent.ts) read as state for the hosted
// console: what the agent is doing now, where its current payment stands,
// what it did last, and the events the console lists. The log is the only
// source: every line is one the agent composed, so nothing here can carry a
// key. A line this reader does not know is skipped, never guessed at.

export type LiveState =
  /** Building, signing or sending a payment, or waiting for it on chain. */
  | "paying"
  /** A refill of its wallet from the vault is on its way. */
  | "refilling"
  /** One of its refills waits for the owner's co-sign. */
  | "waiting"
  /** A transaction it sent is not settled on chain yet: it spends nothing, and nothing waits for the owner. */
  | "confirming"
  /** The fleet is frozen: it buys nothing. */
  | "frozen"
  /** The vault refused a spend: the budget or another rule held. */
  | "held"
  /** Paused on purpose: its float is handed to another task. */
  | "paused"
  /** Its vault is closed. */
  | "closed"
  /** Its last round failed before any rule was checked. */
  | "error"
  /** Resting until its next round. */
  | "between";

/** The payment's stages, as the console's track shows them. */
export const PAYMENT_STAGES = ["Built", "Signed", "Sent", "On chain"] as const;

export type LiveEvent = {
  at: number;
  kind: "pay" | "refill" | "ask" | "held" | "stop" | "info";
  text: string;
  hash?: string;
  /** ADA moved, when the event moves money: a payment, a refill, its fee. */
  amount?: number;
  fee?: number;
};

export type TxTrack = { kind: "payment" | "refill"; stage: number; hash?: string; since: number; reached: number[] };

export type LiveStatus = {
  vault: string | null;
  roundSeconds: number | null;
  round: number | null;
  /** The figures the agent read at the start of its latest round. */
  figures: { at: number; budgetLeft: number; wallet: number; vault: number; frozen: boolean } | null;
  state: LiveState;
  doing: string;
  /**
   * The latest payment: the index in PAYMENT_STAGES now under way (4 once on
   * chain), its hash once signed, and when it reached each stage, so a reader
   * polling less often than the stages pass still sees every one.
   */
  payment: TxTrack | null;
  /**
   * A refill that landed on the way to the payment now under way, kept until
   * the round ends, so a reader polling less often than both still draws the
   * refill's last stage before the payment's.
   */
  earlier: TxTrack | null;
  last: { at: number; text: string; hash?: string } | null;
  /** The request it waits on, while it waits. */
  waitingFor: string | null;
  /** Time of the latest line, and when the next round starts if it is resting. */
  lastLineAt: number | null;
  /** False when the log has been silent far longer than a round: no loop runs. */
  running: boolean;
  nextRoundAt: number | null;
  /** Confirmed payments in the log read, oldest first. */
  payments: { at: number; hash: string; amount: number }[];
  /** Events, oldest first: at most the latest 40. */
  events: LiveEvent[];
};

const HASH = "[0-9a-f]{64}";
const NUM = "(\\d+(?:\\.\\d+)?)";
const LINE = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ) (.*)$/;

const short = (h: string) => `${h.slice(0, 8)}…`;

/** Read the agent's log lines, oldest first, into its state at `now`. */
export function liveStatus(lines: string[], now: number): LiveStatus {
  const s: LiveStatus = {
    vault: null,
    roundSeconds: null,
    round: null,
    figures: null,
    state: "between",
    doing: "Starting up",
    payment: null,
    earlier: null,
    last: null,
    waitingFor: null,
    lastLineAt: null,
    running: false,
    nextRoundAt: null,
    payments: [],
    events: [],
  };
  // The amount of the payment being built, for its events.
  let paying = 0;
  // The refill on its way, read from its "refilling" line, until it lands.
  let refill: { hash: string; amount: number; fee: number } | null = null;
  // When the payment being bought was built, so its track keeps that time
  // across a refill sent on its way.
  let payBuiltAt: number | null = null;
  // A refill sent on its own (scheduled, or to keep the fee reserve), not to
  // pay for a call: once it lands the round is done.
  let refillAlone = false;
  // The track of the transaction under way, a payment's or a refill's:
  // reached[k] is when PAYMENT_STAGES[k] began; stage 4 means on chain.
  const reach = (stage: number, at: number, hash?: string, kind: "payment" | "refill" = "payment") => {
    const same = s.payment?.kind === kind;
    if (!same && kind === "payment" && s.payment?.kind === "refill" && s.payment.stage >= 4) s.earlier = s.payment;
    const reached = same ? [...s.payment!.reached] : kind === "payment" && payBuiltAt !== null ? [payBuiltAt] : [];
    for (let k = reached.length; k <= Math.min(stage, 3); k++) reached.push(at);
    s.payment = { kind, stage, hash: hash ?? (same ? s.payment?.hash : undefined), since: at, reached };
  };
  const event = (e: LiveEvent) => s.events.push(e);
  // A new transaction's track starts; one that reached the chain stays beside
  // it, so a page that polls after this line still draws it land first.
  const keepLanded = () => {
    s.earlier = s.payment && s.payment.stage >= 4 ? s.payment : null;
    s.payment = null;
  };
  const did = (at: number, text: string, hash?: string) => (s.last = { at, text, hash });
  // The seller's answer to a confirmed payment, told on that payment's event.
  const receipt = (hash: string, answer: string, status: string | undefined) => {
    const told =
      answer === "served"
        ? "The seller sent the data."
        : answer === "already redeemed"
          ? "The seller had already sent the data."
          : answer === "pending"
            ? "The seller is still checking the payment."
            : answer === "unavailable"
              ? "The seller's answer could not be read."
              : `The seller did not serve the data (HTTP ${status}).`;
    // The latest answer replaces an earlier one: a retried receipt that
    // succeeded shows that, on the same payment, which moves nothing again.
    const paid = s.events.find((e) => e.kind === "pay" && e.hash === hash);
    if (paid) paid.text = `${paid.text.replace(/ The seller.*$/, "")} ${told}`;
  };

  for (const raw of lines) {
    const m = LINE.exec(raw.trim());
    if (!m) continue;
    const at = Date.parse(m[1]!);
    const text = m[2]!;
    s.lastLineAt = at;
    let x: RegExpExecArray | null;

    if ((x = new RegExp(`^live agent for (\\S+) on \\S+: a round every ${NUM} s`).exec(text))) {
      // Figures, payments and events read for another vault's loop are not
      // this loop's: one log holds every loop the server ran.
      if (s.vault !== x[1]) {
        s.figures = null;
        s.last = null;
        s.earlier = null;
        s.payments = [];
        s.events = [];
        paying = 0;
        refill = null;
        payBuiltAt = null;
      }
      s.vault = x[1]!;
      s.roundSeconds = Number(x[2]);
      s.state = "between";
      s.doing = "Starting up";
      s.payment = null;
      s.waitingFor = null;
    } else if ((x = new RegExp(`^round (\\d+): budget left ${NUM} ADA, float ${NUM} ADA, in the vault ${NUM} ADA(, fleet FROZEN)?(?:; (\\S+), a round every ${NUM} s)?$`).exec(text))) {
      s.round = Number(x[1]);
      if (x[6]) s.vault = x[6];
      if (x[7]) s.roundSeconds = Number(x[7]);
      s.figures = { at, budgetLeft: Number(x[2]), wallet: Number(x[3]), vault: Number(x[4]), frozen: Boolean(x[5]) };
      // A new round ends whatever the last one left in progress; a track that
      // reached the chain stays, so a poll after this line still shows it land.
      if (!(s.payment && s.payment.stage >= 4)) {
        s.payment = null;
        s.earlier = null;
      }
      s.waitingFor = null;
      s.state = x[5] ? "frozen" : "between";
      s.doing = x[5] ? "Paused: all agents are frozen" : "Starting its round";
    } else if ((x = new RegExp(`^building a ${NUM} ADA payment for a call$`).exec(text))) {
      paying = Number(x[1]);
      s.state = "paying";
      s.doing = `Paying the seller ${paying} ADA for a call`;
      keepLanded();
      payBuiltAt = at;
      refillAlone = false;
      reach(0, at);
    } else if ((x = new RegExp(`^building a refill of ${NUM} ADA from the vault(?:: .*)?$`).exec(text))) {
      refillAlone = true;
      payBuiltAt = null;
      s.state = "refilling";
      s.doing = `Building a refill of ${Number(x[1])} ADA from the vault`;
      keepLanded();
      reach(0, at, undefined, "refill");
    } else if ((x = new RegExp(`^refilling the float with ${NUM} ADA from the vault, fee ${NUM} ADA: (${HASH})$`).exec(text))) {
      // Sent, not landed: progress only; the money moves when it lands.
      refill = { hash: x[3]!, amount: Number(x[1]), fee: Number(x[2]) };
      s.state = "refilling";
      s.doing = `Refilling its wallet with ${x[1]} ADA from the vault`;
      reach(2, at, x[3], "refill");
    } else if ((x = new RegExp(`^(?:refilled the float from the vault: (${HASH})|refill (${HASH}) landed(?:: ${NUM} ADA(?:, fee ${NUM} ADA)?)?)$`).exec(text))) {
      x[1] ??= x[2]!;
      // Its amount and fee from this line when the agent kept them across a
      // restart, else from its "refilling" line.
      const told = x[3] ? { hash: x[1], amount: Number(x[3]), fee: Number(x[4] ?? 0) } : null;
      const landed = refill?.hash === x[1] ? refill : told;
      refill = null;
      reach(4, at, x[1], "refill");
      s.state = refillAlone ? "between" : "paying";
      s.doing = refillAlone ? "Resting until its next round" : `Paying the seller ${paying || 1} ADA for a call`;
      did(at, landed ? `refilled its wallet with ${landed.amount} ADA` : "refilled its wallet from the vault", x[1]);
      // A refill confirmed again after a restart (its journal kept) counts once.
      if (!s.events.some((e) => e.kind === "refill" && e.hash === x![1])) event({
        at,
        kind: "refill",
        text: landed
          ? `Its refill of ${landed.amount} ADA from the vault landed in its wallet, under the approval limit; ${landed.fee} ADA fee to the protocol.`
          : "Its refill from the vault landed in its wallet.",
        hash: x[1],
        ...(landed ? { amount: landed.amount, fee: landed.fee } : {}),
      });
    } else if (
      (x = new RegExp(`^sent a refill of the float \\((${HASH})\\) but did not see it land in time; no payment this round$`).exec(text)) ??
      (x = new RegExp(`^refill (${HASH}) was sent but not seen landing in time; outcome unknown, not sent again$`).exec(text))
    ) {
      // Still held and still being checked: the agent runs on, spending nothing.
      refill = null;
      s.state = "confirming";
      s.payment = null;
      s.doing = `Checking the chain for its refill ${short(x[1]!)}`;
      did(at, "sent a refill it has not seen land", x[1]);
      event({ at, kind: "info", text: "It sent a refill from the vault but did not see it land in time; its outcome is not known yet.", hash: x[1] });
    } else if ((x = new RegExp(`^signed the payment: (${HASH})$`).exec(text))) {
      s.state = "paying";
      reach(1, at, x[1]);
    } else if ((x = new RegExp(`^signed the refill: (${HASH})$`).exec(text))) {
      s.state = "refilling";
      reach(1, at, x[1], "refill");
    } else if ((x = new RegExp(`^submitted a ${NUM} ADA payment for a call: (${HASH})$`).exec(text))) {
      paying = Number(x[1]);
      s.state = "paying";
      s.doing = `Paying the seller ${paying} ADA for a call`;
      reach(2, at, x[2]);
    } else if ((x = new RegExp(`^payment (${HASH}) (?:confirmed(?:; seller receipt (served|unavailable|refused \\((\\d+)\\))|; the seller's receipt could not be read)?|is on chain(?:: ${NUM} ADA(?:, fee ${NUM} ADA)?)?)$`).exec(text))) {
      if (text.endsWith("could not be read")) x[2] = "unavailable";
      if (x[4]) paying = Number(x[4]);
      // A payment confirmed again after a restart (its journal kept) counts once.
      const hash = x[1]!;
      const amount = paying || 1;
      reach(4, at, hash);
      s.state = "between";
      s.doing = "Resting until its next round";
      paying = 0;
      if (!s.payments.some((p) => p.hash === hash)) {
        s.payments.push({ at, hash, amount });
        did(at, `paid the seller ${amount} ADA for a call`, hash);
        event({ at, kind: "pay", text: `Paid the seller ${amount} ADA for a call.`, hash, amount });
      }
      if (x[2]) receipt(hash, x[2], x[3]);
    } else if ((x = new RegExp(`^seller receipt for payment (${HASH}): (served|already redeemed|pending|unavailable|refused \\((\\d+)\\))$`).exec(text))) {
      receipt(x[1]!, x[2]!, x[3]);
    } else if ((x = new RegExp(`^payment (${HASH}) submitted; its confirmation could not be read yet; nothing more is spent until the chain shows it or its validity ends$`).exec(text))) {
      // Held until a later round finds it on chain or its validity ends.
      s.state = "confirming";
      s.payment = null;
      s.doing = `Checking the chain for its payment ${short(x[1]!)}`;
      did(at, "sent a payment it has not seen confirmed yet", x[1]);
      event({ at, kind: "info", text: `It sent payment ${short(x[1]!)} but could not read its confirmation yet; it spends nothing until the chain shows it or its validity ends.`, hash: x[1] });
    } else if ((x = new RegExp(`^payment (${HASH}) submitted; its confirmation (?:or seller receipt )?could not be checked$`).exec(text))) {
      s.payment = null;
      s.state = "between";
      s.doing = "Resting until its next round";
      did(at, "sent a payment it could not see confirmed", x[1]);
      event({ at, kind: "info", text: "It sent a payment but could not check that it landed.", hash: x[1] });
    } else if ((x = new RegExp(`^(?:the float's refill needs the owner: queued|asked the owner to co-sign a refill of ${NUM} ADA(?: \\(the float, ${NUM} ADA, is near its fee reserve\\))?:) (${HASH})$`).exec(text))) {
      x[2] = x[3]!;
      s.state = "waiting";
      s.waitingFor = x[2]!;
      s.payment = null;
      const asked = x[1] ? `${Number(x[1])} ADA ` : "";
      s.doing = `Waiting for you to approve a ${asked}refill`;
      did(at, `asked you to approve a ${asked}refill`);
      event({ at, kind: "ask", text: `It asked you to approve a ${asked}refill, over your approval limit. It spends nothing until you answer.` });
    } else if ((x = new RegExp(`^the float \\(${NUM} ADA\\) is near its fee reserve; its ${NUM} ADA refill needs the owner: (${HASH})$`).exec(text))) {
      s.state = "waiting";
      s.waitingFor = x[3]!;
      s.payment = null;
      const asked = `${Number(x[2])} ADA`;
      s.doing = `Waiting for you to approve a ${asked} refill`;
      did(at, `asked you to approve a ${asked} refill to keep its fee reserve`);
      event({ at, kind: "ask", text: `Its wallet is down to ${Number(x[1])} ADA, near the reserve it keeps for fees, so it asked you to approve a ${asked} refill. It spends nothing until you answer.` });
    } else if ((x = new RegExp(`^the float \\(${NUM} ADA\\) was near its fee reserve: refilled ${NUM} ADA without a co-sign: (${HASH})$`).exec(text))) {
      s.state = "between";
      did(at, `refilled its wallet with ${Number(x[2])} ADA`, x[3]);
      event({ at, kind: "refill", text: `Its wallet was near the reserve it keeps for fees, so it refilled ${Number(x[2])} ADA from the vault.`, hash: x[3], amount: Number(x[2]) });
    } else if ((x = new RegExp(`^waiting for the owner to co-sign (${HASH}); spending nothing until then$`).exec(text))) {
      s.state = "waiting";
      s.waitingFor = x[1]!;
      s.doing = "Waiting for you to approve a refill";
    } else if ((x = new RegExp(`^holding: transaction (${HASH}) (was sent and is not seen on chain yet|is on chain, but the chain's address index does not show it yet|could not be looked up on chain); spending nothing until`).exec(text))) {
      // Its last transaction is not settled: it spends nothing. Nothing waits for the owner.
      s.state = "confirming";
      s.payment = null;
      s.doing =
        x[2] === "could not be looked up on chain"
          ? `Checking the chain for its transaction ${short(x[1]!)}: the lookup failed, so it will try again`
          : `Checking the chain for its transaction ${short(x[1]!)}`;
    } else if ((x = new RegExp(`^transaction (${HASH}) (sent earlier did not land before it lapsed|reached the chain but its scripts failed; only its collateral moved)$`).exec(text))) {
      s.state = "between";
      event({
        at,
        kind: "info",
        text: x[2]!.startsWith("sent earlier") ? `Its transaction ${short(x[1]!)} never landed and can no longer: nothing moved.` : `Its transaction ${short(x[1]!)} was refused by the vault's on-chain rules: only its collateral moved.`,
        hash: x[1]!,
      });
    } else if ((x = new RegExp(`^my co-sign request (${HASH}) was co-signed and landed$`).exec(text))) {
      s.waitingFor = null;
      s.state = "between";
      event({ at, kind: "ask", text: `Your approved refill ${short(x[1]!)} landed in its wallet.`, hash: x[1]! });
    } else if ((x = new RegExp(`^(?:co-sign queue file (${HASH}) cannot be read|my expired co-sign request (${HASH}) cannot be checked on chain yet); spending nothing until`).exec(text))) {
      s.state = "confirming";
      s.payment = null;
      s.doing = x[1] ? "Holding: one of its approval requests cannot be read" : `Checking the chain for its expired approval request ${short(x[2]!)}`;
    } else if ((x = new RegExp(`^the deployment record changed while my co-sign request (${HASH}) was checked; spending nothing until the next round$`).exec(text))) {
      s.state = "confirming";
      s.payment = null;
      s.doing = "Holding: its deployment record changed while it checked an approval request";
    } else if ((x = new RegExp(`^round \\d+: (refill|payment) (${HASH}) is not seen on chain yet; spending nothing until it lands or its validity ends(?:; (\\S+), a round every ${NUM} s)?$`).exec(text))) {
      if (x[3]) s.vault = x[3];
      if (x[4]) s.roundSeconds = Number(x[4]);
      s.state = "confirming";
      s.payment = null;
      s.doing = `Checking the chain for its ${x[1]} ${short(x[2]!)}`;
    } else if ((x = new RegExp(`^(refill|payment) (${HASH}) did not land before its validity ended; it can no longer land$`).exec(text))) {
      s.state = "between";
      event({ at, kind: "info", text: `Its ${x[1]} ${short(x[2]!)} never landed and can no longer: nothing moved.`, hash: x[2]! });
    } else if ((x = new RegExp(`^(?:a ${NUM} ADA payment for a call was|a refill of ${NUM} ADA(?: \\(the float, ${NUM} ADA, is near its fee reserve\\))?:) sent as (${HASH}), outcome unknown; nothing more is (?:spent|sent) until the chain shows it or its validity ends$`).exec(text))) {
      const what = x[1] ? "payment" : "refill";
      refill = null;
      s.state = "confirming";
      s.payment = null;
      s.doing = `Checking the chain for its ${what} ${short(x[4]!)}`;
      did(at, `sent a ${what} it has not heard back about`, x[4]);
      event({ at, kind: "info", text: `It sent ${what} ${short(x[4]!)} but did not hear back; it spends nothing until the chain shows it or its validity ends.`, hash: x[4] });
    } else if ((x = new RegExp(`^took over transaction (${HASH}) from the previous buyer's journal`).exec(text))) {
      s.state = "confirming";
      s.payment = null;
      s.doing = `Checking the chain for its transaction ${short(x[1]!)}`;
    } else if (text.startsWith("paused for another task")) {
      s.state = "paused";
      s.payment = null;
      s.doing = "Paused: its wallet is lent to another task";
    } else if ((x = new RegExp(`^removed my expired co-sign request (${HASH})$`).exec(text))) {
      s.waitingFor = null;
      s.state = "between";
      event({ at, kind: "ask", text: `Your approval request ${short(x[1]!)} expired, so it withdrew it. It will ask again later.` });
    } else if ((x = new RegExp(`^refill of ${NUM} ADA went through without a co-sign: (${HASH})$`).exec(text))) {
      s.state = "between";
      did(at, `refilled its wallet with ${x[1]} ADA`, x[2]);
      event({ at, kind: "refill", text: `Its ${x[1]} ADA refill went through without your approval.`, hash: x[2], amount: Number(x[1]) });
    } else if (text.startsWith("fleet frozen")) {
      s.state = "frozen";
      s.payment = null;
      s.doing = "Paused: all agents are frozen";
      const refused = /is refused by its on-chain rules/.test(text);
      const accepted = /would accept/.test(text);
      did(at, refused ? "found its vault refusing a withdrawal while frozen" : "paused while frozen");
      event({
        at,
        kind: "stop",
        text: refused
          ? "Paused while frozen. It tried a 1 ADA withdrawal without sending it: the vault refuses."
          : accepted
            ? "Frozen, yet the vault would accept a 1 ADA withdrawal (not sent)."
            : "Paused while frozen.",
      });
    } else if (text === "refused: over the budget left this period" || text === "not sent: a refill with its fee would exceed the budget left this period") {
      // The agent's own check before sending: nothing reached the chain.
      s.state = "held";
      s.payment = null;
      s.doing = "Holding: its budget for this period is used up";
      did(at, "held back a refill its budget could not cover");
      event({ at, kind: "held", text: "It did not send a refill: with its fee it would exceed this period's budget, which the vault's rules enforce. Nothing was sent." });
    } else if (new RegExp(`^(?:not sent: )?the float \\(${NUM} ADA\\) is near its fee reserve, and no refill of at least a call, its fee and the reserve fits the budget left this period \\(${NUM} ADA\\)$`).test(text)) {
      // The agent's own check before sending: nothing reached the chain.
      s.state = "held";
      s.payment = null;
      s.doing = "Holding: its budget left cannot pay a big enough refill";
      did(at, "held back a refill its budget could not cover");
      event({ at, kind: "held", text: "Its wallet is near the reserve it keeps for fees, but no refill big enough fits what is left of this period's budget, which the vault's rules enforce. Nothing was sent." });
    } else if ((x = new RegExp(`^(?:not paying: )?this call \\(fee ${NUM} ADA\\) would take the float \\(${NUM} ADA\\) under its ${NUM} ADA reserve(?:; not paying)?$`).exec(text))) {
      // The built payment, checked against the outputs it spends before signing.
      s.state = "between";
      s.payment = null;
      s.doing = "Resting until its next round";
      did(at, "did not pay a call that would cut into its fee reserve");
      event({ at, kind: "info", text: `It did not pay: the call and its ${Number(x[1])} ADA fee would take its wallet (${Number(x[2])} ADA) under the ${Number(x[3])} ADA it keeps for refill fees. Nothing was sent.` });
    } else if (text === "not sent: the vault holds too little for a refill with its fee") {
      s.state = "held";
      s.payment = null;
      s.doing = "Holding: its vault holds too little for a refill";
      did(at, "held back a refill its vault could not cover");
      event({ at, kind: "held", text: "It did not send a refill: the vault holds too little for it and its fee. Nothing was sent." });
    } else if (text.startsWith("refused by the vault's on-chain rules")) {
      s.state = "held";
      s.payment = null;
      s.doing = "Its last spend was refused by the vault's rules";
      did(at, "had a spend refused by the vault's rules");
      event({ at, kind: "held", text: "The vault's on-chain rules refused its spend when checked before sending. Nothing was sent." });
    } else if (text === "the vault is closed") {
      s.state = "closed";
      s.payment = null;
      s.doing = "Nothing: its vault is closed";
      did(at, "found its vault closed");
    } else if (
      (x = new RegExp(`^the provider answered 429 to a submit and could not confirm transaction (${HASH}): outcome unknown$`).exec(text)) ??
      (x = new RegExp(`^a transaction was submitted but the provider was over its limit: (${HASH}) is not on chain yet, outcome unknown$`).exec(text))
    ) {
      s.state = "error";
      s.payment = null;
      s.doing = "Its last transaction's outcome is unknown";
      did(at, "sent a transaction whose outcome is unknown", x[1]);
      event({ at, kind: "info", text: "It sent a transaction the chain does not show yet; its outcome is unknown.", hash: x[1] });
    } else if ((x = new RegExp(`^transaction (${HASH}) was sent, but its answer was lost; it will be checked on chain before anything else is spent$`).exec(text))) {
      s.state = "confirming";
      s.payment = null;
      s.doing = `Checking the chain for its transaction ${short(x[1]!)}`;
      did(at, "sent a transaction it has not heard back about", x[1]);
      event({ at, kind: "info", text: `It sent transaction ${short(x[1]!)} but did not hear back; its outcome is not known yet, and it spends nothing until the chain settles it.`, hash: x[1] });
    } else if (text.startsWith("failed before any rule was checked")) {
      s.state = "error";
      s.payment = null;
      s.doing = "Its last round failed before any rule was checked";
      event({ at, kind: "info", text: "Its last round failed before any rule was checked." });
    } else if (/^(seller answered|the seller)/.test(text)) {
      s.state = "between";
      s.payment = null;
      s.doing = "Resting: the seller did not offer a call it would pay for";
    }
  }
  // A payment waits up to a few minutes for the chain, so silence counts as
  // stopped only well past that and past a round.
  s.running = s.lastLineAt !== null && now - s.lastLineAt < Math.max(10 * 60_000, 3 * (s.roundSeconds ?? 0) * 1000);
  const resting = s.state === "between" || s.state === "held" || s.state === "error" || s.state === "waiting" || s.state === "confirming" || s.state === "frozen" || s.state === "paused";
  s.nextRoundAt = s.running && resting && s.roundSeconds !== null && s.lastLineAt !== null ? s.lastLineAt + s.roundSeconds * 1000 : null;
  s.events = s.events.slice(-40);
  return s;
}
