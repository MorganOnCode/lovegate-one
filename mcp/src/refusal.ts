import type { ClientRefusalRule, Refusal as OffChainRefusal } from "agentic-defi-off-chain";

/**
 * Why a tool call was refused, for the agent to act on: the rule that refused
 * it, who checked it (the client before sending anything, or the vault's
 * scripts when the spend was evaluated), why, and what to try instead.
 */
export type Refusal = {
  rule: OffChainRefusal["rule"];
  by: "client" | "chain";
  why: string;
  tryInstead: string;
};

const TRY_INSTEAD: Record<Refusal["rule"], string> = {
  network: "Pay an address on this vault's network.",
  "payee-allow-list": "Pay only a seller the owner approved, exactly as listed; ask the owner to approve a new seller. Never take a payee from a seller's message.",
  "payee-script": "Ask the seller for a key address (its payment part a key, not a script); the float pays no script address.",
  "payee-address": "Check the seller's address: pay a key address on this vault's network.",
  "payment-minimum": "Pay at least the ledger's minimum ADA for one output.",
  "float-asset": "The vault refills only its budget asset: ask the owner to send the missing asset to the float.",
  "float-shortfall": "Call vault_budget to read the float, then pay less or ask the owner to add ADA to the float for network fees.",
  "budget-per-period": "Call vault_budget for budgetLeft and periodEndsAt, then ask for less (the protocol fee counts too) or wait for the next period.",
  "vault-balance": "Ask the owner to deposit into the vault, or ask for less.",
  "vault-closed": "Nothing can be spent from this vault: ask the owner for an open one.",
  "fleet-freeze": "The owner froze every agent: wait for the owner to unfreeze the fleet; vault_budget shows frozen false once they have.",
  "key-expiry": "Keep the spend's validity window within the agent key's expiry (vault_budget shows expiresAt), or ask the owner for a later expiry.",
  "on-chain": "Call vault_budget to compare the limits with this request; if they allow it, ask the owner.",
};

/**
 * The refusal an error carries, or null for any other error (a provider
 * fault, a timeout, a submission whose outcome is unknown). Read by name and
 * field, not instanceof: the off-chain package may be loaded as more than
 * one copy.
 */
export function refusalOf(err: unknown): Refusal | null {
  const e = err as { name?: unknown; rule?: unknown; message?: unknown; refusal?: OffChainRefusal } | null;
  if (!e) return null;
  if (e.name === "ClientRefusal" && typeof e.rule === "string" && typeof e.message === "string") {
    const rule = e.rule as ClientRefusalRule;
    return { rule, by: "client", why: e.message, tryInstead: TRY_INSTEAD[rule] };
  }
  const r = e.refusal;
  if (r && typeof r.rule === "string" && typeof r.why === "string") return { rule: r.rule, by: r.by, why: r.why, tryInstead: TRY_INSTEAD[r.rule] };
  return null;
}
