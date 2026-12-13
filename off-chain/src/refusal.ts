/**
 * The checks the client makes itself, before it sends anything. Each has a
 * stable name so a program (the MCP server) can tell an agent which one
 * refused without reading the message, which is for people and may change.
 */
export type ClientRefusalRule =
  /** The payee's address is for another network. */
  | "network"
  /** The payee is not one of the vault's approved sellers. */
  | "payee-allow-list"
  /** The owner froze the fleet. */
  | "fleet-freeze"
  /** The payee's address is a script's, where a payment with no datum could be locked for good. */
  | "payee-script"
  /** The payee's address does not decode, or is not a payment address (such as a reward address). */
  | "payee-address"
  /** The payment output holds less than the ledger's minimum ADA. */
  | "payment-minimum"
  /** The float lacks an asset a refill of the budget asset cannot add. */
  | "float-asset"
  /** Even after the largest refill tried, the float would lack funds for the payment. */
  | "float-shortfall"
  /** The refill, with its fee, is more than the budget left this period. */
  | "budget-per-period"
  /** The vault holds less than the refill, above its own minimum ADA. */
  | "vault-balance"
  /** The vault is closed or was never created. */
  | "vault-closed";

/** An error the client raises when one of its own checks refuses a spend. */
export class ClientRefusal extends Error {
  constructor(
    readonly rule: ClientRefusalRule,
    message: string,
  ) {
    super(message);
    this.name = "ClientRefusal";
  }
}

/**
 * Why a spend was refused, attached as `refusal` to an error the client
 * passes on unchanged (the builder's own, which its callers read by type and
 * code): which check refused it, whether the client or the vault's scripts,
 * and why. The scripts are built without traces, so a chain refusal is named
 * from the failed script and the inputs the spend was built from; "on-chain"
 * when they do not show which check it passed.
 */
export type Refusal = {
  rule: ClientRefusalRule | "key-expiry" | "on-chain";
  by: "client" | "chain";
  why: string;
};

/** What an agent spend was built from, as far as the vault's checks read it. */
export type SpendFacts = {
  unit: string;
  /** The fleet Settings read for the spend asks more signers than it has. */
  frozen: boolean;
  /** The end of the spend's validity (exclusive), which the agent rule compares with the expiry. */
  validUntil: number;
  expiresAt: number;
  /** What leaves the vault, protocol fee included. */
  outflow: bigint;
  /** The budget left in the spend's period, before it. */
  budgetLeft: bigint;
  /**
   * The agent rule's place among the spend's withdrawal (REWARD) redeemers,
   * which the ledger orders by script hash.
   */
  ruleRedeemer: number;
};

/**
 * The chain's refusal of a spend whose build failed, or null when no script
 * ran and failed: only a build error listing failed scripts (Mesh's
 * EVALUATION_FAILED with failures) is a refusal. An evaluator that could not
 * be reached, or anything after the build, is not. A rule is named only when
 * the script that checks it is among those that failed: the freeze by the
 * vault's wallet script (the spend's only SPEND redeemer), the expiry and the
 * budget by the agent rule's withdrawal. A spend built with its default
 * validity ends at the expiry at the latest, so key-expiry comes only from a
 * spend given a longer window (the CLI's `try <name> <amount> expired`).
 */
export function chainRefusal(facts: SpendFacts, err: unknown): Refusal | null {
  const e = err as { code?: unknown; details?: { failures?: unknown } } | null;
  if (!e || e.code !== "EVALUATION_FAILED" || !Array.isArray(e.details?.failures) || e.details.failures.length === 0) return null;
  const failed = e.details.failures as { tag?: unknown; index?: unknown }[];
  const wallet = failed.some((f) => f.tag === "SPEND");
  const rule = failed.some((f) => f.tag === "REWARD" && f.index === facts.ruleRedeemer);
  if (wallet && facts.frozen) return { rule: "fleet-freeze", by: "chain", why: "The fleet is frozen, so the vault's wallet script refuses every agent spend." };
  if (rule && facts.validUntil > facts.expiresAt) {
    return {
      rule: "key-expiry",
      by: "chain",
      why: `This spend stays valid until ${new Date(facts.validUntil).toISOString()}, past the agent key's expiry at ${new Date(facts.expiresAt).toISOString()}, so the agent rule refuses it.`,
    };
  }
  if (rule && facts.outflow > facts.budgetLeft) {
    return {
      rule: "budget-per-period",
      by: "chain",
      why: `This spend takes ${facts.outflow} ${facts.unit} with its protocol fee; ${facts.budgetLeft} is left this period, so the agent rule refuses it.`,
    };
  }
  return { rule: "on-chain", by: "chain", why: "A script of the vault refused the spend, and what it was built from does not show which limit it passed." };
}
