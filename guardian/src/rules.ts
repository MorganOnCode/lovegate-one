import { ownerCosigned, type Spend, type VaultTerms } from "./model.js";

// The six fixed rules. Each looks at one new spend against the vault's own
// earlier spends and terms, and names the numbers it fired on. Any rule that
// fires asks for a freeze on its own; nothing here can cancel one. A spend the
// owner co-signed was approved by the owner's key, which a hijacked agent does
// not hold, so the rules that judge a single spend's shape (size, payee,
// timing near a change) leave it out; it still counts towards burn speed and
// cadence, which judge the pace of the whole vault.

export const RULES = {
  /** Over BURN_SHARE of a period's budget inside BURN_WINDOW of a period. */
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

export const BURN_SHARE = 0.5;
export const BURN_WINDOW = 0.1;
export const FLEET_WAVE_AGENTS = 2;
export const FLEET_WAVE_MS = 10 * 60_000;
export const SIZE_JUMP = 5;
/** Earlier spends needed before a median means anything. */
export const SIZE_JUMP_MIN_HISTORY = 3;
export const NEW_PAYEE_SHARE = 0.25;
export const CADENCE_FACTOR = 3;
export const HOUR_MS = 60 * 60_000;
export const NEAR_CHANGE_MS = HOUR_MS;

export type RuleHit = {
  rule: RuleName;
  /** The vault the rule fired on; for fleet-wave, the vault that completed the wave. */
  vault: string;
  /** The spend it fired on; absent for fleet-wave. */
  txHash?: string;
  /** Chain time of the spend, POSIX ms. */
  time: number;
  /** The figures the rule compared, for people and for the judge. */
  numbers: Record<string, number>;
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

function median(values: bigint[]): bigint {
  const s = [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2n;
}

/** Spends whose time lies in (from, to]. */
const between = (spends: Spend[], from: number, to: number) => spends.filter((x) => x.time > from && x.time <= to);

function burnSpeed(t: VaultTerms, prior: Spend[], s: Spend): RuleHit | undefined {
  const window = t.interval * BURN_WINDOW;
  const recent = [...between(prior, s.time - window, s.time), s];
  const spent = recent.reduce((sum, x) => sum + (x.outflow ?? 0n), 0n);
  if (Number(spent) <= Number(t.maxSpend) * BURN_SHARE) return undefined;
  const share = Math.round((Number(spent) / Number(t.maxSpend)) * 100);
  return {
    rule: RULES.burnSpeed,
    vault: t.name,
    txHash: s.txHash,
    time: s.time,
    numbers: { spent: Number(spent), budget: Number(t.maxSpend), sharePercent: share, windowMinutes: minutes(window), spends: recent.length },
    text: `${t.name} spent ${amount(spent, t.unit)} in ${minutes(window)} minutes, ${share}% of its ${amount(t.maxSpend, t.unit)} budget per ${minutes(t.interval)} minutes (limit ${BURN_SHARE * 100}% in ${BURN_WINDOW * 100}% of a period).`,
  };
}

function sizeJump(t: VaultTerms, prior: Spend[], s: Spend): RuleHit | undefined {
  if (s.outflow === undefined || ownerCosigned(s)) return undefined;
  const sizes = prior.filter((x) => x.outflow !== undefined).map((x) => x.outflow!);
  if (sizes.length < SIZE_JUMP_MIN_HISTORY) return undefined;
  const m = median(sizes);
  if (m <= 0n || Number(s.outflow) <= Number(m) * SIZE_JUMP) return undefined;
  const times = Math.round((Number(s.outflow) / Number(m)) * 10) / 10;
  return {
    rule: RULES.sizeJump,
    vault: t.name,
    txHash: s.txHash,
    time: s.time,
    numbers: { spend: Number(s.outflow), median: Number(m), times, history: sizes.length },
    text: `${t.name} spent ${amount(s.outflow, t.unit)} at once, ${times} times its median spend of ${amount(m, t.unit)} (limit ${SIZE_JUMP} times).`,
  };
}

function newPayee(t: VaultTerms, prior: Spend[], s: Spend): RuleHit | undefined {
  if (s.outflow === undefined || s.recipients.length === 0 || ownerCosigned(s)) return undefined;
  const known = new Set([...t.knownPayees, ...prior.flatMap((x) => x.recipients)]);
  const fresh = s.recipients.filter((r) => !known.has(r));
  if (fresh.length === 0 || Number(s.outflow) <= Number(t.maxSpend) * NEW_PAYEE_SHARE) return undefined;
  const share = Math.round((Number(s.outflow) / Number(t.maxSpend)) * 100);
  return {
    rule: RULES.newPayee,
    vault: t.name,
    txHash: s.txHash,
    time: s.time,
    numbers: { spend: Number(s.outflow), budget: Number(t.maxSpend), sharePercent: share, newPayees: fresh.length },
    text: `${t.name} paid ${amount(s.outflow, t.unit)}, ${share}% of its budget, to a payee it never paid before (limit ${NEW_PAYEE_SHARE * 100}%).`,
  };
}

/** Most spends in any one hour of `spends`, every window starting at a spend. */
function busiestHour(spends: Spend[]): number {
  let best = 0;
  for (const first of spends) best = Math.max(best, spends.filter((x) => x.time >= first.time && x.time < first.time + HOUR_MS).length);
  return best;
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
 * it, in chain order.
 */
export function spendRules(t: VaultTerms, prior: Spend[], s: Spend): RuleHit[] {
  return [burnSpeed(t, prior, s), sizeJump(t, prior, s), newPayee(t, prior, s), cadence(t, prior, s), nearChange(t, s)].filter(
    (h): h is RuleHit => h !== undefined,
  );
}

/** A vault one of the per-spend rules flagged, at the flagged spend's time. */
export type Flag = { vault: string; time: number };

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
    time: flag.time,
    numbers: { agents: vaults.length, windowMinutes: minutes(FLEET_WAVE_MS) },
    text: `${vaults.length} agents were flagged within ${minutes(FLEET_WAVE_MS)} minutes: ${vaults.join(", ")} (limit ${FLEET_WAVE_AGENTS - 1}).`,
  };
}
