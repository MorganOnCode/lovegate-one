import type { DeploymentRecord } from "../deployment.js";
import type { NodeEnv } from "../node.js";

// The live demo signs with test keys on public preprod only. A devnet
// endpoint in INDEXER_URL keeps the "preprod" label (a Yaci devnet runs with
// preprod's parameters), so the network name alone does not say which chain
// a process reaches: the provider must be a public one too.

/** Throws unless `env` reaches public preprod (Koios, Blockfrost or Demeter, never a local devnet). */
export function requirePublicPreprod(env: NodeEnv, who: string): void {
  if (env.network !== "preprod" || env.provider.kind === "yaci") {
    throw new Error(`${who} runs on public preprod only; this connection is ${env.network} via ${env.provider.kind}`);
  }
}

/** The fleet a deployment record belongs to, as the page and the signer compare it. */
export function fleetIdentity(d: DeploymentRecord | null): string | null {
  const seed = d?.fleet?.seedUtxo;
  return seed ? `${d!.network}:${seed.txHash}#${seed.outputIndex}` : null;
}
