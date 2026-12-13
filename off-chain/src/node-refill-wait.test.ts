import { YaciProvider } from "@meshsdk/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { addressReflects, type ChainProvider, waitForRefill, waitForTx } from "./node.js";

// On preprod, an MCP payment sent right after a refill spent the same float
// input and the ledger refused it: the refill was served by its transaction
// before the float's address listed its outputs. A refill counts as landed
// only once both addresses it pays list it. The provider below answers as a
// public indexer does while its address index lags; the refill, vault and
// float are the preprod run's.

const REFILL = "0b15b95efadb18b6ed835f11483d0e7e30ce05684b4670274f0699a246da1d0c";
const VAULT = "addr_test1wr4pwc9qesdek4nqk5d7tyntwqsy6w5f4kvc5hw5xcl2kjg304uph";
const FLOAT = "addr_test1qqxxp29fthrwj3xfx49tyzduxrwdr3r3w5ynaygs944vlef4supk404deq32gdyun7m9vxhgcd6q27pjv62q08y0heyqw9mzvv";

function laggingIndexer(indexed: Set<string>): ChainProvider {
  const utxo = (address: string, index: number) => ({ input: { txHash: REFILL, outputIndex: index }, output: { address, amount: [] } });
  return {
    fetchUTxOs: async (hash: string) => (hash === REFILL ? [utxo(FLOAT, 1), utxo(VAULT, 3)] : []),
    fetchAddressUTxOs: async (address: string) => (indexed.has(address) ? [utxo(address, address === FLOAT ? 1 : 3)] : []),
    // Blockfrost's txs/<hash> and txs/<hash>/utxos for the refill: it spent the vault's earlier output.
    get: async (url: string) => {
      if (url === `txs/${REFILL}`) return { hash: REFILL, block: "b".repeat(64), block_height: 4_118_230, block_time: 1_796_990_000, valid_contract: true };
      if (url === `txs/${REFILL}/utxos`) {
        return {
          hash: REFILL,
          inputs: [{ address: VAULT, tx_hash: "4d".repeat(32), output_index: 0, collateral: false, reference: false }],
          outputs: [
            { address: FLOAT, output_index: 1, collateral: false, consumed_by_tx: null },
            { address: VAULT, output_index: 3, collateral: false, consumed_by_tx: null },
          ],
        };
      }
      throw JSON.stringify({ data: { status_code: 404, error: "Not Found" }, headers: {}, status: 404 });
    },
  } as unknown as ChainProvider;
}

afterEach(() => vi.useRealTimers());

describe("waiting for a refill", () => {
  for (const [lagging, other] of [[FLOAT, VAULT], [VAULT, FLOAT]] as const) {
    it(`waits while the ${lagging === FLOAT ? "float's" : "vault's"} address does not list the refill yet`, async () => {
      vi.useFakeTimers();
      const indexed = new Set<string>([other]);
      let landed = false;
      const waiting = waitForRefill(laggingIndexer(indexed), REFILL, { address: VAULT, deployment: { float: FLOAT } }).then(() => {
        landed = true;
      });
      await vi.advanceTimersByTimeAsync(30_000);
      expect(landed).toBe(false);
      indexed.add(lagging);
      await vi.advanceTimersByTimeAsync(10_000);
      await waiting;
      expect(landed).toBe(true);
    });
  }
});

describe("waiting for a refill whose vault output an owner's limits change spent", () => {
  // The owner's
  // co-sign keeps its queue entry until the vault's outputs view is past the
  // refill. The history index can name the refill while that view still
  // lists the vault output the refill spent (`BEFORE`).
  const BEFORE = "4d1e2c3b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f00f";
  const LIMITS = "9c1f0c3b5e6a7d8e9f00112233445566778899aabbccddeeff00112233445566";
  const row = (tx_hash: string, block_height: number) => ({ tx_hash, tx_index: 0, block_height, block_time: 1_796_990_000 });
  // Transactions on chain whose scripts failed: they moved only collateral.
  const failed = new Set<string>();
  const moves: Record<string, unknown> = {
    [REFILL]: {
      hash: REFILL,
      inputs: [{ address: VAULT, tx_hash: BEFORE, output_index: 0, collateral: false, reference: false }],
      outputs: [
        { address: FLOAT, output_index: 1, collateral: false },
        { address: VAULT, output_index: 3, collateral: false },
      ],
    },
    [LIMITS]: {
      hash: LIMITS,
      inputs: [{ address: VAULT, tx_hash: REFILL, output_index: 3, collateral: false, reference: false }],
      outputs: [{ address: VAULT, output_index: 0, collateral: false }],
    },
  };
  function indexer(vaultLists: { current: [string, number] | [string, number][] }): ChainProvider {
    const utxo = (address: string, [txHash, outputIndex]: [string, number]) => ({ input: { txHash, outputIndex }, output: { address, amount: [] } });
    const vaultOutputs = () => (typeof vaultLists.current[0] === "string" ? [vaultLists.current as [string, number]] : (vaultLists.current as [string, number][]));
    return {
      fetchUTxOs: async (hash: string) => (hash === REFILL ? [utxo(FLOAT, [REFILL, 1])] : []),
      fetchAddressUTxOs: async (address: string) => (address === FLOAT ? [utxo(FLOAT, [REFILL, 1])] : vaultOutputs().map((o) => utxo(VAULT, o))),
      get: async (url: string) => {
        // Blockfrost's first page of the vault's transactions from a block (and an index in it) on, oldest first.
        const from = new RegExp(`^addresses/${VAULT}/transactions\\?order=asc&count=100&page=1&from=(\\d+)(?::(\\d+))?$`).exec(url);
        if (from) {
          const [height, index] = [Number(from[1]), Number(from[2] ?? 0)];
          return [row(REFILL, 4_118_230), row(LIMITS, 4_118_232)].filter((t) => t.block_height > height || (t.block_height === height && t.tx_index >= index));
        }
        // Blockfrost's txs/<hash>: the block holding it, by hash and height.
        const placed = { [REFILL]: 4_118_230, [LIMITS]: 4_118_232 }[/^txs\/([0-9a-f]{64})$/.exec(url)?.[1] ?? ""];
        if (placed) return { hash: url.slice(4), block: placed.toString(16).padStart(64, "b"), block_height: placed, block_time: 1_796_990_000, valid_contract: !failed.has(url.slice(4)) };
        const tx = /^txs\/([0-9a-f]{64})\/utxos$/.exec(url)?.[1];
        // Blockfrost names each output's spender, null while it is unspent.
        if (tx && moves[tx]) {
          const m = moves[tx] as { outputs: Record<string, unknown>[] };
          return { ...m, outputs: m.outputs.map((o) => ("consumed_by_tx" in o ? o : { ...o, consumed_by_tx: null })) };
        }
        throw JSON.stringify({ data: { status_code: 404, error: "Not Found" }, headers: {}, status: 404 });
      },
    } as unknown as ChainProvider;
  }

  it("waits while the vault's outputs still list what the refill spent, and ends once they list the limits change's output", async () => {
    vi.useFakeTimers();
    const vaultLists = { current: [BEFORE, 0] as [string, number] };
    let landed = false;
    const waiting = waitForRefill(indexer(vaultLists), REFILL, { address: VAULT, deployment: { float: FLOAT } }).then(() => {
      landed = true;
    });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(landed).toBe(false);
    vaultLists.current = [LIMITS, 0];
    await vi.advanceTimersByTimeAsync(10_000);
    await waiting;
    expect(landed).toBe(true);
  });

  // An address the refill left nothing at has no continuation to find there:
  // outputs listed beside nothing followed say nothing of the refill.
  it("is not past the refill at an address it left no output at, whatever that address lists", async () => {
    const OWNER = "addr_test1qqskwgtje6afr6rjcg74lahuju8m6h7m023ujs3xje5qpjfdqfascgs7l3xh40twlklr05t6sz0u7glpz8kwf0axjpsqpnxwut";
    expect(await addressReflects(indexer({ current: [LIMITS, 0] }), OWNER, REFILL)).toBe(false);
  });

  // One listed later output must not stand
  // for the whole view. An outputs view that lists the limits change's
  // output but still lists an input the refill spent is from before the
  // refill on that input; one that lists only one of two outputs left at the
  // vault is missing the other.
  it("is not past the refill while the vault still lists an input it spent, or lists one later output of two", async () => {
    const one = moves[LIMITS];
    moves[LIMITS] = { ...(one as object), outputs: [{ address: VAULT, output_index: 0, collateral: false }, { address: VAULT, output_index: 2, collateral: false }] };
    try {
      const vaultLists: { current: [string, number][] } = { current: [[LIMITS, 0], [LIMITS, 2], [BEFORE, 0]] };
      const provider = indexer(vaultLists);
      expect(await addressReflects(provider, VAULT, REFILL)).toBe(false);
      vaultLists.current = [[LIMITS, 0]];
      expect(await addressReflects(provider, VAULT, REFILL)).toBe(false);
      vaultLists.current = [[LIMITS, 0], [LIMITS, 2]];
      expect(await addressReflects(provider, VAULT, REFILL)).toBe(true);
    } finally {
      moves[LIMITS] = one;
    }
  });

  // Only a transaction whose scripts passed moved what it
  // names, the refill's own and each one followed after it; and an output
  // the transaction index reports spent is not current though the address
  // still lists it.
  it("is not past a refill whose scripts failed, though the vault lists its output", async () => {
    failed.add(REFILL);
    try {
      expect(await addressReflects(indexer({ current: [REFILL, 3] }), VAULT, REFILL)).toBe(false);
    } finally {
      failed.delete(REFILL);
    }
  });

  it("is not past the refill through a later transaction whose scripts failed", async () => {
    failed.add(LIMITS);
    try {
      expect(await addressReflects(indexer({ current: [LIMITS, 0] }), VAULT, REFILL)).toBe(false);
    } finally {
      failed.delete(LIMITS);
    }
  });

  // A public provider's answer that leaves out whether the listed output is
  // spent says nothing of it; only Yaci's store, which has no such field, is
  // taken to report no spend.
  it("is not past the refill while a provider's answer leaves out whether its listed output is spent, except on Yaci's store", async () => {
    const own = moves[REFILL] as { outputs: Record<string, unknown>[] };
    const incomplete = (provider: ChainProvider) => {
      const get = provider.get.bind(provider);
      return Object.assign(provider, { get: (url: string) => (url === `txs/${REFILL}/utxos` ? Promise.resolve(own) : get(url)) });
    };
    expect(await addressReflects(incomplete(indexer({ current: [REFILL, 3] })), VAULT, REFILL)).toBe(false);
    expect(await addressReflects(indexer({ current: [REFILL, 3] }), VAULT, REFILL)).toBe(true);
    const yaci = Object.assign(Object.create(YaciProvider.prototype) as object, incomplete(indexer({ current: [REFILL, 3] })));
    expect(await addressReflects(yaci as ChainProvider, VAULT, REFILL)).toBe(true);
    // A public answer that names a sibling's spent status but not the listed output's.
    const partial = { ...own, outputs: [{ ...own.outputs[0], consumed_by_tx: null }, own.outputs[1]] };
    const answering = (provider: ChainProvider, answer: unknown) => {
      const get = provider.get.bind(provider);
      return Object.assign(provider, { get: (url: string) => (url === `txs/${REFILL}/utxos` ? Promise.resolve(answer) : get(url)) });
    };
    expect(await addressReflects(answering(indexer({ current: [REFILL, 3] }), partial), VAULT, REFILL)).toBe(false);
    // Yaci's store naming a spender of the listed output: the listing is behind.
    const named = { ...own, outputs: [own.outputs[0], { ...own.outputs[1], consumed_by_tx: LIMITS }] };
    const yaciNamed = Object.assign(Object.create(YaciProvider.prototype) as object, answering(indexer({ current: [REFILL, 3] }), named));
    expect(await addressReflects(yaciNamed as ChainProvider, VAULT, REFILL)).toBe(false);
  });

  // A lookup that does not find the refill yet, an index
  // behind the one that listed its output, is unknown and not kept as a
  // failed transaction: the next check reads it again.
  it("reads the refill's outcome again after a lookup that did not find it yet", async () => {
    const provider = indexer({ current: [REFILL, 3] });
    const get = provider.get.bind(provider);
    let lookups = 0;
    Object.assign(provider, {
      get: (url: string) => (url === `txs/${REFILL}` && lookups++ === 0 ? Promise.reject(JSON.stringify({ data: { status_code: 404, error: "Not Found" }, headers: {}, status: 404 })) : get(url)),
    });
    expect(await addressReflects(provider, VAULT, REFILL)).toBe(false);
    expect(await addressReflects(provider, VAULT, REFILL)).toBe(true);
  });

  it("is not past the refill while the vault lists its output that the index reports spent, and is once it lists the spender's", async () => {
    const own = moves[REFILL] as { outputs: Record<string, unknown>[] };
    const listedBehind = { ...own, outputs: [own.outputs[0], { ...own.outputs[1], consumed_by_tx: LIMITS }] };
    moves[REFILL] = listedBehind;
    try {
      const vaultLists: { current: [string, number] } = { current: [REFILL, 3] };
      const provider = indexer(vaultLists);
      expect(await addressReflects(provider, VAULT, REFILL)).toBe(false);
      vaultLists.current = [LIMITS, 0];
      expect(await addressReflects(provider, VAULT, REFILL)).toBe(true);
    } finally {
      moves[REFILL] = own;
    }
  });
});

describe("waiting for a transaction at an address", () => {
  // waitForTx's other callers rely on it, and the float top-up discloses what
  // each poll reads: only the address listing the transaction's own output
  // ends the wait, and each poll reads the transaction's outputs and then the
  // address's outputs, nothing else.
  it("keeps waiting while only the address's history names it, with two reads a poll", async () => {
    vi.useFakeTimers();
    const reads: string[] = [];
    const indexed = new Set<string>();
    const utxo = (address: string, txHash = REFILL) => ({ input: { txHash, outputIndex: 0 }, output: { address, amount: [] } });
    // The float's output from before, which it lists until its index takes the new one in.
    const earlier = utxo(FLOAT, "4d1e2c3b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f00f");
    const provider = {
      fetchUTxOs: async (hash: string) => {
        reads.push("tx outputs");
        return hash === REFILL ? [utxo(FLOAT)] : [];
      },
      fetchAddressUTxOs: async (address: string) => {
        reads.push("address outputs");
        return indexed.has(address) ? [earlier, utxo(address)] : [earlier];
      },
      get: async (url: string) => {
        reads.push(url);
        return [{ tx_hash: REFILL, tx_index: 0, block_height: 4_118_230, block_time: 1_796_990_000 }];
      },
      post: async (url: string) => {
        reads.push(url);
        return [];
      },
    } as unknown as ChainProvider;
    let landed = false;
    const waiting = waitForTx(provider, REFILL, FLOAT).then(() => {
      landed = true;
    });
    // Polls at 0, 3, 6 and 9 s.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(landed).toBe(false);
    expect(reads).toEqual(Array(4).fill(["tx outputs", "address outputs"]).flat());
    indexed.add(FLOAT);
    await vi.advanceTimersByTimeAsync(3_000);
    await waiting;
    expect(landed).toBe(true);
  });
});
