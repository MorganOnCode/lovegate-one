import type { DeploymentRecord } from "../deployment.js";
import type { VaultDeployment } from "../vault.js";
import type { NodeEnv } from "../node.js";

// The live demo signs with test keys on public preprod only. The network name
// alone does not say which chain a process reaches: a devnet endpoint in
// INDEXER_URL keeps the "preprod" label, and a Blockfrost key or URL picks its
// own network whatever the label says. Koios is addressed by network
// (preprod.koios.rest), so its label fixes the chain. A Blockfrost-compatible
// API at BLOCKFROST_URL has to show it: its genesis must be preprod's.

/** Preprod's genesis as a Blockfrost-compatible /genesis reports it. */
export const PREPROD_GENESIS = { network_magic: 1, system_start: 1654041600 } as const;

export type GenesisReader = (url: string, key: string) => Promise<unknown>;

// The key goes in Demeter's header, as blockfrostAt sends it, and a redirect
// is refused so the key is never carried to another host.
const readGenesis: GenesisReader = async (url, key) => {
  const res = await fetch(`${url}/genesis`, { headers: { "dmtr-api-key": key }, redirect: "error" });
  if (!res.ok) throw new Error(`its /genesis answered HTTP ${res.status}`);
  return res.json();
};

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
 * is: a named fleet must be this record's, and a named vault one of its
 * vaults. Blank names check nothing (a command run without a press).
 */
export function recordOffTarget(d: DeploymentRecord, expect: { fleet?: string; vault?: string }): string | null {
  const fleet = (expect.fleet ?? "").trim();
  if (fleet && fleetIdentity(d) !== fleet) return "The deployment record is no longer the fleet this press was made for";
  const vault = (expect.vault ?? "").trim();
  if (vault && !d.vaults.some((v) => vaultIdentity(v) === vault)) return "The deployment record no longer holds the vault this press was made for";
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
