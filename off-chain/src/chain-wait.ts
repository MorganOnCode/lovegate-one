// Waiting for a submitted transaction to be readable where its next users
// look. Browser-safe: the console waits for a co-signed refill the same way
// the CLI and the live agent do.

import { type BlockfrostProvider, KoiosProvider, YaciProvider } from "@meshsdk/core";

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
 * Most requests one check of an address makes besides the address's
 * outputs: the frontier block's identity (on a search's first check, the
 * transaction's own block and outputs instead), history pages, later
 * transactions and their outcomes, the spent report, and, when the frontier
 * moves, the new frontier block's identity, the same history pages again and
 * the old frontier's identity again. Every request counts, a provider's
 * fallback ones included (see WORST); the next check goes on from there.
 */
export const MAX_READS = 20;
/**
 * The most requests one lookup can make. Koios's validity can need Mesh's
 * fetchTxInfo (tx_info, then tx_cbor) after its own tx_info; Yaci's store
 * names a transaction's block only by height, read again from blocks/<height>.
 */
const WORST = { koios: { block: 3, outcome: 3, moves: 1 }, blockfrost: { block: 2, outcome: 1, moves: 1 } };
/** Requests made so far by one check. */
type Reads = { n: number };
/** The largest page of an address's transactions: Blockfrost's, and Koios's per response. */
const PAGE = { blockfrost: 100, koios: 1000 };

/**
 * A transaction's spent inputs and outputs, and whether its scripts passed
 * (`valid`): only a valid transaction spent its inputs and made its outputs.
 * Undefined until read; Blockfrost's moves do not say it.
 */
type Moves = { tx: string; spends: string[]; outputs: { ref: string; address: string }[]; valid?: boolean };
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
  /**
   * Every input `txHash` and the followed transactions after it spent: an
   * outputs view that still lists one is from before that spend.
   */
  consumed: Set<string>;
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
// A transaction's inputs and outputs, per provider, by its hash: what a hash
// names never changes, so each is read once.
const ownMovesOf = new WeakMap<object, Map<string, Moves>>();

/**
 * `txMoves` of the transaction a search starts from, with whether its
 * scripts passed, read once per provider. An outcome lookup that does not
 * find it (an index behind the one that listed it) is unknown and throws,
 * so nothing is kept of it.
 */
async function ownMoves(provider: ChainProvider, txHash: string, r: Reads): Promise<Moves> {
  let known = ownMovesOf.get(provider);
  if (!known) ownMovesOf.set(provider, (known = new Map()));
  const hit = known.get(txHash);
  if (hit) return hit;
  const moves = await txMoves(provider, txHash, r);
  if (moves.valid === undefined) {
    const outcome = await txOutcome(provider, txHash, r);
    if (outcome === "absent") throw new Error(`the outcome of ${txHash} could not be read yet`);
    moves.valid = outcome === "landed";
  }
  known.set(txHash, moves);
  if (known.size > SEARCHES_MAX) known.delete(known.keys().next().value!);
  return moves;
}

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
 * Whether Koios's tx_info row says the transaction's scripts passed. A row
 * can omit valid_contract; Mesh's own lookup (fetchTxInfo) then reads it
 * from the transaction's matching tx_cbor. Neither saying is an unknown,
 * which throws.
 */
async function koiosValid(p: KoiosProvider, txHash: string, v: unknown, r: Reads): Promise<boolean> {
  if (typeof v !== "boolean") r.n += 2;
  const valid = typeof v === "boolean" ? v : (await p.fetchTxInfo(txHash)).validContract;
  if (typeof valid !== "boolean") throw new Error(`the lookup of ${txHash} did not say whether its scripts passed`);
  return valid;
}

/**
 * Whether transaction `txHash` is on chain with its scripts passed
 * ("landed"), on chain with failed scripts, which moved only its collateral
 * ("failed"), or plainly not there ("absent": a 404; on Koios, an empty
 * answer to tx_info). Any other answer throws: an unknown is never taken for
 * either. Mesh's fetchTxInfo also reads the outputs path, whose 404 could
 * come from that second read, so it is used only for Koios's validity.
 */
export async function txOutcome(p: ChainProvider, txHash: string, r: Reads = { n: 0 }): Promise<"landed" | "failed" | "absent"> {
  r.n++;
  if (p instanceof KoiosProvider) {
    const rows = (await p.post("tx_info", { _tx_hashes: [txHash] })) as { tx_hash?: unknown; valid_contract?: unknown }[];
    if (!Array.isArray(rows)) throw new Error("the transaction lookup answered something else");
    if (rows.length === 0) return "absent";
    const row = rows.find((r) => r?.tx_hash === txHash);
    if (!row) throw new Error("the transaction lookup answered for another transaction");
    return (await koiosValid(p, txHash, row.valid_contract, r)) ? "landed" : "failed";
  }
  let tx: { hash?: unknown; valid_contract?: unknown; invalid?: unknown };
  try {
    tx = (await p.get(`txs/${txHash}`)) as typeof tx;
  } catch (err) {
    if (absentOrUnknown(err) === false) return "absent";
    throw err;
  }
  const valid = tx?.hash === txHash ? blockfrostValid(tx) : undefined;
  if (valid === undefined) throw new Error("the transaction lookup did not say whether its scripts passed");
  return valid ? "landed" : "failed";
}

/**
 * Whether a Blockfrost-shaped txs/<hash> answer says the scripts passed:
 * Blockfrost's valid_contract, or Yaci's store's `invalid`, which it gives
 * instead. Undefined when it says neither.
 */
function blockfrostValid(tx: { valid_contract?: unknown; invalid?: unknown }): boolean | undefined {
  return typeof tx.valid_contract === "boolean" ? tx.valid_contract : typeof tx.invalid === "boolean" ? !tx.invalid : undefined;
}

/**
 * The block transaction `txHash` is in, by its hash: Blockfrost's txs/<hash>,
 * Koios's tx_info. "absent" only when the provider says plainly there is no
 * such transaction (a 404; on Koios, an empty answer); any other failure throws.
 */
async function blockOf(provider: ChainProvider, txHash: string, r: Reads): Promise<(Block & { valid: boolean }) | "absent"> {
  const koios = provider instanceof KoiosProvider;
  r.n++;
  let tx: { hash?: unknown; tx_hash?: unknown; block?: unknown; block_hash?: unknown; block_height?: unknown; valid_contract?: unknown; invalid?: unknown } | undefined;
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
  let hash = koios ? tx?.block_hash : tx?.block;
  // Yaci's store answers a transaction with its block height but not its
  // block's hash: the block at that height gives it.
  if (!koios && hash === undefined && tx?.hash === txHash && Number.isSafeInteger(tx?.block_height)) {
    r.n++;
    const block = (await provider.get(`blocks/${tx.block_height}`)) as { hash?: unknown; height?: unknown } | undefined;
    if (block?.height === tx.block_height) hash = block?.hash;
  }
  if ((koios ? tx?.tx_hash : tx?.hash) !== txHash || typeof hash !== "string" || !/^[0-9a-f]{64}$/.test(hash) || !Number.isSafeInteger(tx?.block_height)) {
    throw new Error(`no block read for ${txHash}`);
  }
  return { height: tx!.block_height as number, hash, valid: koios ? await koiosValid(provider as KoiosProvider, txHash, tx!.valid_contract, r) : blockfrostValid(tx!) === true };
}

/** A transaction's spent inputs and its outputs, as `txHash#index`, each output with its address. */
async function txMoves(provider: ChainProvider, txHash: string, r: Reads): Promise<Moves> {
  r.n++;
  if (provider instanceof KoiosProvider) {
    // tx_info lists collateral and reference inputs apart from `inputs`.
    const [tx] = (await provider.post("tx_info", { _tx_hashes: [txHash], _inputs: true })) as {
      tx_hash?: unknown;
      valid_contract?: unknown;
      inputs?: { tx_hash?: unknown; tx_index?: unknown }[];
      outputs?: { tx_index?: unknown; payment_addr?: { bech32?: unknown } }[];
    }[];
    if (tx?.tx_hash !== txHash || !Array.isArray(tx.inputs) || !Array.isArray(tx.outputs)) throw new Error(`no inputs and outputs read for ${txHash}`);
    return {
      tx: txHash,
      spends: tx.inputs.map((i) => `${i.tx_hash}#${i.tx_index}`),
      outputs: tx.outputs.map((o) => ({ ref: `${txHash}#${o.tx_index}`, address: String(o.payment_addr?.bech32) })),
      ...(typeof tx.valid_contract === "boolean" ? { valid: tx.valid_contract } : {}),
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
    tx: txHash,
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
  index: number | undefined,
  r: Reads,
): Promise<{ rows: { txHash: string; height: number; index?: number }[]; full: boolean }> {
  const koios = provider instanceof KoiosProvider;
  r.n++;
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
      // Only a transaction whose scripts passed spent what it names: one that
      // failed, or whose outcome was not read, is no proof of a continuation.
      if (t.valid !== true || !t.spends.some((ref) => s.followed.has(ref))) continue;
      for (const ref of t.spends) {
        s.followed.delete(ref);
        s.consumed.add(ref);
      }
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

/** The most reads `noneReportedSpent` makes for `refs`: one per transaction on Blockfrost, one in all on Koios. */
function spentReads(provider: ChainProvider, refs: Iterable<string>): number {
  return provider instanceof KoiosProvider ? 1 : new Set([...refs].map((ref) => ref.slice(0, 64))).size;
}

/**
 * Whether the transaction index reports none of `refs` spent: Koios's
 * utxo_info is_spent false, Blockfrost's consumed_by_tx null on each one's
 * transaction outputs. An output it reports spent while the outputs view
 * still lists it shows that view is from before the spend; an output it
 * gives no answer for, or a malformed one, is a no, as is an answer that
 * leaves the field out (an incomplete answer from a public provider). Only
 * Yaci's store, which has no such field, may leave it out; a spender it
 * does name counts there too.
 */
async function noneReportedSpent(provider: ChainProvider, refs: string[], r: Reads): Promise<boolean> {
  if (provider instanceof KoiosProvider) {
    r.n++;
    const rows = (await provider.post("utxo_info", { _utxo_refs: refs, _extended: false })) as { tx_hash?: unknown; tx_index?: unknown; is_spent?: unknown }[];
    if (!Array.isArray(rows)) return false;
    return refs.every((ref) => rows.find((row) => `${row?.tx_hash}#${row?.tx_index}` === ref)?.is_spent === false);
  }
  for (const tx of new Set(refs.map((ref) => ref.slice(0, 64)))) {
    r.n++;
    const t = (await provider.get(`txs/${tx}/utxos`)) as { hash?: unknown; outputs?: { output_index?: unknown; consumed_by_tx?: unknown }[] };
    if (t?.hash !== tx || !Array.isArray(t.outputs)) return false;
    // Yaci's store may leave the field out; any value it does give, like any
    // Blockfrost answer, must be an explicit null.
    const mayOmit = provider instanceof YaciProvider;
    for (const ref of refs.filter((x) => x.startsWith(`${tx}#`))) {
      const out = t.outputs.find((o) => `${tx}#${o?.output_index}` === ref);
      if (!out) return false;
      if (!(mayOmit && !("consumed_by_tx" in out)) && out.consumed_by_tx !== null) return false;
    }
  }
  return true;
}

/**
 * Whether `address`'s spendable outputs, as the next spend reads them, are
 * past transaction `txHash`: they list every output it made there, or every
 * output that later transactions left there, followed through the address's
 * history from `txHash`'s block by the inputs they spent (an owner's limits
 * change spending the vault's continuation), and none of the inputs `txHash`
 * or those transactions spent. Only a transaction whose scripts passed moved
 * anything, `txHash` and each one followed alike, and only inputs are proof
 * that one transaction followed another: history naming `txHash` alone
 * proves nothing, since the history index can be ahead of the outputs view,
 * which then still lists the inputs `txHash` spent. The outputs the view
 * lists must also not be reported spent by the transaction index, which can
 * be ahead of the view the same way. Mesh answers a failed outputs read with
 * an empty list, which shows no such output either. Any other read that
 * fails is a no.
 *
 * Each check reads the address's outputs and makes at most MAX_READS more
 * requests; the next check goes on where this one stopped. A transaction
 * that spends a followed output but whose outcome cannot be read yet is
 * kept and asked again: the search does not pass its block until it is known.
 */
export async function addressReflects(provider: ChainProvider, address: string, txHash: string): Promise<boolean> {
  let searches = searchesOf.get(provider);
  if (!searches) searchesOf.set(provider, (searches = new Map()));
  const key = `${address} ${txHash}`;
  const listed = new Set((await provider.fetchAddressUTxOs(address)).map((u) => `${u.input.txHash}#${u.input.outputIndex}`));
  if (listed.size === 0) return false;
  const r: Reads = { n: 0 };
  const c = provider instanceof KoiosProvider ? WORST.koios : WORST.blockfrost;
  // Listing an output of `txHash` shows it on chain: no block needs reading
  // when the view lists all it left here and none of what it spent, and the
  // index reports none of those outputs spent since.
  if ([...listed].some((ref) => ref.startsWith(`${txHash}#`))) {
    try {
      const own = await ownMoves(provider, txHash, r);
      if (own.valid !== true) return false;
      const followed = own.outputs.filter((o) => o.address === address).map((o) => o.ref);
      if (reflects({ followed: new Set(followed), consumed: new Set(own.spends) }, listed)) {
        if (await noneReportedSpent(provider, followed, r)) {
          searches.delete(key);
          return true;
        }
      }
    } catch {
      return false;
    }
  }
  // A read that fails keeps the last verified search; only a block shown
  // replaced or gone starts it over.
  try {
    let kept = searches.get(key);
    // Where this check starts: a transaction of the frontier block, whose
    // block must still be that one when new progress is kept.
    let anchor: { txHash: string; hash: string };
    if (kept) {
      const now = await blockOf(provider, kept.done.values().next().value!, r);
      if (now === "absent" || now.hash !== kept.frontier.hash) {
        searches.delete(key);
        return false;
      }
      anchor = { txHash: kept.done.values().next().value!, hash: kept.frontier.hash };
    } else {
      const own = await blockOf(provider, txHash, r);
      // Only a transaction whose scripts passed moved its outputs.
      if (own === "absent" || own.valid !== true) return false;
      const moves = await ownMoves(provider, txHash, r);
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
    const s: Search = { ...kept, followed: new Set(kept.followed), consumed: new Set(kept.consumed), unplaced: [...kept.unplaced], done: new Set(kept.done) };
    const from = s.frontier.height;
    const fromIndex = s.next;
    const pages: { txHash: string; height: number; index?: number }[][] = [];
    // Requests kept back: the new frontier's identity, the same pages again
    // and the anchor's identity, and one for the spent report.
    const room = () => MAX_READS - r.n - (pages.length + 2 * c.block) - 1;
    // The followed set the index last reported spent: not asked again until it changes.
    let refuted = "";
    /** Whether the view is past the followed outputs and the index reports none spent, within the reads left. */
    const past = async (): Promise<boolean> => {
      const followed = [...s.followed].sort();
      if (!reflects(s, listed) || followed.join() === refuted) return false;
      if (spentReads(provider, followed) > room() + 1) return false;
      if (await noneReportedSpent(provider, followed, r)) return true;
      refuted = followed.join();
      return false;
    };
    /**
     * Follow what spends a followed output, reading the outcome of each
     * buffered transaction once it spends one, as often as following makes
     * another relevant (a block's transactions come in any order, a
     * descendant before its parent). An outcome not found yet stays unknown,
     * asked again on a later check; false when one is left unknown.
     */
    const resolve = async (): Promise<boolean> => {
      for (let again = true; again; ) {
        again = false;
        follow(s, address);
        for (const t of s.unplaced) {
          if (t.valid !== undefined || !t.spends.some((ref) => s.followed.has(ref))) continue;
          if (room() < c.outcome) return false;
          const outcome = await txOutcome(provider, t.tx, r);
          if (outcome === "absent") continue;
          t.valid = outcome === "landed";
          again = true;
        }
      }
      return !s.unplaced.some((t) => t.valid === undefined && t.spends.some((ref) => s.followed.has(ref)));
    };
    // What an earlier check followed may be listed now: each followed
    // output's transaction spent one descended from `txHash`'s, as its
    // inputs showed, so listed ones are on chain after it.
    let settled = await resolve();
    if (await past()) {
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
    /** A row of the frontier block was read or skipped: the next check starts after it. */
    const passed = (r: { height: number; index?: number }) => {
      if (r.index !== undefined && r.height === s.frontier.height) s.next = r.index + 1;
    };
    let moved: string | undefined;
    let found = false;
    scan: for (let page = 1; room() > 1; page++) {
      const { rows, full } = await historyPage(provider, address, from, page, fromIndex, r);
      pages.push(rows);
      for (const row of rows) {
        if (row.height === s.frontier.height && s.done.has(row.txHash)) {
          passed(row);
          continue;
        }
        // A later block is not entered while a transaction of this one that
        // spends a followed output has an unknown outcome: its continuation
        // may be what the later block spends.
        if (row.height !== s.frontier.height && !settled) break scan;
        // Its moves, and its outcome when it spends something followed.
        if (room() < c.moves + c.outcome) break scan;
        const moves = await txMoves(provider, row.txHash, r);
        if (row.height !== s.frontier.height) {
          // Nothing of an earlier block can spend what a later one made.
          s.frontier = { height: row.height, hash: "" };
          s.done = new Set();
          s.unplaced = [];
          s.next = undefined;
          moved = row.txHash;
        }
        s.done.add(row.txHash);
        passed(row);
        s.unplaced.push(moves);
        settled = await resolve();
        if (await past()) {
          found = true;
          break scan;
        }
      }
      if (!full) break;
    }
    if (found) {
      // The listed outputs are on chain, and their transactions descend from
      // `txHash`'s by the inputs read: no history needs to hold still for that.
      searches.delete(key);
      return true;
    }
    if (moved === undefined) {
      searches.set(key, s);
      return false;
    }
    const block = await blockOf(provider, moved, r);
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
    for (let page = 1; page <= pages.length; page++) again.push((await historyPage(provider, address, from, page, fromIndex, r)).rows);
    if (upTo(again) !== upTo(pages)) return false;
    const start = await blockOf(provider, anchor.txHash, r);
    if (start === "absent" || start.hash !== anchor.hash) {
      searches.delete(key);
      return false;
    }
    s.frontier = { height: block.height, hash: block.hash };
    searches.set(key, s);
    return false;
  } catch {
    return false;
  }
}

/**
 * Wait until a transaction is readable where its next users look: each of
 * `addresses` lists what it left there and none of what it spent, and the
 * index reports none of that spent since (see addressReflects). A public
 * indexer can serve a transaction before an address index catches up, and
 * a spend built from a listing still showing a spent input is refused.
 */
export async function waitPast(provider: ChainProvider, txHash: string, addresses: string[], timeoutMs = 300_000): Promise<void> {
  for (const address of addresses) {
    await pollUntil(async () => (await provider.fetchUTxOs(txHash)).length > 0 && (await addressReflects(provider, address, txHash)), txHash, timeoutMs);
  }
}

/**
 * Wait until a refill is readable where its next users look: the float's
 * address (a payment builds from it) and the vault's (the budget read and the
 * next refill start from its continuation).
 */
export async function waitForRefill(provider: ChainProvider, txHash: string, vault: { address: string; deployment: { float: string } }): Promise<void> {
  await waitPast(provider, txHash, [vault.deployment.float, vault.address]);
}
