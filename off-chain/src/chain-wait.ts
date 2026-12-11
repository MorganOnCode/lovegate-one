// Waiting for a submitted transaction to be readable where its next users
// look. Browser-safe: the console waits for a co-signed refill the same way
// the CLI and the live agent do.

import { type BlockfrostProvider, KoiosProvider, type YaciProvider } from "@meshsdk/core";

type ChainProvider = BlockfrostProvider | YaciProvider | KoiosProvider;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Poll `ready` every 3 s until it holds; a read that fails counts as not yet. */
async function pollUntil(ready: () => Promise<boolean>, txHash: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (await ready()) return;
    } catch {
      // not indexed yet
    }
    await wait(3000);
  }
  throw new Error(`tx ${txHash} was not confirmed in time`);
}

/**
 * Wait until a submitted tx is on chain (its outputs are queryable). With
 * `address`, also wait until that address lists them: a public indexer can
 * serve a tx before its address index catches up. Each poll makes those two
 * reads and no other; the float top-up's disclosed request count rests on it.
 */
export async function waitForTx(provider: ChainProvider, txHash: string, address?: string, timeoutMs = 300_000): Promise<void> {
  await pollUntil(
    async () =>
      (await provider.fetchUTxOs(txHash)).length > 0 &&
      (address === undefined || (await provider.fetchAddressUTxOs(address)).some((u) => u.input.txHash === txHash)),
    txHash,
    timeoutMs,
  );
}

/** Most history pages and later transactions one readiness check reads, to bound its requests; the next check goes on from there. */
const MAX_FOLLOWED = 10;
/** Blockfrost's largest page of an address's transactions. */
const HISTORY_PAGE = 100;

type Moves = { spends: string[]; outputs: { ref: string; address: string }[] };
type Place = { height: number; index: number };

// What a check has read that no later block changes: a transaction's place,
// its inputs and outputs, and a full page of an address's history counted
// from a fixed block. Kept for the process's life, so a check that stopped
// at its read bound goes on where it stopped instead of reading the same
// transactions again; a size cap starts it over.
const known = new Map<string, unknown>();
const KNOWN_MAX = 2000;

async function remembered<T>(
  key: string,
  read: () => Promise<T>,
  keep: (value: T) => boolean = () => true,
): Promise<{ value: T; fresh: boolean }> {
  const hit = known.get(key) as T | undefined;
  if (hit) return { value: hit, fresh: false };
  const value = await read();
  if (keep(value)) {
    if (known.size >= KNOWN_MAX) known.clear();
    known.set(key, value);
  }
  return { value, fresh: true };
}

/** Where transaction `txHash` sits in the chain: its block's height and its place in that block (0 where Koios gives none). */
function txPlace(provider: ChainProvider, txHash: string): Promise<{ value: Place; fresh: boolean }> {
  return remembered(`place ${txHash}`, async () => {
    const tx = (
      provider instanceof KoiosProvider
        ? ((await provider.post("tx_info", { _tx_hashes: [txHash] })) as unknown[])?.[0]
        : await provider.get(`txs/${txHash}`)
    ) as { hash?: unknown; tx_hash?: unknown; block_height?: unknown; index?: unknown; tx_block_index?: unknown } | undefined;
    const index = provider instanceof KoiosProvider ? (tx?.tx_block_index ?? 0) : tx?.index;
    if ((tx?.hash ?? tx?.tx_hash) !== txHash || !Number.isSafeInteger(tx?.block_height) || !Number.isSafeInteger(index)) {
      throw new Error(`no block read for ${txHash}`);
    }
    return { height: tx!.block_height as number, index: index as number };
  });
}

/** A transaction's spent inputs and its outputs, as `txHash#index`, each output with its address. */
function txMoves(provider: ChainProvider, txHash: string): Promise<{ value: Moves; fresh: boolean }> {
  return remembered(`moves ${txHash}`, async () => {
    if (provider instanceof KoiosProvider) {
      // tx_info lists collateral and reference inputs apart from `inputs`.
      const [tx] = (await provider.post("tx_info", { _tx_hashes: [txHash], _inputs: true })) as {
        tx_hash?: unknown;
        inputs?: { tx_hash?: unknown; tx_index?: unknown }[];
        outputs?: { tx_index?: unknown; payment_addr?: { bech32?: unknown } }[];
      }[];
      if (tx?.tx_hash !== txHash || !Array.isArray(tx.inputs) || !Array.isArray(tx.outputs)) throw new Error(`no inputs and outputs read for ${txHash}`);
      return {
        spends: tx.inputs.map((i) => `${i.tx_hash}#${i.tx_index}`),
        outputs: tx.outputs.map((o) => ({ ref: `${txHash}#${o.tx_index}`, address: String(o.payment_addr?.bech32) })),
      };
    }
    // Blockfrost's list holds collateral and reference inputs too, marked: neither is spent by a valid transaction.
    const tx = (await provider.get(`txs/${txHash}/utxos`)) as {
      hash?: unknown;
      inputs?: { tx_hash?: unknown; output_index?: unknown; collateral?: unknown; reference?: unknown }[];
      outputs?: { address?: unknown; output_index?: unknown; collateral?: unknown }[];
    };
    if (tx?.hash !== txHash || !Array.isArray(tx.inputs) || !Array.isArray(tx.outputs)) throw new Error(`no inputs and outputs read for ${txHash}`);
    return {
      spends: tx.inputs.filter((i) => i.collateral !== true && i.reference !== true).map((i) => `${i.tx_hash}#${i.output_index}`),
      outputs: tx.outputs.filter((o) => o.collateral !== true).map((o) => ({ ref: `${txHash}#${o.output_index}`, address: String(o.address) })),
    };
  });
}

/**
 * Page `page` of `address`'s transactions from block `height` on, oldest
 * first; Koios answers them all on one page. A full Blockfrost page is kept:
 * counted from a fixed block, no later block changes it.
 */
function historyPage(provider: ChainProvider, address: string, height: number, page: number): Promise<{ value: { txHash: string; place: Place }[]; fresh: boolean }> {
  return remembered(
    `history ${address} ${height} ${page}`,
    async () => {
      const rows =
        provider instanceof KoiosProvider
          ? await provider.post("address_txs", { _addresses: [address], _after_block_height: height })
          : await provider.get(`addresses/${address}/transactions?order=asc&count=${HISTORY_PAGE}&page=${page}&from=${height}`);
      if (!Array.isArray(rows)) throw new Error(`no history read for ${address}`);
      return (rows as { tx_hash?: unknown; block_height?: unknown; tx_index?: unknown }[])
        .filter((t) => typeof t?.tx_hash === "string" && Number.isSafeInteger(t.block_height))
        .map((t) => ({ txHash: t.tx_hash as string, place: { height: t.block_height as number, index: Number.isSafeInteger(t.tx_index) ? (t.tx_index as number) : 0 } }));
    },
    (rows) => !(provider instanceof KoiosProvider) && rows.length === HISTORY_PAGE,
  );
}

/**
 * Whether `address`'s spendable outputs, as the next spend reads them, are
 * past transaction `txHash`: they list an output it made there, or an output
 * of a later transaction that, followed through the address's history from
 * `txHash`'s block, spent one it made there (an owner's limits change
 * spending the vault's continuation). History naming `txHash` alone proves
 * nothing: the history index can be ahead of the outputs view, which then
 * still lists the inputs `txHash` spent. Mesh answers a failed outputs read
 * with an empty list, which shows no such output either. Any other read
 * that fails is a no.
 */
export async function addressReflects(provider: ChainProvider, address: string, txHash: string): Promise<boolean> {
  const listed = new Set((await provider.fetchAddressUTxOs(address)).map((u) => `${u.input.txHash}#${u.input.outputIndex}`));
  if ([...listed].some((ref) => ref.startsWith(`${txHash}#`))) return true;
  if (listed.size === 0) return false;
  try {
    const at = (await txPlace(provider, txHash)).value;
    // Outputs at `address` descended from `txHash`'s there, through transactions read from the chain.
    const followed = new Set((await txMoves(provider, txHash)).value.outputs.filter((o) => o.address === address).map((o) => o.ref));
    const read: Moves[] = [];
    let budget = MAX_FOLLOWED;
    for (let page = 1; budget > 0; page++) {
      const rows = await historyPage(provider, address, at.height, page);
      if (rows.fresh) budget--;
      for (const t of rows.value) {
        if (t.txHash === txHash || t.place.height < at.height || (t.place.height === at.height && t.place.index < at.index)) continue;
        if (budget === 0) break;
        const moves = await txMoves(provider, t.txHash);
        if (moves.fresh) budget--;
        read.push(moves.value);
        // Koios gives no order within a block: apply what spends a followed output until nothing does.
        for (let moved = true; moved; ) {
          moved = false;
          for (const [i, s] of read.entries()) {
            if (!s.spends.some((ref) => followed.has(ref))) continue;
            for (const ref of s.spends) followed.delete(ref);
            for (const o of s.outputs) if (o.address === address) followed.add(o.ref);
            read.splice(i, 1);
            moved = true;
            break;
          }
        }
        if ([...followed].some((ref) => listed.has(ref))) return true;
      }
      if (provider instanceof KoiosProvider || rows.value.length < HISTORY_PAGE) break;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Wait until a refill is readable where its next users look: the float's
 * address (a payment builds from it) and the vault's (the budget read and the
 * next refill start from its continuation). Each address index can lag the
 * transaction index on a public provider (see addressReflects).
 */
export async function waitForRefill(provider: ChainProvider, txHash: string, vault: { address: string; deployment: { float: string } }): Promise<void> {
  for (const address of [vault.deployment.float, vault.address]) {
    await pollUntil(async () => (await provider.fetchUTxOs(txHash)).length > 0 && (await addressReflects(provider, address, txHash)), txHash, 300_000);
  }
}
