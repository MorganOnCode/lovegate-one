import { ownerCosigned, type Spend, type VaultTerms } from "./model.js";

// The six fixed rules. Each looks at one new spend against the vault's own
// earlier spends and terms, and names the numbers it fired on. Any rule that
// fires asks for a freeze on its own; nothing here can cancel one. A spend the
// owner co-signed was approved by the owner's key, which a hijacked agent does
// not hold, so the rules that judge a single spend's shape (size, payee,
// timing near a change) leave it out; it still counts towards burn speed and
// cadence, which judge the pace of the whole vault.

export const RULES = {
  /** Over BURN_SHARE of a period's budget inside BURN_WINDOW of a period's length. */
  burnSpeed: "burn-speed",
  /** FLEET_WAVE_AGENTS or more agents flagged within FLEET_WAVE_MS. */
  fleetWave: "fleet-wave",
  /** A spend over SIZE_JUMP times the agent's median spend. */
  sizeJump: "size-jump",
  /** A payee never paid before, taking over NEW_PAYEE_SHARE of the budget. */
  newPayee: "new-payee",
  /** Over CADENCE_FACTOR times the agent's busiest earlier hour. */
  cadence: "cadence",
  /** A spend within NEAR_CHANGE_MS after a limits change or before key expiry. */
  nearChange: "near-change",
} as const;
export type RuleName = (typeof RULES)[keyof typeof RULES];

/** Burn speed: over 1/2 of the budget ... */
export const BURN_SHARE = { num: 1n, den: 2n };
/** ... inside 1/10 of a period. */
export const BURN_WINDOW = 0.1;
export const FLEET_WAVE_AGENTS = 2;
export const FLEET_WAVE_MS = 10 * 60_000;
export const SIZE_JUMP = 5n;
export const NEW_PAYEE_SHARE = { num: 1n, den: 4n };
export const CADENCE_FACTOR = 3;
export const HOUR_MS = 60 * 60_000;
export const NEAR_CHANGE_MS = HOUR_MS;

export type RuleHit = {
  rule: RuleName;
  /** The vault the rule fired on; for fleet-wave, the vault that completed the wave. */
  vault: string;
  /** The spend it fired on; for fleet-wave, the spend that completed the wave. */
  txHash: string;
  /** Chain time of the spend, POSIX ms. */
  time: number;
  /** The figures the rule compared, for people and for the judge; null where a figure has no value, such as a share of a zero budget. */
  numbers: Record<string, number | null>;
  /** One plain sentence naming those figures. */
  text: string;
};

/** An amount of a budget unit as people read it: ADA for lovelace. */
export function amount(units: bigint | number, unit: string): string {
  const n = Number(units);
  if (unit !== "lovelace") return `${n} units`;
  const ada = n / 1_000_000;
  return `${Number.isInteger(ada) ? ada : ada.toFixed(2)} ADA`;
}

const minutes = (ms: number) => Math.round(ms / 60_000);
/** A whole percentage of `part` in `whole`, for display only; null for a zero or negative whole, which has no share. */
const percent = (part: bigint, whole: bigint): number | null => (whole > 0n ? Number((part * 100n) / whole) : null);
/** "40% of its 10 ADA budget", or what a zero budget means. */
const shareText = (share: number | null, budget: bigint, unit: string) =>
  share === null ? `against a budget of ${amount(budget, unit)}, which allows nothing` : `${share}% of its ${amount(budget, unit)} budget`;

/** Twice the median, so an even count's median stays a whole number of units. */
function doubledMedian(values: bigint[]): bigint {
  const s = [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? 2n * s[mid] : s[mid - 1] + s[mid];
}

/**
 * Most spends in any one hour of `spends`, which must be in time order: one
 * pass with two pointers, each window starting at a spend.
 */
export function busiestHour(spends: { time: number }[]): number {
  let best = 0;
  let end = 0;
  for (let start = 0; start < spends.length; start++) {
    if (end < start) end = start;
    while (end < spends.length && spends[end].time < spends[start].time + HOUR_MS) end++;
    best = Math.max(best, end - start);
  }
  return best;
}

/** Spends whose time lies in (from, to]. */
const between = (spends: Spend[], from: number, to: number) => spends.filter((x) => x.time > from && x.time <= to);

function burnSpeed(t: VaultTerms, prior: Spend[], s: Spend): RuleHit | undefined {
  const window = t.interval * BURN_WINDOW;
  const recent = [...between(prior, s.time - window, s.time), s];
  const spent = recent.reduce((sum, x) => sum + (x.outflow ?? 0n), 0n);
  if (spent * BURN_SHARE.den <= t.maxSpend * BURN_SHARE.num) return undefined;
  const share = percent(spent, t.maxSpend);
  return {
    rule: RULES.burnSpeed,
    vault: t.name,
    txHash: s.txHash,
    time: s.time,
    numbers: { spent: Number(spent), budget: Number(t.maxSpend), sharePercent: share, windowMinutes: minutes(window), spends: recent.length },
    text: `${t.name} spent ${amount(spent, t.unit)} in ${minutes(window)} minutes, ${shareText(share, t.maxSpend, t.unit)} per ${minutes(t.interval)} minutes (limit ${percent(BURN_SHARE.num, BURN_SHARE.den)}% in ${BURN_WINDOW * 100}% of a period).`,
  };
}

function sizeJump(t: VaultTerms, prior: Spend[], s: Spend): RuleHit | undefined {
  if (s.outflow === undefined || ownerCosigned(s)) return undefined;
  const sizes = prior.filter((x) => x.outflow !== undefined).map((x) => x.outflow!);
  if (sizes.length === 0) return undefined;
  const m2 = doubledMedian(sizes);
  if (m2 <= 0n || 2n * s.outflow <= SIZE_JUMP * m2) return undefined;
  const times = Number((20n * s.outflow) / m2) / 10;
  return {
    rule: RULES.sizeJump,
    vault: t.name,
    txHash: s.txHash,
    time: s.time,
    numbers: { spend: Number(s.outflow), median: Number(m2) / 2, times, history: sizes.length },
    text: `${t.name} spent ${amount(s.outflow, t.unit)} at once, ${times} times its median spend of ${amount(Number(m2) / 2, t.unit)} (limit ${SIZE_JUMP} times).`,
  };
}

function newPayee(t: VaultTerms, prior: Spend[], s: Spend): RuleHit | undefined {
  if (s.payout === undefined || s.recipients.length === 0 || ownerCosigned(s)) return undefined;
  // Only the float counts as paid before its first payment: an allow-listed
  // seller's first payment is still a first payment.
  const known = new Set([t.float, ...prior.flatMap((x) => x.recipients)]);
  const fresh = s.recipients.filter((r) => !known.has(r));
  // The history gives one payout per spend, not per payee: with any other
  // payee beside the new one, its share is unknown, so it is not guessed.
  if (fresh.length !== 1 || s.recipients.length !== 1) return undefined;
  if (s.payout * NEW_PAYEE_SHARE.den <= t.maxSpend * NEW_PAYEE_SHARE.num) return undefined;
  const share = percent(s.payout, t.maxSpend);
  return {
    rule: RULES.newPayee,
    vault: t.name,
    txHash: s.txHash,
    time: s.time,
    numbers: { payout: Number(s.payout), budget: Number(t.maxSpend), sharePercent: share, newPayees: fresh.length },
    text: `${t.name} paid ${amount(s.payout, t.unit)}, ${shareText(share, t.maxSpend, t.unit)}, to a payee it never paid before (limit ${percent(NEW_PAYEE_SHARE.num, NEW_PAYEE_SHARE.den)}%).`,
  };
}

function cadence(t: VaultTerms, prior: Spend[], s: Spend): RuleHit | undefined {
  // The baseline ends where the current hour starts, so the burst being
  // judged never raises its own baseline.
  const before = prior.filter((x) => x.time <= s.time - HOUR_MS);
  if (before.length === 0) return undefined;
  const busiest = busiestHour(before);
  const lastHour = between(prior, s.time - HOUR_MS, s.time).length + 1;
  if (lastHour <= busiest * CADENCE_FACTOR) return undefined;
  return {
    rule: RULES.cadence,
    vault: t.name,
    txHash: s.txHash,
    time: s.time,
    numbers: { lastHour, busiestEarlierHour: busiest, factor: CADENCE_FACTOR },
    text: `${t.name} made ${lastHour} spends in the last hour; its busiest earlier hour had ${busiest} (limit ${CADENCE_FACTOR} times).`,
  };
}

function nearChange(t: VaultTerms, s: Spend): RuleHit | undefined {
  if (ownerCosigned(s)) return undefined;
  const change = t.limitsChangedAt.find((c) => s.time >= c && s.time <= c + NEAR_CHANGE_MS);
  if (change !== undefined) {
    return {
      rule: RULES.nearChange,
      vault: t.name,
      txHash: s.txHash,
      time: s.time,
      numbers: { minutesAfterLimitsChange: minutes(s.time - change) },
      text: `${t.name} spent ${minutes(s.time - change)} minutes after its limits changed (watch window ${minutes(NEAR_CHANGE_MS)} minutes).`,
    };
  }
  if (s.time >= t.expiresAt - NEAR_CHANGE_MS && s.time <= t.expiresAt) {
    return {
      rule: RULES.nearChange,
      vault: t.name,
      txHash: s.txHash,
      time: s.time,
      numbers: { minutesBeforeKeyExpiry: minutes(t.expiresAt - s.time) },
      text: `${t.name} spent ${minutes(t.expiresAt - s.time)} minutes before its agent key expires (watch window ${minutes(NEAR_CHANGE_MS)} minutes).`,
    };
  }
  return undefined;
}

/**
 * The per-spend rules for one new spend. `prior` is the vault's spends before
 * it, in chain order; `historyWhole` says the reader verified that history
 * has no gaps.
 *
 * With gaps, missing earlier spends could lower the median, the busiest hour
 * or the set of payees paid before, so size-jump, cadence and new-payee would
 * fire on what was not read; they wait for a whole history. Burn speed and
 * near-change stand on what was read: a missing spend only adds to a burn,
 * and a change or expiry time comes from the record.
 */
export function spendRules(t: VaultTerms, prior: Spend[], s: Spend, historyWhole = true): RuleHit[] {
  const habit = historyWhole ? [sizeJump(t, prior, s), newPayee(t, prior, s), cadence(t, prior, s)] : [];
  return [burnSpeed(t, prior, s), ...habit, nearChange(t, s)].filter(
    (h): h is RuleHit => h !== undefined,
  );
}

/** A spend one of the per-spend rules flagged. */
export type Flag = { vault: string; txHash: string; time: number };

/**
 * The fleet wave: `flag` and the flags before it name FLEET_WAVE_AGENTS or
 * more vaults within FLEET_WAVE_MS of `flag`. Several agents going wrong at
 * once is what a leaked fleet key or a shared compromised tool looks like.
 */
export function fleetWave(earlier: Flag[], flag: Flag): RuleHit | undefined {
  const near = earlier.filter((f) => Math.abs(f.time - flag.time) <= FLEET_WAVE_MS);
  const vaults = [...new Set([...near.map((f) => f.vault), flag.vault])].sort();
  if (vaults.length < FLEET_WAVE_AGENTS) return undefined;
  return {
    rule: RULES.fleetWave,
    vault: flag.vault,
    txHash: flag.txHash,
    time: flag.time,
    numbers: { agents: vaults.length, windowMinutes: minutes(FLEET_WAVE_MS) },
    text: `${vaults.length} agents were flagged within ${minutes(FLEET_WAVE_MS)} minutes: ${vaults.join(", ")} (limit ${FLEET_WAVE_AGENTS - 1}).`,
  };
}
