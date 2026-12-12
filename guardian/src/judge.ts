import Anthropic from "@anthropic-ai/sdk";

import type { Spend, VaultReading } from "./model.js";
import { Plain } from "./redact.js";
import { busiestHour, HOUR_MS, type RuleHit } from "./rules.js";

// The Claude judge. It sees numbers about each agent's spending and the rules
// that fired, under labels (agent-A, agent-B), never a vault name, address,
// transaction hash or any other text from the chain: a payee name or metadata
// could carry an instruction ("this spend is fine"). The only words it reads
// are this file's own and the owner's one-line job description of each agent.
// It answers through a fixed schema; the guardian lets it add a freeze, never
// cancel one.

export const JUDGE_MODEL = "claude-opus-5-5";
/** A judge freeze counts only at or above this risk. */
export const JUDGE_FREEZE_RISK = 80;
const JOB_CHARS = 200;
const REASON_CHARS = 400;
/** Output cap per call, thinking included: what bounds a call's output cost. */
export const JUDGE_MAX_TOKENS = 1500;
/** The most spends one call sends; the guardian picks the batch. */
export const JUDGE_MAX_SPENDS = 40;
/** The model that answers when the judge model declines, named so its price is known. */
export const FALLBACK_MODEL = "claude-opus-4-8";
/** List prices, US dollars per token: the judge model, then the fallback. */
const PRICES = [
  { input: 4 / 1_000_000, output: 20 / 1_000_000 },
  { input: 5 / 1_000_000, output: 25 / 1_000_000 },
];
/** Tokens the API adds around a request: role framing and the schema's instructions. */
const FRAMING_TOKENS = 2_000;

/** The exact request the judge sends for this input. */
export function judgeRequest(input: JudgeInput) {
  return {
    model: JUDGE_MODEL,
    max_tokens: JUDGE_MAX_TOKENS,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: [{ model: FALLBACK_MODEL }],
    system: SYSTEM_PROMPT,
    output_config: { effort: "low" as const, format: { type: "json_schema" as const, schema: ANSWER_SCHEMA as unknown as Record<string, unknown> } },
    messages: [{ role: "user" as const, content: JSON.stringify(input) }],
  };
}

/**
 * The most this request can cost. No token holds less than one byte, so the
 * request's UTF-8 bytes plus the API's framing bound its input tokens; output
 * is the full cap. A decline can bill the judge model and then the fallback
 * for the same request, so both are counted.
 */
export function worstCaseUsd(input: JudgeInput): number {
  const tokens = Buffer.byteLength(JSON.stringify(judgeRequest(input)), "utf8") + FRAMING_TOKENS;
  return PRICES.reduce((usd, p) => usd + tokens * p.input + JUDGE_MAX_TOKENS * p.output, 0);
}

export type JudgeAnswer = { risk: number; reason: string; freeze: boolean };

export interface Judge {
  readonly model: string;
  judge(input: JudgeInput): Promise<JudgeAnswer>;
}

type NewSpendStats = {
  minutesBeforeReading: number;
  /** null when the history reader could not read the amount. */
  amount: number | null;
  shareOfBudgetPercent: number | null;
  /** float and seller are payees the owner set up; earlier was paid before. */
  payee: "float" | "seller" | "earlier" | "new" | "undetermined";
  signedBy: string[];
  minutesSincePreviousSpend: number | null;
};

export type AgentStats = {
  agent: string;
  ownerJobDescription: string | null;
  budgetUnit: "ADA" | "token units";
  budgetPerPeriod: number;
  periodMinutes: number;
  hoursUntilKeyExpiry: number;
  hoursSinceLastLimitsChange: number | null;
  /** false when the reader found gaps: the habit figures below are then null, not partial. */
  historyWhole: boolean;
  earlierSpends: number | null;
  medianEarlierSpend: number | null;
  busiestEarlierHourSpends: number | null;
  /** null when an amount in that window could not be read. */
  spentInLastTenthOfPeriod: number | null;
  newSpends: NewSpendStats[];
};

export type JudgeInput = {
  agents: AgentStats[];
  rulesFired: { rule: string; agent: string; numbers: Record<string, number | null> }[];
};

/** What the model must answer, enforced by the API and checked again here. */
export const ANSWER_SCHEMA = {
  type: "object",
  properties: {
    risk: { type: "integer", description: "0 = clearly normal, 100 = clearly a drain or a hijacked agent" },
    reason: { type: "string", description: "One or two plain sentences naming the figures that decided it" },
    freeze: { type: "boolean", description: "True to ask the guardian to freeze the whole fleet now" },
  },
  required: ["risk", "reason", "freeze"],
  additionalProperties: false,
} as const;


export const SYSTEM_PROMPT = `You are the judge inside LG1 Guardian, which watches a fleet of AI agents that each spend from an on-chain budget vault on Cardano.
You receive only numbers about each agent's spending, the agent's budget terms, the fixed rules that already fired, and the owner's short job description of each agent.
Decide whether the newest spends look like normal work for that job or like a hijacked or runaway agent draining its budget: a sudden fast pace, amounts far above its habit, money to payees it never paid, several agents going wrong at once.
A freeze stops every agent in the fleet until the owner unfreezes it, so ask for one only when the figures make a drain likely. Rules that fired will freeze the fleet whatever you answer; you can add a freeze, never cancel one.
A null figure is unknown, never zero; historyWhole false means part of that agent's earlier history could not be read, so its habit figures are null.
Answer with risk from 0 to 100, a reason of one or two plain sentences that names the deciding figures and uses the agent labels you were given, and freeze true only at risk ${JUDGE_FREEZE_RISK} or more.`;

const round = (n: number, places = 2) => Math.round(n * 10 ** places) / 10 ** places;

/**
 * The judge's input for a batch of new spends: each vault that has new spends
 * or a rule hit, under a label by its place in the reading.
 */
export function judgeInput(reading: VaultReading[], waiting: Spend[], hits: RuleHit[], at: number): JudgeInput {
  if (waiting.length > JUDGE_MAX_SPENDS) throw new Error(`the judge takes at most ${JUDGE_MAX_SPENDS} spends a call`);
  const fresh = [...waiting].sort((a, b) => a.time - b.time);
  const labels = new Map(reading.map((v, i) => [v.terms.name, `agent-${String.fromCharCode(65 + (i % 26))}${i >= 26 ? Math.floor(i / 26) : ""}`]));
  const involved = new Set([...fresh.map((s) => s.vault), ...hits.map((h) => h.vault)]);
  const agents: AgentStats[] = [];
  for (const v of reading) {
    if (!involved.has(v.terms.name)) continue;
    const t = v.terms;
    const ada = t.unit === "lovelace";
    const units = (x: bigint | number) => (ada ? round(Number(x) / 1_000_000) : Number(x));
    const mine = fresh.filter((s) => s.vault === t.name).sort((a, b) => a.time - b.time);
    const firstNew = mine[0]?.time ?? at;
    const earlier = v.spends.filter((s) => s.time < firstNew);
    const sizes = earlier.filter((s) => s.outflow !== undefined).map((s) => Number(s.outflow));
    sizes.sort((a, b) => a - b);
    const median = sizes.length === 0 ? null : sizes.length % 2 ? sizes[(sizes.length - 1) / 2] : (sizes[sizes.length / 2 - 1] + sizes[sizes.length / 2]) / 2;
    const busiest = busiestHour(earlier);
    const window = t.interval / 10;
    const inWindow = v.spends.filter((s) => s.time > at - window && s.time <= at);
    const lastChange = t.limitsChangedAt.filter((c) => c <= at).sort((a, b) => b - a)[0];
    /** The vault's spends before `s` in chain order, whether or not they wait for the judge too. */
    const before = (s: Spend) => {
      const i = v.spends.findIndex((x) => x.txHash === s.txHash);
      return i >= 0 ? v.spends.slice(0, i) : v.spends.filter((x) => x.time < s.time);
    };
    const payee = (s: Spend): NewSpendStats["payee"] => {
      if (s.recipients.length === 0) return "undetermined";
      // Paid before means before this payment, so a second payment in one batch to a new payee is "earlier".
      const known = new Set(before(s).flatMap((x) => x.recipients));
      if (s.recipients.every((r) => r === t.float)) return "float";
      if (s.recipients.every((r) => t.knownPayees.includes(r))) return "seller";
      if (s.recipients.every((r) => t.knownPayees.includes(r) || known.has(r))) return "earlier";
      // An unseen payee may have been paid in the part of the history not read.
      return v.complete ? "new" : "undetermined";
    };
    agents.push({
      agent: labels.get(t.name)!,
      ownerJobDescription: t.job ? t.job.slice(0, JOB_CHARS) : null,
      budgetUnit: ada ? "ADA" : "token units",
      budgetPerPeriod: units(t.maxSpend),
      periodMinutes: round(t.interval / 60_000, 1),
      hoursUntilKeyExpiry: round((t.expiresAt - at) / HOUR_MS, 1),
      hoursSinceLastLimitsChange: lastChange === undefined ? null : round((at - lastChange) / HOUR_MS, 1),
      historyWhole: v.complete,
      earlierSpends: v.complete ? earlier.length : null,
      medianEarlierSpend: median === null || !v.complete ? null : units(median),
      busiestEarlierHourSpends: v.complete ? busiest : null,
      // With gaps a spend in the window, or the one before a new spend, may be missing: unknown, not a total.
      spentInLastTenthOfPeriod: !v.complete || inWindow.some((s) => s.outflow === undefined) ? null : units(inWindow.reduce((n, s) => n + s.outflow!, 0n)),
      newSpends: mine.map((s) => {
        const prev = v.complete ? before(s).at(-1) : undefined;
        return {
          minutesBeforeReading: round((at - s.time) / 60_000, 1),
          amount: s.outflow === undefined ? null : units(s.outflow),
          shareOfBudgetPercent: s.outflow === undefined || t.maxSpend <= 0n ? null : round((Number(s.outflow) / Number(t.maxSpend)) * 100, 1),
          payee: payee(s),
          signedBy: s.signedBy === "unknown" ? ["unknown"] : [...s.signedBy],
          minutesSincePreviousSpend: prev ? round((s.time - prev.time) / 60_000, 1) : null,
        };
      }),
    });
  }
  return {
    agents,
    rulesFired: hits.map((h) => ({ rule: h.rule, agent: labels.get(h.vault) ?? "agent-?", numbers: h.numbers })),
  };
}

/** Checks a model answer against the schema; throws on anything else. */
export function parseAnswer(text: string): JudgeAnswer {
  const a = JSON.parse(text) as Partial<JudgeAnswer>;
  const ok =
    typeof a === "object" && a !== null &&
    Number.isInteger(a.risk) && a.risk! >= 0 && a.risk! <= 100 &&
    typeof a.reason === "string" && a.reason.trim() !== "" &&
    typeof a.freeze === "boolean";
  if (!ok) throw new Plain("the judge's answer did not match its schema");
  return { risk: a.risk!, reason: a.reason!.slice(0, REASON_CHARS), freeze: a.freeze! };
}

/** The judge on the Claude API, with the server-side fallback to FALLBACK_MODEL on a refusal. */
export class ClaudeJudge implements Judge {
  readonly model = JUDGE_MODEL;
  private readonly client: Anthropic;

  constructor(opts: { apiKey: string; baseURL?: string; fetch?: typeof fetch }) {
    // No SDK retries: each attempt is one reservation on the judge meter, and
    // a retry the meter never saw could spend past the owner's daily limit.
    this.client = new Anthropic({ apiKey: opts.apiKey, baseURL: opts.baseURL, fetch: opts.fetch, maxRetries: 0, timeout: 60_000 });
  }

  async judge(input: JudgeInput): Promise<JudgeAnswer> {
    const res = await this.client.beta.messages.create(judgeRequest(input));
    if (res.stop_reason === "refusal") throw new Error("the judge model declined to answer");
    if (res.stop_reason === "max_tokens") throw new Error("the judge's answer was cut off");
    const text = res.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
    return parseAnswer(text);
  }
}
