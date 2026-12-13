import type { DeploymentRecord } from "../deployment.js";
import type { VaultDeployment } from "../vault.js";
import type { NodeEnv } from "../node.js";
import { blockfrostAt, requestRate } from "../providers.js";

// The live demo signs with test keys on public preprod only. The network name
// alone does not say which chain a process reaches: a devnet endpoint in
// INDEXER_URL keeps the "preprod" label, and a Blockfrost key or URL picks its
// own network whatever the label says. Koios is addressed by network
// (preprod.koios.rest), so its label fixes the chain. A Blockfrost-compatible
// API at BLOCKFROST_URL has to show it: its genesis must be preprod's.

/** Preprod's genesis as a Blockfrost-compatible /genesis reports it. */
export const PREPROD_GENESIS = { network_magic: 1, system_start: 1654041600 } as const;

export type GenesisReader = (url: string, key: string) => Promise<unknown>;

// Read through the same paced provider as every other request of the process:
// it sends the key in Demeter's header, refuses redirects, waits out a 429.
const readGenesis: GenesisReader = async (url, key) => {
  try {
    return await blockfrostAt(url, key, requestRate(process.env.BLOCKFROST_MAX_RPS, 1)).get("genesis");
  } catch (err) {
    throw genesisFailure(err);
  }
};

/**
 * A failed genesis read as the HTTP status alone, or a fixed category: Mesh's
 * error carries the provider's body and headers, which must not reach a journal.
 */
export function genesisFailure(err: unknown): Error {
  let status = Number.NaN;
  try {
    status = Number(JSON.parse(String(err))?.status);
  } catch {
    // not Mesh's JSON error text: the fixed category below
  }
  return new Error(Number.isInteger(status) && status > 0 ? `its /genesis answered HTTP ${status}` : "its /genesis read failed");
}

/**
 * Throws unless `env` reaches public preprod: through Koios's preprod API, or
 * through a Blockfrost-compatible API at BLOCKFROST_URL whose genesis is
 * preprod's.
 */
export async function requirePublicPreprod(env: NodeEnv, who: string, genesisOf: GenesisReader = readGenesis): Promise<void> {
  const p = env.provider;
  const refuse = (why: string) =>
    new Error(`${who} runs on public preprod only, through Koios or a Blockfrost-compatible API serving preprod; ${why}`);
  if (env.network !== "preprod") throw refuse(`this connection is ${env.network} via ${p.kind}`);
  if (p.kind === "koios" && p.network === "preprod") return;
  if (p.kind !== "blockfrost-url") throw refuse(`this connection is ${env.network} via ${p.kind}`);
  let genesis: { network_magic?: unknown; system_start?: unknown } | null;
  try {
    genesis = (await genesisOf(p.url, p.key)) as typeof genesis;
  } catch (err) {
    throw refuse(`the API at BLOCKFROST_URL could not show its chain: ${(err as Error).message}`);
  }
  if (genesis?.network_magic !== PREPROD_GENESIS.network_magic || genesis?.system_start !== PREPROD_GENESIS.system_start) {
    // Only integers are shown: any other field is the provider's own text.
    const shown = (v: unknown) => (Number.isSafeInteger(v) ? String(v) : "an unreadable value");
    throw refuse(`the API at BLOCKFROST_URL serves network magic ${shown(genesis?.network_magic)} started at ${shown(genesis?.system_start)}, not preprod`);
  }
}

/**
 * One vault as an owner press names it: its name and the output it was
 * created from, so a later vault given the same name is never the same one.
 */
export function vaultIdentity(v: VaultDeployment): string {
  return `${v.name}@${v.seedUtxo.txHash}#${v.seedUtxo.outputIndex}`;
}

/**
 * Why a record is not the one an owner press was made for, or null when it
 * is: a named fleet must be this record's (a missing record is none), and
 * a named vault one of its vaults. Blank names check nothing (a command run
 * without a press).
 */
export function recordOffTarget(d: DeploymentRecord | null, expect: { fleet?: string; vault?: string }): string | null {
  const fleet = (expect.fleet ?? "").trim();
  // A record gone since the press is not its fleet's: nothing is written
  // into a new one made from a command's own copy.
  if (fleet && d === null) return "The deployment record this press was made for is gone";
  if (fleet && fleetIdentity(d) !== fleet) return "The deployment record is no longer the fleet this press was made for";
  const vault = (expect.vault ?? "").trim();
  if (vault && !d?.vaults.some((v) => vaultIdentity(v) === vault)) return "The deployment record no longer holds the vault this press was made for";
  return null;
}

/**
 * As recordOffTarget, and, for a command with no press's target, whether the
 * record `current` is still the fleet of `original`, the record the command
 * read: the co-sign queue folder is the network's, shared by every fleet on
 * it, so its cleanup is only for the fleet that was read.
 */
export function recordOffOriginal(current: DeploymentRecord | null, original: DeploymentRecord, expect: { fleet?: string; vault?: string }): string | null {
  return recordOffTarget(current, expect) ?? (fleetIdentity(current) !== fleetIdentity(original) ? "The deployment record is no longer the fleet this command read" : null);
}

/** The fleet a deployment record belongs to, as the page and the signer compare it. */
export function fleetIdentity(d: DeploymentRecord | null): string | null {
  const seed = d?.fleet?.seedUtxo;
  return seed ? `${d!.network}:${seed.txHash}#${seed.outputIndex}` : null;
}
