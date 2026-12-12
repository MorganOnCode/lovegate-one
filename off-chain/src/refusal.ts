/**
 * The checks the client makes itself, before it sends anything. Each has a
 * stable name so a program (the MCP server) can tell an agent which one
 * refused without reading the message, which is for people and may change.
 */
export type ClientRefusalRule =
  /** The payee's address is for another network. */
  | "network"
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
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "ClientRefusal";
  }
}

/**
 * Which of the vault's on-chain checks refused a spend when its scripts were
 * evaluated. The scripts are built without traces, so the rule is named from
 * the inputs the failed spend was built from; "on-chain" when they do not
 * show which check it passed.
 */
export type ChainRefusal = {
  rule: "fleet-freeze" | "key-expiry" | "budget-per-period" | "on-chain";
  why: string;
};

/** What an agent spend was built from, as far as the vault's checks read it. */
export type SpendFacts = {
  unit: string;
  /** The fleet Settings read for the spend asks more signers than it has. */
  frozen: boolean;
  /** The chain time the spend's validity starts at. */
  now: number;
  expiresAt: number;
  /** What leaves the vault, protocol fee included. */
  outflow: bigint;
  /** The budget left in the spend's period, before it. */
  budgetLeft: bigint;
};

/**
 * The chain's refusal of a spend whose build failed, or null when no script
 * ran and failed: only a build error listing failed scripts (Mesh's
 * EVALUATION_FAILED with failures) is a refusal. An evaluator that could not
 * be reached, or anything after the build, is not.
 */
export function chainRefusal(facts: SpendFacts, err: unknown): ChainRefusal | null {
  const e = err as { code?: unknown; details?: { failures?: unknown } } | null;
  if (!e || e.code !== "EVALUATION_FAILED" || !Array.isArray(e.details?.failures) || e.details.failures.length === 0) return null;
  if (facts.frozen) return { rule: "fleet-freeze", why: "The fleet is frozen, so the vault's wallet script refuses every agent spend." };
  if (facts.now >= facts.expiresAt) {
    return { rule: "key-expiry", why: `The agent key expired at ${new Date(facts.expiresAt).toISOString()}; the agent rule refuses spends after it.` };
  }
  if (facts.outflow > facts.budgetLeft) {
    return {
      rule: "budget-per-period",
      why: `This spend takes ${facts.outflow} ${facts.unit} with its protocol fee; ${facts.budgetLeft} is left this period, so the agent rule refuses it.`,
    };
  }
  return { rule: "on-chain", why: "A script of the vault refused the spend, and what it was built from does not show which limit it passed." };
}
