// What the user app shows for an agent's session and where a visit lands.
// Shared by the web client and the tests, which import the compiled copy.

export type SessionStatus = "Live" | "Paused" | "Expired" | "Closed";

/**
 * A session is one agent's vault. Closed: the vault is no longer on record
 * (revoked, its funds returned). Expired: the agent key's expiry has passed,
 * which the vault's rule refuses before anything else. Paused: the fleet is
 * frozen, so no vault pays. Live otherwise. An unknown fleet state (null) is
 * not shown as paused, because the chain read did not say so.
 */
export function sessionStatus(input: { hasVault: boolean; expiresAt: number | null; frozen: boolean | null; now: number }): SessionStatus {
  if (!input.hasVault) return "Closed";
  if (input.expiresAt !== null && input.now >= input.expiresAt) return "Expired";
  if (input.frozen === true) return "Paused";
  return "Live";
}

/**
 * Signed-out visitors start the setup wizard. A signed-in owner with a vault
 * on record goes to the dashboard; one without finishes the wizard.
 */
export function entryFor(input: { signedIn: boolean; vaults: number }): "wizard" | "dashboard" {
  return input.signedIn && input.vaults > 0 ? "dashboard" : "wizard";
}

/** The setup wizard's deposit choices, in whole tADA. */
export const WIZARD_DEPOSITS = [500, 1000, 2500] as const;

/**
 * Lovelace the owner's wallet must hold before the vault step: the deposit,
 * the float, about 76 test ADA a vault sets aside (75.48: stake deposits and
 * reference-script outputs), and the launch fees for whatever is not yet
 * launched (fee settings and fleet, about 5 test ADA each with their outputs),
 * and about 3 test ADA of transaction fees for the signatures.
 */
export function walletNeed(input: { depositAda: number; floatAda: number; hasProtocol: boolean; hasFleet: boolean }): bigint {
  const ada = BigInt(input.depositAda + input.floatAda + 76 + (input.hasProtocol ? 0 : 5) + (input.hasFleet ? 0 : 5));
  return ada * 1_000_000n + 3_000_000n;
}

/** What every change says on the shared demo wallet, whose session only reads. */
export const DEMO_ONLY = "This is a view-only demo. Connect your own wallet to try it live.";
