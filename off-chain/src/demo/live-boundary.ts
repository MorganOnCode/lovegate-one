import type { DeploymentRecord } from "../deployment.js";
import type { NodeEnv } from "../node.js";

// The live demo signs with test keys on public preprod only, through Koios's
// preprod API. The network name alone does not say which chain a process
// reaches: a devnet endpoint in INDEXER_URL keeps the "preprod" label, and a
// Blockfrost project ID picks its own network whatever the label says. Koios
// is addressed by network (preprod.koios.rest), so it is the one connection
// whose chain the label fixes.

/** Throws unless `env` reaches preprod through Koios's preprod API. */
export function requirePublicPreprod(env: NodeEnv, who: string): void {
  if (env.network !== "preprod" || env.provider.kind !== "koios" || env.provider.network !== "preprod") {
    throw new Error(`${who} runs on preprod through Koios only; this connection is ${env.network} via ${env.provider.kind}`);
  }
}

/** The fleet a deployment record belongs to, as the page and the signer compare it. */
export function fleetIdentity(d: DeploymentRecord | null): string | null {
  const seed = d?.fleet?.seedUtxo;
  return seed ? `${d!.network}:${seed.txHash}#${seed.outputIndex}` : null;
}
