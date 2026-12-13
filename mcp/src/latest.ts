import {
  AgentClient,
  type ChainInput,
  contextOf,
  type DeploymentRecord,
  Vault,
  type VaultDeployment,
  walletHashOf,
} from "agentic-defi-off-chain";

export type VaultRecord = { record: DeploymentRecord; vault: VaultDeployment };

/**
 * Which vault a record names: its network and its smart wallet's script hash
 * (seed, owner and fleet). A limit change keeps both (Vault.changeLimits
 * refuses otherwise); a vault the owner closed and funded again under the
 * same name has another seed. Throws when the record has no fleet, as the
 * vault cannot be built without it.
 */
function identityOf({ record, vault }: VaultRecord): string {
  return `${record.network}:${walletHashOf(vault, contextOf(record))}`;
}

/**
 * Vault `name` as the newest record names it, read again on every call.
 *
 * The server must not keep the record it read at start: the owner's limit
 * change swaps the vault's agent_rule instance, so the vault datum then names
 * a new rule hash, and a Vault built from the old record can no longer read
 * its own budget state (decodeBudgetState refuses it) until the server is
 * restarted.
 *
 * Only a record of the vault the server started with is taken: a replacement
 * under the same name is another vault, which this process was never started
 * for. A failed read, a record that no longer lists the vault or names
 * another one keeps the last record taken, `first` at start: before, a
 * running server never needed its record source after start, and an app that
 * is down for a moment must not stop the agent. Reads can overlap and answer
 * out of order, so an answer older than the record already taken is dropped.
 *
 * Throws at once when `first` cannot be built into a vault (no fleet).
 */
export function latestVault(
  load: () => Promise<DeploymentRecord | null>,
  name: string,
  first: VaultRecord,
  warn: (message: string) => void,
): () => Promise<VaultRecord> {
  const pinned = identityOf(first);
  let last = first;
  let started = 0;
  let taken = 0;
  return async () => {
    const turn = ++started;
    try {
      const record = await load();
      const vault = record?.vaults.find((v) => v.name === name);
      if (!record || !vault) throw new Error(`the record no longer lists vault ${name}`);
      if (identityOf({ record, vault }) !== pinned) throw new Error(`the record's vault ${name} is not the vault this server started with`);
      if (turn > taken) {
        last = { record, vault };
        taken = turn;
      }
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
