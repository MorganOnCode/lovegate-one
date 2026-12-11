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

/**
 * Most reads one check of an address makes besides the address's outputs:
 * the frontier block's identity (on a search's first check, the
 * transaction's own block and outputs instead), history pages, later
 * transactions, and, when the frontier moves, the new frontier block's
 * identity, the same history pages again and the old frontier's identity
 * again. The next check goes on from there.
 */
const MAX_READS = 10;
/** The largest page of an address's transactions: Blockfrost's, and Koios's per response. */
const PAGE = { blockfrost: 100, koios: 1000 };

type Moves = { spends: string[]; outputs: { ref: string; address: string }[] };
type Block = { height: number; hash: string };

/**
 * One address's search for outputs descended from a transaction's there,
 * kept between checks so each goes on where the last stopped. It has read
 * the address's history up to block `frontier`, and `done` names what it read
 * in that block. Each check first reads which block holds one of `done`: a
 * rollback that reached back to `frontier` or before took that block off the
 * chain, so a hash other than the frontier's (or none) starts the search over
 * from the transaction's own block.
 */
type Search = {
  followed: Set<string>;
  /** Transactions of the frontier block that spent nothing followed yet: Koios gives no order within a block. */
  unplaced: Moves[];
  frontier: Block;
  done: Set<string>;
  /**
   * On Blockfrost, the index within the frontier block of the first of its
   * transactions at the address not yet passed, where the next check's
   * history starts: a block can hold more of them than a page. Koios's pages
   * hold 1,000, more than a block can, and it keeps none.
   */
  next?: number;
};
// Searches still under way, per provider, by address and transaction; one
// that finds its answer is dropped, and past the cap the least recently
// checked goes.
const searchesOf = new WeakMap<object, Map<string, Search>>();
const SEARCHES_MAX = 64;

/**
 * Whether a lookup of a transaction that failed says it is not on chain:
 * only a 404 does. Any other failure leaves it unknown (null).
 */
export function absentOrUnknown(err: unknown): false | null {
  let status = Number.NaN;
  try {
    status = Number(JSON.parse(String(err))?.status);
  } catch {
    // not Mesh's JSON error text: unknown
  }
  return status === 404 ? false : null;
}

/**
 * The block transaction `txHash` is in, by its hash: Blockfrost's txs/<hash>,
 * Koios's tx_info. "absent" only when the provider says plainly there is no
 * such transaction (a 404; on Koios, an empty answer); any other failure throws.
 */
async function blockOf(provider: ChainProvider, txHash: string): Promise<(Block & { valid?: unknown }) | "absent"> {
  const koios = provider instanceof KoiosProvider;
  let tx: { hash?: unknown; tx_hash?: unknown; block?: unknown; block_hash?: unknown; block_height?: unknown; valid_contract?: unknown } | undefined;
  try {
    if (koios) {
      const rows = (await provider.post("tx_info", { _tx_hashes: [txHash] })) as unknown[];
      if (Array.isArray(rows) && rows.length === 0) return "absent";
      tx = rows?.[0] as typeof tx;
    } else {
      tx = (await provider.get(`txs/${txHash}`)) as typeof tx;
    }
  } catch (err) {
    if (!koios && absentOrUnknown(err) === false) return "absent";
    throw err;
  }
  const hash = koios ? tx?.block_hash : tx?.block;
  if ((koios ? tx?.tx_hash : tx?.hash) !== txHash || typeof hash !== "string" || !/^[0-9a-f]{64}$/.test(hash) || !Number.isSafeInteger(tx?.block_height)) {
    throw new Error(`no block read for ${txHash}`);
  }
  return { height: tx!.block_height as number, hash, valid: tx!.valid_contract };
}

/** A transaction's spent inputs and its outputs, as `txHash#index`, each output with its address. */
async function txMoves(provider: ChainProvider, txHash: string): Promise<Moves> {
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
}

/**
 * Page `page` of `address`'s transactions from block `height` on, oldest
 * block first, and whether the page was full (another may follow). Koios
 * answers newest first unless asked otherwise, at most 1,000 rows a
 * response, with no order within a block: it is asked for ascending block
 * height then hash, so its pages hold still, and from the block before, so
 * the frontier block is in the answer whether its bound counts that block or not.
 */
async function historyPage(
  provider: ChainProvider,
  address: string,
  height: number,
  page: number,
  index?: number,
): Promise<{ rows: { txHash: string; height: number; index?: number }[]; full: boolean }> {
  const koios = provider instanceof KoiosProvider;
  const size = koios ? PAGE.koios : PAGE.blockfrost;
  // Blockfrost's `from` takes a block and, after a colon, the index in it to start at.
  const rows = koios
    ? await provider.post(`address_txs?order=block_height.asc,tx_hash.asc&offset=${(page - 1) * size}&limit=${size}`, { _addresses: [address], _after_block_height: height - 1 })
    : await provider.get(`addresses/${address}/transactions?order=asc&count=${size}&page=${page}&from=${height}${index === undefined ? "" : `:${index}`}`);
  if (!Array.isArray(rows)) throw new Error(`no history read for ${address}`);
  return {
    rows: (rows as { tx_hash?: unknown; block_height?: unknown; tx_index?: unknown }[])
      .filter((t) => typeof t?.tx_hash === "string" && Number.isSafeInteger(t.block_height) && (t.block_height as number) >= height)
      .map((t) => ({ txHash: t.tx_hash as string, height: t.block_height as number, ...(!koios && Number.isSafeInteger(t.tx_index) ? { index: t.tx_index as number } : {}) }))
      .sort((x, y) => x.height - y.height),
    full: rows.length >= size,
  };
}

/** Apply what spends a followed output, again until nothing does, since a block's transactions may come in any order. */
function follow(s: Search, address: string): void {
  for (let moved = true; moved; ) {
    moved = false;
    for (const [i, t] of s.unplaced.entries()) {
      if (!t.spends.some((ref) => s.followed.has(ref))) continue;
      for (const ref of t.spends) s.followed.delete(ref);
      for (const o of t.outputs) if (o.address === address) s.followed.add(o.ref);
      s.unplaced.splice(i, 1);
      moved = true;
      break;
    }
  }
}

/**
 * Whether an outputs view `listed` is past every transaction the search
 * followed: it lists each output they left at the address, not one alone (a
 * listed replacement must not hide a missing sibling), and none of the
 * inputs they spent (a view that still lists one predates that spend).
 */
function reflects(s: Pick<Search, "followed" | "consumed">, listed: Set<string>): boolean {
  // At least one continuation at the address must be listed: an empty
  // followed set says nothing of the outputs view beside it.
  return s.followed.size > 0 && [...s.followed].every((ref) => listed.has(ref)) && ![...s.consumed].some((ref) => listed.has(ref));
}

/**
 * Whether `address`'s spendable outputs, as the next spend reads them, are
 * past transaction `txHash`: they list an output it made there, or an output
 * of a later transaction that, followed through the address's history from
 * `txHash`'s block, spent one it made there (an owner's limits change
 * spending the vault's continuation). Only inputs are proof that one
 * transaction followed another: history naming `txHash` alone proves
 * nothing, since the history index can be ahead of the outputs view, which
 * then still lists the inputs `txHash` spent. Mesh answers a failed outputs
 * read with an empty list, which shows no such output either. Any other read
 * that fails is a no.
 *
 * Each check reads the address's outputs and at most MAX_READS more; the
 * next check goes on where this one stopped.
 */
export async function addressReflects(provider: ChainProvider, address: string, txHash: string): Promise<boolean> {
  let searches = searchesOf.get(provider);
  if (!searches) searchesOf.set(provider, (searches = new Map()));
  const key = `${address} ${txHash}`;
  const listed = new Set((await provider.fetchAddressUTxOs(address)).map((u) => `${u.input.txHash}#${u.input.outputIndex}`));
  if ([...listed].some((ref) => ref.startsWith(`${txHash}#`))) {
    searches.delete(key);
    return true;
  }
  if (listed.size === 0) return false;
  // A read that fails keeps the last verified search; only a block shown
  // replaced or gone starts it over.
  try {
    let reads = 0;
    let kept = searches.get(key);
    // Where this check starts: a transaction of the frontier block, whose
    // block must still be that one when new progress is kept.
    let anchor: { txHash: string; hash: string };
    if (kept) {
      reads++;
      const now = await blockOf(provider, kept.done.values().next().value!);
      if (now === "absent" || now.hash !== kept.frontier.hash) {
        searches.delete(key);
        return false;
      }
      anchor = { txHash: kept.done.values().next().value!, hash: kept.frontier.hash };
    } else {
      const own = await blockOf(provider, txHash);
      // Only a transaction whose scripts passed moved its outputs.
      if (own === "absent" || own.valid !== true) return false;
      const moves = await ownMoves(provider, txHash);
      reads += 2;
      kept = {
        followed: new Set(moves.outputs.filter((o) => o.address === address).map((o) => o.ref)),
        consumed: new Set(moves.spends),
        unplaced: [],
        frontier: { height: own.height, hash: own.hash },
        done: new Set([txHash]),
      };
      anchor = { txHash, hash: own.hash };
    }
    searches.delete(key);
    searches.set(key, kept);
    if (searches.size > SEARCHES_MAX) searches.delete(searches.keys().next().value!);
    const s: Search = { ...kept, followed: new Set(kept.followed), unplaced: [...kept.unplaced], done: new Set(kept.done) };
    // What an earlier check followed may be listed now: each followed
    // output's transaction spent one descended from `txHash`'s, as its
    // inputs showed, so a listed one is on chain after it.
    if ([...s.followed].some((ref) => listed.has(ref))) {
      searches.delete(key);
      return true;
    }

    // Progress is worked on a copy and kept only once the history it read is
    // shown to be the chain's: after the new frontier block's hash is read,
    // the same pages are read again and must name the same transactions up
    // to that block, and then the block this check started from must still
    // be the anchor's. A rollback in between changes the pages; one that
    // reached back before the start, where a replacement spender may now
    // sit, replaced the anchor's block, and the search starts over. Reads
    // are kept back for that.
    const from = s.frontier.height;
    const fromIndex = s.next;
    const pages: { txHash: string; height: number; index?: number }[][] = [];
    /** A row of the frontier block was read or skipped: the next check starts after it. */
    const passed = (r: { height: number; index?: number }) => {
      if (r.index !== undefined && r.height === s.frontier.height) s.next = r.index + 1;
    };
    let moved: string | undefined;
    let found = false;
    const room = () => MAX_READS - reads - (pages.length + 2);
    scan: for (let page = 1; room() > 1; page++) {
      const { rows, full } = await historyPage(provider, address, from, page, fromIndex);
      reads++;
      pages.push(rows);
      for (const r of rows) {
        if (r.height === s.frontier.height && s.done.has(r.txHash)) {
          passed(r);
          continue;
        }
        if (room() < 1) break scan;
        const moves = await txMoves(provider, r.txHash);
        reads++;
        if (r.height !== s.frontier.height) {
          // Nothing of an earlier block can spend what a later one made.
          s.frontier = { height: r.height, hash: "" };
          s.done = new Set();
          s.unplaced = [];
          s.next = undefined;
          moved = r.txHash;
        }
        s.done.add(r.txHash);
        passed(r);
        s.unplaced.push(moves);
        follow(s, address);
        if ([...s.followed].some((ref) => listed.has(ref))) {
          found = true;
          break scan;
        }
      }
      if (!full) break;
    }
    if (found) {
      // A listed output is on chain, and its transaction descends from
      // `txHash`'s by the inputs read: no history needs to hold still for that.
      searches.delete(key);
      return true;
    }
    if (moved === undefined) {
      searches.set(key, s);
      return false;
    }
    const block = await blockOf(provider, moved);
    if (block === "absent" || block.height !== s.frontier.height) return false;
    // Each row's block and index too: the index where the next check
    // starts must be one in the block whose hash was just read.
    const upTo = (rows: { txHash: string; height: number; index?: number }[][]) =>
      rows
        .flat()
        .filter((r) => r.height <= block.height)
        .map((r) => `${r.txHash}@${r.height}:${r.index ?? ""}`)
        .join();
    const again: { txHash: string; height: number; index?: number }[][] = [];
    for (let page = 1; page <= pages.length; page++) again.push((await historyPage(provider, address, from, page, fromIndex)).rows);
    if (upTo(again) !== upTo(pages)) return false;
    const start = await blockOf(provider, anchor.txHash);
    if (start === "absent" || start.hash !== anchor.hash) {
      searches.delete(key);
      return false;
    }
    s.frontier = block;
    searches.set(key, s);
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
