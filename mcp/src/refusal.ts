import { type AgentClient, chainTime, type ClientRefusalRule } from "agentic-defi-off-chain";

/**
 * Why a tool call was refused, for the agent to act on: the rule that refused
 * it, who checked it (the client before building or sending anything, or the
 * chain's scripts), why, and what to try instead.
 */
export type Refusal = {
  rule: ClientRefusalRule | "fleet-freeze" | "key-expiry" | "on-chain";
  by: "client" | "chain";
  why: string;
  tryInstead: string;
};

const TRY_INSTEAD: Record<Refusal["rule"], string> = {
  network: "Pay an address on this vault's network.",
  "float-asset": "The vault refills only its budget asset: ask the owner to send the missing asset to the float.",
  "budget-per-period": "Call vault_budget for budgetLeft and periodEndsAt, then ask for less (the protocol fee counts too) or wait for the next period.",
  "vault-balance": "Ask the owner to deposit into the vault, or ask for less.",
  "vault-closed": "Nothing can be spent from this vault: ask the owner for an open one.",
  "fleet-freeze": "The owner froze every agent: wait for the owner to unfreeze the fleet; vault_budget shows frozen false once they have.",
  "key-expiry": "This agent's key has expired: ask the owner for a new key or a later expiry.",
  "on-chain": "Call vault_budget to compare the limits with this request; if they allow it, ask the owner.",
};

function refusal(rule: Refusal["rule"], by: Refusal["by"], why: string): Refusal {
  return { rule, by, why, tryInstead: TRY_INSTEAD[rule] };
}

/** The refusal of one of the client's own checks, or null for any other error. */
export function clientRefusal(err: unknown): Refusal | null {
  // Read by name and field, not instanceof: the off-chain package may be
  // loaded as more than one copy.
  const e = err as { name?: unknown; rule?: unknown; message?: unknown } | null;
  if (!e || e.name !== "ClientRefusal" || typeof e.rule !== "string" || typeof e.message !== "string") return null;
  return refusal(e.rule as ClientRefusalRule, "client", e.message);
}

/** Whether a script ran and failed, as Mesh reports it, anywhere in the cause chain. */
function scriptFailed(err: unknown): boolean {
  for (let e: unknown = err, depth = 0; e != null && depth < 5; e = (e as { cause?: unknown }).cause, depth++) {
    const o = e as { name?: unknown; code?: unknown };
    if (o.name === "ScriptEvaluationError" || o.code === "EVALUATION_FAILED") return true;
  }
  return false;
}

/**
 * The chain's refusal of a spend that failed to build, named from the vault's
 * state read after the failure: the scripts carry no trace of which check
 * failed. Only a state that refuses every spend (a frozen fleet, an expired
 * key) or this refill (more than the budget left) names a rule; otherwise a
 * script failure is an unnamed on-chain refusal and any other error (a
 * provider fault, a timeout) is no refusal at all. `amount` is the refill
 * asked for, when the call was a refill. Without it (a payment) only a script
 * failure is read: a payment from the float runs no script, so a frozen fleet
 * or an expired key does not explain its other errors.
 */
export async function chainRefusal(client: AgentClient, err: unknown, amount?: bigint): Promise<Refusal | null> {
  if (amount === undefined && !scriptFailed(err)) return null;
  try {
    const s = await client.status();
    const now = await chainTime(client.vault.input.provider);
    if (s.frozen) return refusal("fleet-freeze", "chain", "The fleet is frozen, so the vault's wallet script refuses every agent spend.");
    if (now >= s.expiresAt) {
      return refusal("key-expiry", "chain", `The agent key expired at ${new Date(s.expiresAt).toISOString()}; the agent rule refuses spends after it.`);
    }
    if (amount !== undefined) {
      const outflow = (await client.refillCost(amount)).outflow;
      if (outflow > s.budgetLeft) {
        return refusal(
          "budget-per-period",
          "chain",
          `A refill of ${amount} ${s.unit} takes ${outflow} with its protocol fee; ${s.budgetLeft} is left this period, so the agent rule refuses it.`,
        );
      }
    }
  } catch {
    // The state could not be read: fall through to what the error itself says.
  }
  return scriptFailed(err)
    ? refusal("on-chain", "chain", "A script of the vault refused the spend, and the vault's state does not show which limit it passed.")
    : null;
}
