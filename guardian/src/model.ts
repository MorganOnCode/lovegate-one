// What the guardian reads about a fleet, as plain data: each vault's terms and
// its spends from the chain. The rules and the judge see only this, never a
// transaction's bytes, metadata or any other text from the chain.

/** One agent spend of a vault, as the history reader returned it. */
export type Spend = {
  vault: string;
  txHash: string;
  /** POSIX ms of the block. */
  time: number;
  /** Budget units that left the vault, fee included; undefined when unread. */
  outflow?: bigint;
  /** The outflow less the protocol fee: what the payees received; undefined with outflow. */
  payout?: bigint;
  /** Addresses paid besides the vault and the treasury; empty when undetermined. */
  recipients: string[];
  /** Key roles that signed, or "unknown" when the witnesses were not read. */
  signedBy: ("agent" | "owner" | "other")[] | "unknown";
};

/** A vault's limits and the payees it was set up to pay. */
export type VaultTerms = {
  name: string;
  /** The budget asset: "lovelace", or a token unit. */
  unit: string;
  /** Budget per period, in budget units, fee included. */
  maxSpend: bigint;
  /** Period length, ms. */
  interval: number;
  /** POSIX ms when the agent key stops working. */
  expiresAt: number;
  /** The agent's float: where refills go. */
  float: string;
  /** The float and the allow-listed sellers: payees the owner set up. */
  knownPayees: string[];
  /** POSIX ms of each limits change the deployment record lists. */
  limitsChangedAt: number[];
  /** The owner's one-line description of the agent's job, if any. */
  job?: string;
};

export type VaultReading = {
  terms: VaultTerms;
  spends: Spend[];
  /** False when the history reader could not check the history as whole. */
  complete: boolean;
  gaps: string[];
  /**
   * A record entry the guardian cannot use (malformed, or sharing its name):
   * shown in coverage under its place label, never used to decide a spend.
   */
  unusable?: boolean;
  /** True when this poll found the vault unchanged and reused its last whole history instead of reading it again. */
  reused?: boolean;
  /** Set when this vault could not be read at all this time; its spends are the last ones read, if any. */
  error?: string;
};

/** Every vault of a fleet as read at one moment. */
export type FleetReading = {
  /** POSIX ms the reading describes. */
  at: number;
  vaults: VaultReading[];
};

/**
 * A spend's identity: one transaction can spend two vaults at once, and each
 * vault's part is judged on its own.
 */
export const spendKey = (s: { vault: string; txHash: string }) => `${s.vault}:${s.txHash}`;

export const ownerCosigned = (s: Spend) => s.signedBy !== "unknown" && s.signedBy.includes("owner");
