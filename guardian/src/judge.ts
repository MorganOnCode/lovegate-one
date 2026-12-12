import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";

import type { Spend, VaultReading } from "./model.js";
import { HOUR_MS, type RuleHit } from "./rules.js";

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

export type JudgeAnswer = { risk: number; reason: string; freeze: boolean };

export interface Judge {
  readonly model: string;
  judge(input: JudgeInput): Promise<JudgeAnswer>;
}

type NewSpendStats = {
  minutesBeforeReading: number;
  amount: number;
  shareOfBudgetPercent: number;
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
  earlierSpends: number;
  medianEarlierSpend: number | null;
  busiestEarlierHourSpends: number;
  spentInLastTenthOfPeriod: number;
  newSpends: NewSpendStats[];
};

export type JudgeInput = {
  agents: AgentStats[];
  rulesFired: { rule: string; agent: string; numbers: Record<string, number> }[];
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

const Answer = z.object({ risk: z.number().int().min(0).max(100), reason: z.string().min(1), freeze: z.boolean() });

export const SYSTEM_PROMPT = `You are the judge inside LG1 Guardian, which watches a fleet of AI agents that each spend from an on-chain budget vault on Cardano.
You receive only numbers about each agent's spending, the agent's budget terms, the fixed rules that already fired, and the owner's short job description of each agent.
Decide whether the newest spends look like normal work for that job or like a hijacked or runaway agent draining its budget: a sudden fast pace, amounts far above its habit, money to payees it never paid, several agents going wrong at once.
A freeze stops every agent in the fleet until the owner unfreezes it, so ask for one only when the figures make a drain likely. Rules that fired will freeze the fleet whatever you answer; you can add a freeze, never cancel one.
Answer with risk from 0 to 100, a reason of one or two plain sentences that names the deciding figures and uses the agent labels you were given, and freeze true only at risk ${JUDGE_FREEZE_RISK} or more.`;

const round = (n: number, places = 2) => Math.round(n * 10 ** places) / 10 ** places;

/**
 * The judge's input for a batch of new spends: each vault that has new spends
 * or a rule hit, under a label by its place in the reading.
 */
export function judgeInput(reading: VaultReading[], fresh: Spend[], hits: RuleHit[], at: number): JudgeInput {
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
    let busiest = 0;
    for (const f of earlier) busiest = Math.max(busiest, earlier.filter((x) => x.time >= f.time && x.time < f.time + HOUR_MS).length);
    const window = t.interval / 10;
    const lastChange = t.limitsChangedAt.filter((c) => c <= at).sort((a, b) => b - a)[0];
    const known = new Set(earlier.flatMap((s) => s.recipients));
    const payee = (s: Spend): NewSpendStats["payee"] => {
      if (s.recipients.length === 0) return "undetermined";
      if (s.recipients.every((r) => r === t.float)) return "float";
      if (s.recipients.every((r) => t.knownPayees.includes(r))) return "seller";
      if (s.recipients.every((r) => t.knownPayees.includes(r) || known.has(r))) return "earlier";
      return "new";
    };
    agents.push({
      agent: labels.get(t.name)!,
      ownerJobDescription: t.job ? t.job.slice(0, JOB_CHARS) : null,
      budgetUnit: ada ? "ADA" : "token units",
      budgetPerPeriod: units(t.maxSpend),
      periodMinutes: round(t.interval / 60_000, 1),
      hoursUntilKeyExpiry: round((t.expiresAt - at) / HOUR_MS, 1),
      hoursSinceLastLimitsChange: lastChange === undefined ? null : round((at - lastChange) / HOUR_MS, 1),
      earlierSpends: earlier.length,
      medianEarlierSpend: median === null ? null : units(median),
      busiestEarlierHourSpends: busiest,
      spentInLastTenthOfPeriod: units(v.spends.filter((s) => s.time > at - window && s.time <= at).reduce((n, s) => n + Number(s.outflow ?? 0n), 0)),
      newSpends: mine.map((s, i) => {
        const prev = i > 0 ? mine[i - 1] : earlier[earlier.length - 1];
        return {
          minutesBeforeReading: round((at - s.time) / 60_000, 1),
          amount: s.outflow === undefined ? 0 : units(s.outflow),
          shareOfBudgetPercent: s.outflow === undefined ? 0 : round((Number(s.outflow) / Number(t.maxSpend)) * 100, 1),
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
  const a = Answer.parse(JSON.parse(text));
  return { risk: a.risk, reason: a.reason.slice(0, REASON_CHARS), freeze: a.freeze };
}

/** The judge on the Claude API, with the server-side fallback on a refusal. */
export class ClaudeJudge implements Judge {
  readonly model = JUDGE_MODEL;
  private readonly client: Anthropic;

  constructor(opts: { apiKey: string; baseURL?: string; fetch?: typeof fetch }) {
    // One SDK retry at most and a short timeout: a slow judge must not hold a
    // freeze the rules already asked for; the guardian decides without it.
    this.client = new Anthropic({ apiKey: opts.apiKey, baseURL: opts.baseURL, fetch: opts.fetch, maxRetries: 1, timeout: 60_000 });
  }

  async judge(input: JudgeInput): Promise<JudgeAnswer> {
    const res = await this.client.beta.messages.create({
      model: this.model,
      max_tokens: 2000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: SYSTEM_PROMPT,
      output_config: { effort: "low", format: { type: "json_schema", schema: ANSWER_SCHEMA as unknown as Record<string, unknown> } },
      messages: [{ role: "user", content: JSON.stringify(input) }],
    });
    if (res.stop_reason === "refusal") throw new Error("the judge model declined to answer");
    if (res.stop_reason === "max_tokens") throw new Error("the judge's answer was cut off");
    const text = res.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
    return parseAnswer(text);
  }
}
