import { KoiosProvider } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { refillSeen, txLookup } from "./live-call.js";

// Review finding reconcile-refill-before-reading-spend-state: a held refill is
// released as landed only once the next decision's reads can see it.
describe("whether a held refill is seen", () => {
  const H = "72f95fe34336b7bcecb53daad2515266aa44c6c258abec795e84008f2621a0ab";
  // agent-3 on preprod: its vault and its float.
  const vault = {
    address: "addr_test1wrlw8asdqxyadraws5van7x6fjyslfymlrxdnwvltr9nylsdlcvge",
    deployment: { float: "addr_test1qr8vd00v2dx920wxdyumtmexknd6lm59mhnjua60lchhapwww2erkn9ddulwh8cp598fa82m7drm68h7uc6s9pzy6vxq5h58s2" },
  };
  // What Mesh throws (parseHttpError's JSON text) for a lookup the provider answered 404.
  const notFound = JSON.stringify({ data: { status_code: 404, error: "Not Found" }, headers: {}, status: 404 });
  const utxoOf = (txHash: string) => ({ input: { txHash, outputIndex: 0 } });
  // A Blockfrost-compatible provider: `tx` answers the transaction's own path
  // (txs/<hash>), `listed` the address views. fetchTxInfo reads the outputs
  // path too; on preprod that second read can 404 after the first found it.
  // `history` holds an address's transactions, which it answers as
  // Blockfrost does a page of them from a block on, oldest first
  // (addresses/<a>/transactions?order=asc&from=<height>), and `moves` a
  // transaction's inputs and outputs (txs/<hash>/utxos), each in Blockfrost's shape.
  type Moves = { hash: string; inputs: Record<string, unknown>[]; outputs: Record<string, unknown>[] };
  const chain = (
    tx: () => Promise<{ hash?: unknown }>,
    listed: Record<string, string[] | "404">,
    history: Record<string, { tx_hash: string; tx_index: number; block_height: number; block_time: number }[]> = {},
    moves: Record<string, Moves> = {},
  ) => ({
    get: async (url: string) => {
      if (url === `txs/${H}`) return tx();
      const m = /^txs\/([0-9a-f]{64})\/utxos$/.exec(url)?.[1];
      if (m) {
        if (!moves[m]) throw notFound;
        return moves[m];
      }
      const page = /^addresses\/(addr_test1[0-9a-z]+)\/transactions\?order=asc&count=(\d+)&page=(\d+)&from=(\d+)$/.exec(url);
      if (page) {
        const [, a, count, n, from] = page.map((x, i) => (i === 1 ? x : Number(x))) as [string, string, number, number, number];
        const rows = (history[a] ?? []).filter((t) => t.block_height >= from).sort((x, y) => x.block_height - y.block_height || x.tx_index - y.tx_index);
        return rows.slice((n - 1) * count, n * count);
      }
      throw new Error(`unexpected read ${url}`);
    },
    fetchTxInfo: () => Promise.reject(notFound),
    fetchAddressUTxOs: async (address: string) => {
      const l = listed[address] ?? [];
      if (l === "404") throw notFound;
      return l.map(utxoOf);
    },
  });
  const seen = (c: ReturnType<typeof chain>) => refillSeen(c as never, H, vault);

  it("is seen once the transaction and both addresses list it", async () => {
    expect(await seen(chain(async () => ({ hash: H }), { [vault.address]: [H], [vault.deployment.float]: [H] }))).toBe(true);
  });

  it("is unknown while an address view is still behind the transaction", async () => {
    expect(await seen(chain(async () => ({ hash: H }), { [vault.deployment.float]: [H] }))).toBe(null);
    expect(await seen(chain(async () => ({ hash: H }), { [vault.address]: [H] }))).toBe(null);
  });

  it("is unknown for an answer that does not name the transaction", async () => {
    const both = { [vault.address]: [H], [vault.deployment.float]: [H] };
    expect(await seen(chain(async () => ({}), both))).toBe(null);
    expect(await seen(chain(async () => ({ hash: "00".repeat(32) }), both))).toBe(null);
  });

  describe("once an output it made at the vault was spent", () => {
    // Review findings recognize-indexed-then-spent-refill and
    // distinguish-spent-output-from-lagging-index: an owner's limits change
    // can spend the vault's continuation before the agent looks, and the
    // history index can name the refill while the outputs view still lists
    // what it spent. The refill H spent the vault's earlier continuation
    // (`before`) and a float output, and paid the float (#0), the vault (#1)
    // and the treasury (#2); the limits change spent H#1 and paid the vault again.
    const before = "4d1e2c3b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f00f";
    const floatInput = "e0d1c2b3a4958677685a4b3c2d1e0f1e0d1c2b3a4958677685a4b3c2d1e0f10";
    const limits = "9c1f0c3b5e6a7d8e9f00112233445566778899aabbccddeeff00112233445566";
    const treasury = "addr_test1qq9j9mc7lr4m0cat8gsnwt928j2ur3tc26emnmm8sx5ckz7j2sqsdnph3llu72g9ehwkg7v8pm88yfrphsq5nw6dacds4n4sr3";
    // An owner wallet's change: any key address of the owner's.
    const owner = "addr_test1qqskwgtje6afr6rjcg74lahuju8m6h7m023ujs3xje5qpjfdqfascgs7l3xh40twlklr05t6sz0u7glpz8kwf0axjpsqpnxwut";
    const input = (address: string, tx_hash: string, output_index: number) => ({ address, tx_hash, output_index, collateral: false, reference: false });
    const out = (address: string, output_index: number) => ({ address, output_index, collateral: false });
    const refill: Moves = {
      hash: H,
      inputs: [input(vault.address, before, 0), input(vault.deployment.float, floatInput, 1)],
      outputs: [out(vault.deployment.float, 0), out(vault.address, 1), out(treasury, 2)],
    };
    const limitsChange: Moves = {
      hash: limits,
      inputs: [input(vault.address, H, 1), input(owner, "7ebfe491358b8f55175de60b78dd6b7972722623fac658b4ace3dde850610a8b", 1)],
      outputs: [out(vault.address, 0), out(owner, 1)],
    };
    const row = (tx_hash: string, block_height: number, tx_index = 0) => ({ tx_hash, tx_index, block_height, block_time: 1_796_990_000 + block_height });
    // Preprod block heights near this demo's runs, the limits change two blocks after the refill.
    const found = async () => ({ hash: H, block_height: 4_118_230, index: 0 });
    const both = { [vault.address]: [row(limits, 4_118_232), row(H, 4_118_230), row(before, 4_118_190)] };
    const floatListsIt = { [vault.deployment.float]: [H] };

    it("is seen when the address lists the output of a later transaction that spent the refill's output there", async () => {
      expect(
        await seen(chain(found, { ...floatListsIt, [vault.address]: [limits] }, both, { [H]: refill, [limits]: limitsChange })),
      ).toBe(true);
    });

    it("is unknown while the outputs view still lists the input the refill spent, though the history names the refill", async () => {
      const historyAhead = { [vault.address]: [row(H, 4_118_230), row(before, 4_118_190)] };
      expect(await seen(chain(found, { ...floatListsIt, [vault.address]: [before] }, historyAhead, { [H]: refill }))).toBe(null);
    });

    it("is unknown when the outputs read fails, which Mesh answers with an empty list, though the history names the refill", async () => {
      expect(await seen(chain(found, { ...floatListsIt, [vault.address]: [] }, both, { [H]: refill, [limits]: limitsChange }))).toBe(null);
    });

    it("is unknown when the history names no transaction that spent the refill's output there", async () => {
      // The history index has not reached the limits change yet; a deposit
      // someone sent to the vault's address after the refill spent nothing of it.
      const deposit = "b7a6c5d4e3f20112233445566778899aabbccddeeff00112233445566778899a";
      const sentToVault: Moves = { hash: deposit, inputs: [input(owner, "7ebfe491358b8f55175de60b78dd6b7972722623fac658b4ace3dde850610a8b", 0)], outputs: [out(vault.address, 0), out(owner, 1)] };
      const historyBehind = { [vault.address]: [row(deposit, 4_118_231), row(H, 4_118_230), row(before, 4_118_190)] };
      expect(
        await seen(chain(found, { ...floatListsIt, [vault.address]: [limits, deposit] }, historyBehind, { [H]: refill, [deposit]: sentToVault })),
      ).toBe(null);
    });

    it("is unknown when the history does not name the refill", async () => {
      const historyBehind = { [vault.address]: [row(before, 4_118_190)] };
      expect(
        await seen(chain(found, { ...floatListsIt, [vault.address]: [limits] }, historyBehind, { [H]: refill, [limits]: limitsChange })),
      ).toBe(null);
    });
  
    it("goes on where its last check stopped, past its read bound and the history's first page", async () => {
      // Review finding advance-bounded-refill-search: 104 deposits someone
      // sent to the vault's address came between the refill and the limits
      // change that spent its output, more than one check reads and more
      // than Blockfrost's first page of the address's history holds.
      const deposits = Array.from({ length: 104 }, (_, i) => `d${(i + 1).toString(16).padStart(63, "0")}`);
      const funding = "7ebfe491358b8f55175de60b78dd6b7972722623fac658b4ace3dde850610a8b";
      const sentToVault = (hash: string, i: number): Moves => ({ hash, inputs: [input(owner, funding, i + 2)], outputs: [out(vault.address, 0)] });
      // A limits change of its own, so no earlier test's reading of one is reused.
      const spender = "5a0f0c3b5e6a7d8e9f00112233445566778899aabbccddeeff0011223344556a";
      const history = { [vault.address]: [row(before, 4_118_190), row(H, 4_118_230), ...deposits.map((d, i) => row(d, 4_118_231 + Math.floor(i / 4), i % 4)), row(spender, 4_118_260)] };
      const moves = { [H]: refill, [spender]: { ...limitsChange, hash: spender }, ...Object.fromEntries(deposits.map((d, i) => [d, sentToVault(d, i)])) };
      const c = chain(found, { ...floatListsIt, [vault.address]: [spender, ...deposits] }, history, moves);
      const reads: string[] = [];
      const counted = { ...c, get: async (url: string) => (reads.push(url), c.get(url)) };
      const answers: (boolean | null)[] = [];
      const perCheck: number[] = [];
      while (answers.at(-1) !== true && answers.length < 20) {
        const before = reads.length;
        answers.push(await refillSeen(counted as never, H, vault));
        // Past the refill's own lookup: history pages and later transactions.
        perCheck.push(reads.slice(before).filter((u) => u.includes("/transactions?") || (u.endsWith("/utxos") && !u.includes(H))).length);
      }
      expect(answers.at(-1)).toBe(true);
      expect(answers.slice(0, -1).every((a) => a === null)).toBe(true);
      expect(Math.max(...perCheck)).toBeLessThanOrEqual(10);
      // Each later transaction is read once, however many checks it took.
      const txReads = reads.filter((u) => u.endsWith("/utxos") && !u.includes(H));
      expect(new Set(txReads).size).toBe(txReads.length);
      expect(txReads).toHaveLength(deposits.length + 1);
    });
  });

  it("is unknown when the transaction is found but a later read answers 404", async () => {
    expect(await seen(chain(async () => ({ hash: H }), { [vault.address]: "404", [vault.deployment.float]: [H] }))).toBe(null);
  });

  it("is absent only for the provider's 404 for the transaction", async () => {
    expect(await seen(chain(() => Promise.reject(notFound), {}))).toBe(false);
    expect(await seen(chain(() => Promise.reject(JSON.stringify({ code: "ETIMEDOUT", message: "timeout" })), {}))).toBe(null);
  });
});

describe("one transaction's own lookup on Koios", () => {
  // Review finding retire-unanswered-koios-requests: Koios answers tx_info
  // for an unknown hash with an empty list, which is a plain "none".
  const H = "72f95fe34336b7bcecb53daad2515266aa44c6c258abec795e84008f2621a0ab";
  const koios = (answer: () => Promise<unknown>) =>
    Object.assign(Object.create(KoiosProvider.prototype) as KoiosProvider, {
      post: async (url: string, body: unknown) => {
        if (url !== "tx_info" || JSON.stringify(body) !== JSON.stringify({ _tx_hashes: [H] })) throw new Error(`unexpected read ${url}`);
        return answer();
      },
    });
  it("is absent for an empty answer, seen for its own row, and unknown for anything else", async () => {
    expect(await txLookup(koios(async () => []), H)).toBe(false);
    expect(await txLookup(koios(async () => [{ tx_hash: H }]), H)).toBe(true);
    expect(await txLookup(koios(async () => ({ error: "x" })), H)).toBe(null);
    expect(await txLookup(koios(() => Promise.reject(JSON.stringify({ code: "ETIMEDOUT" }))), H)).toBe(null);
  });
});
