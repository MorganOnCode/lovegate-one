import { AgentClient, type ChainInput, contextOf, type DeploymentRecord, Vault, type VaultDeployment } from "agentic-defi-off-chain";

export type VaultRecord = { record: DeploymentRecord; vault: VaultDeployment };

/**
 * Vault `name` as the newest record names it, read again on every call.
 *
 * The server must not keep the record it read at start: the owner's limit
 * change swaps the vault's agent_rule instance, so the vault datum then names
 * a new rule hash, and a Vault built from the old record can no longer read
 * its own budget state (decodeBudgetState refuses it) until the server is
 * restarted.
 *
 * A failed read, or a record that no longer lists the vault, keeps the last
 * one read, `first` at start: before, a running server never needed its
 * record source after start, and an app that is down for a moment must not
 * stop the agent. The record holds no authority of its own; the chain
 * enforces the limits whatever record the server holds.
 */
export function latestVault(
  load: () => Promise<DeploymentRecord | null>,
  name: string,
  first: VaultRecord,
  warn: (message: string) => void,
): () => Promise<VaultRecord> {
  let last = first;
  return async () => {
    try {
      const record = await load();
      const vault = record?.vaults.find((v) => v.name === name);
      if (!record || !vault) throw new Error(`the record no longer lists vault ${name}`);
      last = { record, vault };
    } catch (err) {
      warn(`Could not read vault ${name} again, so the server keeps the record it read before: ${err instanceof Error ? err.message : String(err)}`);
    }
    return last;
  };
}

/** The agent client a tool call uses, over the vault `current` gives at that moment. */
export function latestClient(
  current: () => Promise<VaultRecord>,
  input: ChainInput,
  wallet: ConstructorParameters<typeof AgentClient>[1],
  opts: ConstructorParameters<typeof AgentClient>[2],
): () => Promise<AgentClient> {
  return async () => {
    const { record, vault } = await current();
    return new AgentClient(new Vault(input, vault, contextOf(record)), wallet, opts);
  };
}
