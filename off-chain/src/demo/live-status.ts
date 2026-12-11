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
  /** The fleet is frozen: it buys nothing. */
  | "frozen"
  /** The vault refused a spend: the budget or another rule held. */
  | "held"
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

export type LiveStatus = {
  vault: string | null;
  roundSeconds: number | null;
  round: number | null;
  /** The figures the agent read at the start of its latest round. */
  figures: { at: number; budgetLeft: number; wallet: number; vault: number; frozen: boolean } | null;
  state: LiveState;
  doing: string;
  /** The payment in progress: the index in PAYMENT_STAGES now under way, and its hash once signed. */
  payment: { stage: number; hash?: string; since: number } | null;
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
  let refillHash: string | undefined;
  const event = (e: LiveEvent) => s.events.push(e);
  const did = (at: number, text: string, hash?: string) => (s.last = { at, text, hash });

  for (const raw of lines) {
    const m = LINE.exec(raw.trim());
    if (!m) continue;
    const at = Date.parse(m[1]!);
    const text = m[2]!;
    s.lastLineAt = at;
    let x: RegExpExecArray | null;

    if ((x = new RegExp(`^live agent for (\\S+) on \\S+: a round every ${NUM} s`).exec(text))) {
      s.vault = x[1]!;
      s.roundSeconds = Number(x[2]);
      s.state = "between";
      s.doing = "Starting up";
      s.payment = null;
      s.waitingFor = null;
    } else if ((x = new RegExp(`^round (\\d+): budget left ${NUM} ADA, float ${NUM} ADA, in the vault ${NUM} ADA(, fleet FROZEN)?$`).exec(text))) {
      s.round = Number(x[1]);
      s.figures = { at, budgetLeft: Number(x[2]), wallet: Number(x[3]), vault: Number(x[4]), frozen: Boolean(x[5]) };
      // A new round ends whatever the last one left in progress.
      s.payment = null;
      s.waitingFor = null;
      s.state = x[5] ? "frozen" : "between";
      s.doing = x[5] ? "Paused: all agents are frozen" : "Starting its round";
    } else if ((x = new RegExp(`^building a ${NUM} ADA payment for a call$`).exec(text))) {
      paying = Number(x[1]);
      s.state = "paying";
      s.doing = `Paying the seller ${paying} ADA for a call`;
      s.payment = { stage: 0, since: at };
    } else if ((x = new RegExp(`^refilling the float with ${NUM} ADA from the vault, fee ${NUM} ADA: (${HASH})$`).exec(text))) {
      refillHash = x[3]!;
      s.state = "refilling";
      s.doing = `Refilling its wallet with ${x[1]} ADA from the vault`;
      event({ at, kind: "refill", text: `It sent a refill of ${x[1]} ADA from the vault to its wallet, under the approval limit; ${x[2]} ADA fee to the protocol.`, hash: x[3], amount: Number(x[1]), fee: Number(x[2]) });
    } else if ((x = new RegExp(`^refilled the float from the vault: (${HASH})$`).exec(text))) {
      s.state = "paying";
      s.doing = `Paying the seller ${paying || 1} ADA for a call`;
      did(at, "refilled its wallet from the vault", x[1]);
      if (x[1] !== refillHash) event({ at, kind: "refill", text: "Its refill from the vault landed.", hash: x[1] });
    } else if ((x = new RegExp(`^signed the payment: (${HASH})$`).exec(text))) {
      s.state = "paying";
      s.payment = { stage: 1, hash: x[1], since: at };
    } else if ((x = new RegExp(`^submitted a ${NUM} ADA payment for a call: (${HASH})$`).exec(text))) {
      paying = Number(x[1]);
      s.state = "paying";
      s.doing = `Paying the seller ${paying} ADA for a call`;
      s.payment = { stage: 2, hash: x[2], since: at };
    } else if ((x = new RegExp(`^payment (${HASH}) confirmed; seller receipt (served|refused \\((\\d+)\\))$`).exec(text))) {
      const amount = paying || 1;
      s.payments.push({ at, hash: x[1]!, amount });
      s.payment = { stage: 4, hash: x[1], since: at };
      s.state = "between";
      s.doing = "Resting until its next round";
      did(at, `paid the seller ${amount} ADA for a call`, x[1]);
      event({
        at,
        kind: "pay",
        text: `Paid the seller ${amount} ADA for a call. ${x[2] === "served" ? "The seller sent the data." : `The seller did not serve the data (HTTP ${x[3]}).`}`,
        hash: x[1],
        amount,
      });
      paying = 0;
    } else if ((x = new RegExp(`^payment (${HASH}) submitted; its confirmation or seller receipt could not be checked$`).exec(text))) {
      s.payment = null;
      s.state = "between";
      s.doing = "Resting until its next round";
      did(at, "sent a payment it could not see confirmed", x[1]);
      event({ at, kind: "info", text: "It sent a payment but could not check that it landed.", hash: x[1] });
    } else if ((x = new RegExp(`^(?:the float's refill needs the owner: queued|asked the owner to co-sign a refill of ${NUM} ADA:) (${HASH})$`).exec(text))) {
      s.state = "waiting";
      s.waitingFor = x[2]!;
      s.payment = null;
      s.doing = x[1] ? `Waiting for you to approve a ${x[1]} ADA refill` : "Waiting for you to approve a refill";
      did(at, x[1] ? `asked you to approve a ${x[1]} ADA refill` : "asked you to approve a refill");
      event({ at, kind: "ask", text: `It asked you to approve a refill${x[1] ? ` of ${x[1]} ADA` : ""}, over your approval limit. It spends nothing until you answer.` });
    } else if ((x = new RegExp(`^waiting for the owner to co-sign (${HASH}); spending nothing until then$`).exec(text))) {
      s.state = "waiting";
      s.waitingFor = x[1]!;
      s.doing = "Waiting for you to approve a refill";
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
    } else if (text === "refused: over the budget left this period") {
      s.state = "held";
      s.payment = null;
      s.doing = "Stopped by its budget until the period ends";
      did(at, "was refused by its budget");
      event({ at, kind: "held", text: "The chain refused its refill: too little of this period's budget is left. The limit worked." });
    } else if (text === "refused by the vault's on-chain rules") {
      s.state = "held";
      s.payment = null;
      s.doing = "Its last spend was refused by the vault's rules";
      did(at, "was refused by the vault's rules");
      event({ at, kind: "held", text: "The vault's on-chain rules refused its spend." });
    } else if (text === "the vault is closed") {
      s.state = "closed";
      s.payment = null;
      s.doing = "Nothing: its vault is closed";
      did(at, "found its vault closed");
    } else if ((x = new RegExp(`^a transaction was submitted but the provider was over its limit: (${HASH}) is not on chain yet, outcome unknown$`).exec(text))) {
      s.state = "error";
      s.payment = null;
      s.doing = "Its last transaction's outcome is unknown";
      did(at, "sent a transaction whose outcome is unknown", x[1]);
      event({ at, kind: "info", text: "It sent a transaction the chain does not show yet; its outcome is unknown.", hash: x[1] });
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
  const resting = s.state === "between" || s.state === "held" || s.state === "error" || s.state === "waiting" || s.state === "frozen";
  s.nextRoundAt = s.running && resting && s.roundSeconds !== null && s.lastLineAt !== null ? s.lastLineAt + s.roundSeconds * 1000 : null;
  s.events = s.events.slice(-40);
  return s;
}
