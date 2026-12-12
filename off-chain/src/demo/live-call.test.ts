import { KoiosProvider } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { MAX_READS } from "../chain-wait.js";
import { addressReflects } from "../node.js";
import { inputSpender, refillSeen, txLookup } from "./live-call.js";
import type { Seen } from "./live-round.js";

// A held refill is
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
  // A listed output as `txHash`, or `txHash#index` where the index matters.
  const utxoOf = (ref: string) => ({ input: { txHash: ref.slice(0, 64), outputIndex: Number(ref.split("#")[1] ?? 0) } });
  // A Blockfrost-compatible provider: `tx` answers the transaction's own path
  // (txs/<hash>), `listed` the address views. fetchTxInfo reads the outputs
  // path too; on preprod that second read can 404 after the first found it.
  // `history` holds an address's transactions, which it answers as
  // Blockfrost does a page of them from a block on, oldest first
  // (addresses/<a>/transactions?order=asc&from=<height>), and the block of
  // each (txs/<hash>) by `blocks` or else blockAt; `moves` holds a
  // transaction's inputs and outputs (txs/<hash>/utxos), each in Blockfrost's
  // shape. `world` replaces what it answers, as a rollback does.
  type Moves = { hash: string; inputs: Record<string, unknown>[]; outputs: Record<string, unknown>[] };
  type Row = { tx_hash: string; tx_index: number; block_height: number; block_time: number };
  type World = { listed: Record<string, string[] | "404">; history: Record<string, Row[]>; moves: Record<string, Moves>; blocks: Record<number, string> };
  // A block's hash on the chain the tests start from.
  const blockAt = (height: number) => height.toString(16).padStart(64, "b");
  const chain = (
    tx: () => Promise<{ hash?: unknown }>,
    listed: Record<string, string[] | "404">,
    history: Record<string, Row[]> = {},
    moves: Record<string, Moves> = {},
  ) => {
    const world: World = { listed, history, moves, blocks: {} };
    const c = {
      world,
      /** Called before each read is answered, as a rollback between two reads. */
      before: (_url: string) => {},
    get: async (url: string) => {
      c.before(url);
      const { history, moves } = world;
      if (url === `txs/${H}`) return tx();
      const own = /^txs\/([0-9a-f]{64})$/.exec(url)?.[1];
      if (own) {
        const t = Object.values(history).flat().find((r) => r.tx_hash === own);
        if (!t) throw notFound;
        return { hash: own, block: world.blocks[t.block_height] ?? blockAt(t.block_height), block_height: t.block_height, block_time: t.block_time, index: t.tx_index, valid_contract: true };
      }
      const m = /^txs\/([0-9a-f]{64})\/utxos$/.exec(url)?.[1];
      if (m) {
        if (!moves[m]) throw notFound;
        // Blockfrost names each output's spender, null while it is unspent.
        return { ...moves[m], outputs: moves[m].outputs.map((o) => ("consumed_by_tx" in o ? o : { ...o, consumed_by_tx: null })) };
      }
      // `from` is a block height, optionally with the index in that block to start at.
      const page = /^addresses\/(addr_test1[0-9a-z]+)\/transactions\?order=asc&count=(\d+)&page=(\d+)&from=(\d+)(?::(\d+))?$/.exec(url);
      if (page) {
        const [, a, count, n, from, index] = page.map((x, i) => (i === 1 ? x : Number(x ?? 0))) as [string, string, number, number, number, number];
        const rows = (history[a] ?? [])
          .filter((t) => t.block_height > from || (t.block_height === from && t.tx_index >= index))
          .sort((x, y) => x.block_height - y.block_height || x.tx_index - y.tx_index);
        return rows.slice((n - 1) * count, n * count);
      }
      throw new Error(`unexpected read ${url}`);
    },
    fetchTxInfo: () => Promise.reject(notFound),
    fetchAddressUTxOs: async (address: string) => {
      const l = world.listed[address] ?? [];
      if (l === "404") throw notFound;
      return l.map(utxoOf);
    },
    };
    return c;
  };
  const seen = (c: ReturnType<typeof chain>) => refillSeen(c as never, H, vault);

  it("is seen once the transaction and both addresses list what it left there, and neither lists what it spent", async () => {
    // The refill spent the vault's earlier continuation and a float output,
    // and paid the float (#0), the vault (#1) and the treasury (#2).
    const before = "4d1e2c3b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f00f";
    const refill: Moves = {
      hash: H,
      inputs: [
        { address: vault.address, tx_hash: before, output_index: 0, collateral: false, reference: false },
        { address: vault.deployment.float, tx_hash: "e0".repeat(32), output_index: 1, collateral: false, reference: false },
      ],
      outputs: [
        { address: vault.deployment.float, output_index: 0, collateral: false },
        { address: vault.address, output_index: 1, collateral: false },
        { address: "addr_test1qq9j9mc7lr4m0cat8gsnwt928j2ur3tc26emnmm8sx5ckz7j2sqsdnph3llu72g9ehwkg7v8pm88yfrphsq5nw6dacds4n4sr3", output_index: 2, collateral: false },
      ],
    };
    expect(await seen(chain(async () => ({ hash: H, valid_contract: true }), { [vault.address]: [`${H}#1`], [vault.deployment.float]: [`${H}#0`] }, {}, { [H]: refill }))).toBe(true);
    // A vault view that lists the refill's output beside the continuation it spent is from before that spend.
    expect(await seen(chain(async () => ({ hash: H, valid_contract: true }), { [vault.address]: [`${H}#1`, before], [vault.deployment.float]: [`${H}#0`] }, {}, { [H]: refill }))).toBe(null);
  });

  it("is unknown while an address view is still behind the transaction", async () => {
    expect(await seen(chain(async () => ({ hash: H, valid_contract: true }), { [vault.deployment.float]: [H] }))).toBe(null);
    expect(await seen(chain(async () => ({ hash: H, valid_contract: true }), { [vault.address]: [H] }))).toBe(null);
  });

  it("is unknown for an answer that does not name the transaction", async () => {
    const both = { [vault.address]: [H], [vault.deployment.float]: [H] };
    expect(await seen(chain(async () => ({}), both))).toBe(null);
    expect(await seen(chain(async () => ({ hash: "00".repeat(32) }), both))).toBe(null);
  });

  describe("once an output it made at the vault was spent", () => {
    // An owner's limits change
    // can spend the vault's continuation before the agent looks, and the
    // history index can name the refill while the outputs view still lists
    // what it spent. The refill H spent the vault's earlier continuation
    // (`before`) and a float output, and paid the float (#0), the vault (#1)
    // and the treasury (#2); the limits change spent H#1 and paid the vault again.
    const before = "4d1e2c3b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f00f";
    const floatInput = "e0d1c2b3a4958677685a4b3c2d1e0f1e0d1c2b3a4958677685a4b3c2d1e0f100";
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
    const found = async () => ({ hash: H, block: blockAt(4_118_230), block_height: 4_118_230, block_time: 1_796_990_000 + 4_118_230, index: 0, valid_contract: true });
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
      // 104 deposits someone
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
      const answers: boolean[] = [];
      const perCheck: number[] = [];
      while (answers.at(-1) !== true && answers.length < 40) {
        const before = reads.length;
        // One check of the vault's address: every read past its outputs (which this count leaves out).
        answers.push(await addressReflects(counted as never, vault.address, H));
        perCheck.push(reads.length - before);
      }
      expect(answers.at(-1)).toBe(true);
      expect(answers.length).toBeGreaterThan(2);
      expect(Math.max(...perCheck)).toBeLessThanOrEqual(MAX_READS);
    });

    it("goes on inside a block holding more of the address's transactions than three pages", async () => {
      // 350 deposits to
      // the vault's address in the block after the refill's, then the limits
      // change that spent its output; each check reads one page at most.
      const deposits = Array.from({ length: 350 }, (_, i) => `c${(i + 1).toString(16).padStart(63, "0")}`);
      const funding = "7ebfe491358b8f55175de60b78dd6b7972722623fac658b4ace3dde850610a8b";
      const spender = "5b1f0c3b5e6a7d8e9f00112233445566778899aabbccddeeff0011223344556b";
      const c = chain(
        found,
        { ...floatListsIt, [vault.address]: [spender] },
        { [vault.address]: [row(H, 4_118_230), ...deposits.map((d, i) => row(d, 4_118_231, i)), row(spender, 4_118_232)] },
        {
          [H]: refill,
          [spender]: { ...limitsChange, hash: spender },
          ...Object.fromEntries(deposits.map((d, i) => [d, { hash: d, inputs: [input(owner, funding, i + 2)], outputs: [out(vault.address, 0)] }])),
        },
      );
      const answers: Seen[] = [];
      while (answers.at(-1) !== true && answers.length < 120) answers.push(await seen(c));
      expect(answers.at(-1)).toBe(true);
    });

    it("starts over from the refill when a rollback replaced a block it had read", async () => {
      // A first check reads
      // past deposits in blocks a rollback then replaces; on the new chain an
      // owner's limits change two blocks after the refill spent its output,
      // a block the first check had already gone past.
      const deposits = Array.from({ length: 12 }, (_, i) => `e${(i + 1).toString(16).padStart(63, "0")}`);
      const funding = "7ebfe491358b8f55175de60b78dd6b7972722623fac658b4ace3dde850610a8b";
      const spender = "5b0f0c3b5e6a7d8e9f00112233445566778899aabbccddeeff0011223344556b";
      const c = chain(
        found,
        { ...floatListsIt, [vault.address]: deposits },
        { [vault.address]: [row(H, 4_118_230), ...deposits.map((d, i) => row(d, 4_118_231 + Math.floor(i / 3)))] },
        { [H]: refill, ...Object.fromEntries(deposits.map((d, i) => [d, { hash: d, inputs: [input(owner, funding, i + 2)], outputs: [out(vault.address, 0)] }])) },
      );
      expect(await seen(c)).toBe(null);
      Object.assign(c.world, {
        listed: { ...floatListsIt, [vault.address]: [spender] },
        history: { [vault.address]: [row(H, 4_118_230), row(spender, 4_118_232)] },
        moves: { [H]: refill, [spender]: { ...limitsChange, hash: spender } },
        blocks: Object.fromEntries([4_118_231, 4_118_232, 4_118_233, 4_118_234].map((h) => [h, h.toString(16).padStart(64, "c")])),
      });
      const answers: Seen[] = [];
      while (answers.at(-1) !== true && answers.length < 5) answers.push(await seen(c));
      expect(answers.at(-1)).toBe(true);
    });

    it("starts over when the block it stopped at was replaced by one at the same height holding the same deposit", async () => {
      // A rollback to the
      // refill's block, after which the deposit the last check stopped at is
      // included again at the same height and time, and an owner's limits
      // change that spent the refill's output lands in the block after the
      // refill, before where that check stopped.
      const deposits = ["a1", "a2", "a3"].map((p) => p.padEnd(64, "0"));
      const funding = "7ebfe491358b8f55175de60b78dd6b7972722623fac658b4ace3dde850610a8b";
      const spender = "5c0f0c3b5e6a7d8e9f00112233445566778899aabbccddeeff0011223344556c";
      const sent = (d: string, i: number): Moves => ({ hash: d, inputs: [input(owner, funding, i + 2)], outputs: [out(vault.address, 0)] });
      const c = chain(
        found,
        { ...floatListsIt, [vault.address]: deposits },
        { [vault.address]: [row(H, 4_118_230), ...deposits.map((d, i) => row(d, 4_118_231 + i))] },
        { [H]: refill, ...Object.fromEntries(deposits.map((d, i) => [d, sent(d, i)])) },
      );
      expect(await seen(c)).toBe(null);
      Object.assign(c.world, {
        listed: { ...floatListsIt, [vault.address]: [spender, deposits[2]!] },
        history: { [vault.address]: [row(H, 4_118_230), row(spender, 4_118_231), row(deposits[2]!, 4_118_233)] },
        moves: { [H]: refill, [spender]: { ...limitsChange, hash: spender }, [deposits[2]!]: sent(deposits[2]!, 2) },
        blocks: Object.fromEntries([4_118_231, 4_118_232, 4_118_233].map((h) => [h, h.toString(16).padStart(64, "c")])),
      });
      const answers: Seen[] = [];
      while (answers.at(-1) !== true && answers.length < 5) answers.push(await seen(c));
      expect(answers.at(-1)).toBe(true);
    });
    it("keeps no progress read across a rollback that came before its new frontier block was read", async () => {
      // The check reads the
      // history, then the chain rolls back to the refill's block, an owner's
      // limits change lands right after it, and the deposit the check
      // stopped at is included again at the same height, before the check
      // reads which block holds it.
      const deposits = ["b1", "b2", "b3"].map((p) => p.padEnd(64, "0"));
      const funding = "7ebfe491358b8f55175de60b78dd6b7972722623fac658b4ace3dde850610a8b";
      const spender = "5d0f0c3b5e6a7d8e9f00112233445566778899aabbccddeeff0011223344556d";
      const sent = (d: string, i: number): Moves => ({ hash: d, inputs: [input(owner, funding, i + 2)], outputs: [out(vault.address, 0)] });
      const c = chain(
        found,
        { ...floatListsIt, [vault.address]: deposits },
        { [vault.address]: [row(H, 4_118_230), ...deposits.map((d, i) => row(d, 4_118_231 + i))] },
        { [H]: refill, ...Object.fromEntries(deposits.map((d, i) => [d, sent(d, i)])) },
      );
      c.before = (url) => {
        if (url !== `txs/${deposits[2]}`) return;
        c.before = () => {};
        Object.assign(c.world, {
          listed: { ...floatListsIt, [vault.address]: [spender, deposits[2]!] },
          history: { [vault.address]: [row(H, 4_118_230), row(spender, 4_118_231), row(deposits[2]!, 4_118_233)] },
          moves: { [H]: refill, [spender]: { ...limitsChange, hash: spender }, [deposits[2]!]: sent(deposits[2]!, 2) },
          blocks: Object.fromEntries([4_118_231, 4_118_232, 4_118_233].map((h) => [h, h.toString(16).padStart(64, "c")])),
        });
      };
      const answers: Seen[] = [];
      while (answers.at(-1) !== true && answers.length < 5) answers.push(await seen(c));
      expect(answers).toEqual([null, true]);
    });

    it("starts over when a rollback after it checked where it stopped put a spender before that block", async () => {
      // The second check confirms the block it stopped at, then the chain rolls
      // back to the block after the refill's; on the new chain an owner's
      // limits change sits two blocks after the refill, before where the
      // check starts, and the deposits from there on come again at the same
      // heights, so the history the check reads twice agrees.
      const deposits = Array.from({ length: 12 }, (_, i) => `a${(i + 1).toString(16).padStart(63, "0")}`);
      const funding = "7ebfe491358b8f55175de60b78dd6b7972722623fac658b4ace3dde850610a8b";
      const spender = "5f0f0c3b5e6a7d8e9f00112233445566778899aabbccddeeff0011223344556f";
      const deposited = deposits.map((d, i) => row(d, 4_118_231 + i));
      const sent = Object.fromEntries(deposits.map((d, i) => [d, { hash: d, inputs: [input(owner, funding, i + 2)], outputs: [out(vault.address, 0)] }]));
      const c = chain(found, { ...floatListsIt, [vault.address]: deposits }, { [vault.address]: [row(H, 4_118_230), ...deposited] }, { [H]: refill, ...sent });
      expect(await seen(c)).toBe(null);
      let from = 0;
      c.before = (url) => {
        const at = /&from=(\d+)(?::\d+)?$/.exec(url)?.[1];
        if (!at || Number(at) === 4_118_230) return;
        from = Number(at);
        c.before = () => {};
        Object.assign(c.world, {
          listed: { ...floatListsIt, [vault.address]: [spender, ...deposits] },
          history: { [vault.address]: [row(H, 4_118_230), ...deposited.slice(0, 2), row(spender, 4_118_232, 1), ...deposited.slice(2)] },
          moves: { [H]: refill, [spender]: { ...limitsChange, hash: spender }, ...sent },
          blocks: Object.fromEntries(Array.from({ length: 12 }, (_, i) => 4_118_232 + i).map((h) => [h, h.toString(16).padStart(64, "c")])),
        });
      };
      const answers: Seen[] = [];
      while (answers.at(-1) !== true && answers.length < 10) answers.push(await seen(c));
      // The rollback came during the second check, from past the spender's block.
      expect(from).toBeGreaterThan(4_118_232);
      expect(answers.at(-1)).toBe(true);
    });

    it("keeps no place in a block that a replacement holding the same transactions at other indexes took over", async () => {
      // Six transactions at the vault's address in the block after the
      // refill's, the last a limits change that spent its output; the check
      // reads four, then the block is replaced, before the check reads the
      // block's hash, by one holding the same six at lower indexes.
      const funding = "7ebfe491358b8f55175de60b78dd6b7972722623fac658b4ace3dde850610a8b";
      const spender = "5c1f0c3b5e6a7d8e9f00112233445566778899aabbccddeeff0011223344556c";
      const deposits = Array.from({ length: 5 }, (_, i) => `b${(i + 1).toString(16).padStart(63, "0")}`);
      const inBlock = (first: number) => [...deposits, spender].map((d, i) => row(d, 4_118_231, first + i));
      const c = chain(
        found,
        { ...floatListsIt, [vault.address]: [spender] },
        { [vault.address]: [row(H, 4_118_230), ...inBlock(10)] },
        {
          [H]: refill,
          [spender]: { ...limitsChange, hash: spender },
          ...Object.fromEntries(deposits.map((d, i) => [d, { hash: d, inputs: [input(owner, funding, i + 2)], outputs: [out(vault.address, 0)] }])),
        },
      );
      c.before = (url) => {
        if (url !== `txs/${deposits[0]}`) return;
        c.before = () => {};
        Object.assign(c.world, { history: { [vault.address]: [row(H, 4_118_230), ...inBlock(0)] }, blocks: { [4_118_231]: (4_118_231).toString(16).padStart(64, "c") } });
      };
      const answers: Seen[] = [];
      while (answers.at(-1) !== true && answers.length < 6) answers.push(await seen(c));
      expect(answers.at(-1)).toBe(true);
    });

    it("keeps its progress when the read of where it stopped fails", async () => {
      // 30 deposits came
      // between the refill and the limits change that spent its output, and
      // every other check's read of the block it stopped at times out.
      const deposits = Array.from({ length: 30 }, (_, i) => `f${(i + 1).toString(16).padStart(63, "0")}`);
      const funding = "7ebfe491358b8f55175de60b78dd6b7972722623fac658b4ace3dde850610a8b";
      const spender = "5e0f0c3b5e6a7d8e9f00112233445566778899aabbccddeeff0011223344556e";
      const c = chain(
        found,
        { ...floatListsIt, [vault.address]: [spender, ...deposits] },
        { [vault.address]: [row(H, 4_118_230), ...deposits.map((d, i) => row(d, 4_118_231 + i)), row(spender, 4_118_261)] },
        {
          [H]: refill,
          [spender]: { ...limitsChange, hash: spender },
          ...Object.fromEntries(deposits.map((d, i) => [d, { hash: d, inputs: [input(owner, funding, i + 2)], outputs: [out(vault.address, 0)] }])),
        },
      );
      let check = 0;
      let failed = check;
      const get = c.get;
      c.get = async (url: string) => {
        // A check that goes on first reads the block where the last one stopped.
        if (/^txs\/f[0-9a-f]{63}$/.test(url) && check % 2 === 0 && failed !== check) {
          failed = check;
          throw JSON.stringify({ code: "ETIMEDOUT", message: "timeout" });
        }
        return get(url);
      };
      const answers: Seen[] = [];
      while (answers.at(-1) !== true && answers.length < 40) {
        check++;
        answers.push(await seen(c));
      }
      expect(answers.at(-1)).toBe(true);
    });
  });

  it("is unknown when the transaction is found but a later read answers 404", async () => {
    expect(await seen(chain(async () => ({ hash: H, valid_contract: true }), { [vault.address]: "404", [vault.deployment.float]: [H] }))).toBe(null);
  });

  // Yaci's store answers txs/<hash> with `invalid` in place of
  // valid_contract (read from a devnet's own answer for a landed transfer).
  it("reads the scripts' outcome from a store that names it invalid instead", async () => {
    expect(await txLookup(chain(async () => ({ hash: H, invalid: false }), {}) as never, H)).toBe(true);
    expect(await txLookup(chain(async () => ({ hash: H, invalid: true }), {}) as never, H)).toBe("failed");
    expect(await txLookup(chain(async () => ({ hash: H }), {}) as never, H)).toBe(null);
  });

  it("is absent only for the provider's 404 for the transaction", async () => {
    expect(await seen(chain(() => Promise.reject(notFound), {}))).toBe(false);
    expect(await seen(chain(() => Promise.reject(JSON.stringify({ code: "ETIMEDOUT", message: "timeout" })), {}))).toBe(null);
  });
});

describe("one transaction's own lookup on Koios", () => {
  // Koios answers tx_info
  // for an unknown hash with an empty list, which is a plain "none".
  const H = "72f95fe34336b7bcecb53daad2515266aa44c6c258abec795e84008f2621a0ab";
  const koios = (answer: () => Promise<unknown>) =>
    Object.assign(Object.create(KoiosProvider.prototype) as KoiosProvider, {
      post: async (url: string, body: unknown) => {
        if (url !== "tx_info" || JSON.stringify(body) !== JSON.stringify({ _tx_hashes: [H] })) throw new Error(`unexpected read ${url}`);
        return answer();
      },
    });
  // A row's valid_contract says whether its scripts passed: a transaction
  // whose scripts failed moved only its collateral.
  it("is absent for an empty answer, seen for its own valid row, failed for its own row whose scripts failed, and unknown for anything else", async () => {
    expect(await txLookup(koios(async () => []), H)).toBe(false);
    expect(await txLookup(koios(async () => [{ tx_hash: H, valid_contract: true }]), H)).toBe(true);
    expect(await txLookup(koios(async () => [{ tx_hash: H, valid_contract: false }]), H)).toBe("failed");
    // A row without valid_contract: Mesh's own lookup reads it from the
    // transaction's bytes (fetchTxInfo), and only when that cannot say either
    // is it unknown.
    expect(await txLookup(koios(async () => [{ tx_hash: H }]), H)).toBe(null);
    const fromBytes = (validContract: unknown) => Object.assign(koios(async () => [{ tx_hash: H }]), { fetchTxInfo: async (h: string) => ({ hash: h, validContract }) });
    expect(await txLookup(fromBytes(true), H)).toBe(true);
    expect(await txLookup(fromBytes(false), H)).toBe("failed");
    expect(await txLookup(fromBytes(undefined), H)).toBe(null);
    expect(await txLookup(koios(async () => ({ error: "x" })), H)).toBe(null);
    expect(await txLookup(koios(() => Promise.reject(JSON.stringify({ code: "ETIMEDOUT" }))), H)).toBe(null);
  });
});

describe("a held refill read through Koios", () => {
  // Koios lists an address's
  // transactions with no order within a block, so a transaction that spent
  // the refill's output there is proof once its inputs show it, wherever
  // Koios lists it, and so is one that spent that one's in turn.
  const H = "72f95fe34336b7bcecb53daad2515266aa44c6c258abec795e84008f2621a0ab";
  const vault = {
    address: "addr_test1wrlw8asdqxyadraws5van7x6fjyslfymlrxdnwvltr9nylsdlcvge",
    deployment: { float: "addr_test1qr8vd00v2dx920wxdyumtmexknd6lm59mhnjua60lchhapwww2erkn9ddulwh8cp598fa82m7drm68h7uc6s9pzy6vxq5h58s2" },
  };
  const owner = "addr_test1qqskwgtje6afr6rjcg74lahuju8m6h7m023ujs3xje5qpjfdqfascgs7l3xh40twlklr05t6sz0u7glpz8kwf0axjpsqpnxwut";
  const before = "4d1e2c3b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f00f";
  const funding = "7ebfe491358b8f55175de60b78dd6b7972722623fac658b4ace3dde850610a8b";
  // Two limits changes in the refill's block: the first spent the refill's
  // vault output, the second the first's. Koios's ascending order by hash
  // lists the second before the refill and the first after it.
  const limits = "9c1f0c3b5e6a7d8e9f00112233445566778899aabbccddeeff00112233445566";
  const limitsAgain = "1b2f0c3b5e6a7d8e9f00112233445566778899aabbccddeeff00112233445577";
  // tx_info names a transaction's block by hash and height, with tx_timestamp;
  // address_txs gives block_height and block_time, and no block hash.
  const at = (height: number) => ({ block_hash: height.toString(16).padStart(64, "3"), block_height: height, tx_timestamp: 1_796_990_000 + height, valid_contract: true });
  const listedAt = (height: number) => ({ epoch_no: 155, block_height: height, block_time: 1_796_990_000 + height });
  const toVault = (i: number) => ({ tx_index: i, payment_addr: { bech32: vault.address } });
  // tx_info's shape with _inputs.
  const info: Record<string, Record<string, unknown>> = {
    [H]: {
      tx_hash: H, ...at(4_118_230), tx_block_index: 3,
      inputs: [{ tx_hash: before, tx_index: 0 }],
      outputs: [{ tx_index: 0, payment_addr: { bech32: vault.deployment.float } }, toVault(1)],
    },
    [limits]: {
      tx_hash: limits, ...at(4_118_230), tx_block_index: 5,
      inputs: [{ tx_hash: H, tx_index: 1 }, { tx_hash: funding, tx_index: 1 }],
      outputs: [toVault(0), { tx_index: 1, payment_addr: { bech32: owner } }],
    },
    [limitsAgain]: {
      tx_hash: limitsAgain, ...at(4_118_230), tx_block_index: 6,
      inputs: [{ tx_hash: limits, tx_index: 0 }, { tx_hash: funding, tx_index: 2 }],
      outputs: [toVault(0), { tx_index: 1, payment_addr: { bech32: owner } }],
    },
  };
  type Listed = { tx_hash: string; epoch_no: number; block_height: number; block_time: number };
  /**
   * Koios over these transactions: tx_info from `info`, and address_txs as
   * Koios answers it, from `_after_block_height` on (inclusive), newest first
   * unless the request orders it, at most 1,000 rows a response, paged by
   * offset and limit.
   */
  const koiosOver = (history: Listed[], vaultLists: string) =>
    Object.assign(Object.create(KoiosProvider.prototype) as KoiosProvider, {
      post: async (url: string, body: { _tx_hashes?: string[]; _addresses?: string[]; _after_block_height?: number; _utxo_refs?: string[] }) => {
        if (url === "tx_info") return (body._tx_hashes ?? []).map((h) => info[h]).filter(Boolean);
        // Koios's utxo_info for outputs nothing spent since.
        if (url === "utxo_info") return (body._utxo_refs ?? []).map((ref) => ({ tx_hash: ref.slice(0, 64), tx_index: Number(ref.slice(65)), is_spent: false }));
        const [path, query = ""] = url.split("?");
        if (path === "address_txs" && body._addresses?.[0] === vault.address) {
          const q = new URLSearchParams(query);
          const after = history.filter((t) => t.block_height >= body._after_block_height!);
          const rows =
            q.get("order") === "block_height.asc,tx_hash.asc"
              ? after.sort((x, y) => x.block_height - y.block_height || (x.tx_hash < y.tx_hash ? -1 : 1))
              : after.sort((x, y) => y.block_height - x.block_height);
          const offset = Number(q.get("offset") ?? 0);
          return rows.slice(offset, offset + Math.min(Number(q.get("limit") ?? 1000), 1000));
        }
        throw new Error(`unexpected read ${url}`);
      },
      fetchAddressUTxOs: async (address: string) =>
        (address === vault.address ? [`${vaultLists}#0`] : [`${H}#0`]).map((ref) => ({ input: { txHash: ref.slice(0, 64), outputIndex: Number(ref.slice(65)) } })),
    });
  const sameBlock: Listed[] = [limits, H, limitsAgain].map((tx_hash) => ({ tx_hash, ...listedAt(4_118_230) }));

  it("is seen when transactions of its own block spent its output and then that one's, listed before what they spent", async () => {
    expect(await refillSeen(koiosOver(sameBlock, limitsAgain) as never, H, vault)).toBe(true);
  });

  // Koios can list a transaction before the one whose output
  // it spends, and omit valid_contract from both answers; its validity is
  // then read (fetchTxInfo, from the matching tx_cbor) once it spends a
  // followed output, not only when first read.
  it("reads a same-block descendant's validity once its parent makes it relevant, when Koios omits it", async () => {
    const { valid_contract: _v1, ...limitsRow } = info[limits]!;
    const { valid_contract: _v2, ...againRow } = info[limitsAgain]!;
    const k = koiosOver(sameBlock, limitsAgain);
    const post = k.post.bind(k);
    Object.assign(k, {
      post: (url: string, body: { _tx_hashes?: string[] }) =>
        url === "tx_info" && body._tx_hashes?.[0] === limits ? Promise.resolve([limitsRow]) : url === "tx_info" && body._tx_hashes?.[0] === limitsAgain ? Promise.resolve([againRow]) : post(url, body as never),
      fetchTxInfo: async (hash: string) => ({ hash, validContract: true }),
    });
    expect(await addressReflects(k as never, vault.address, H)).toBe(true);
  });

  // Koios's utxo_info must say an output is unspent; a row
  // that leaves is_spent out says nothing.
  it("is not seen while Koios's utxo_info leaves out whether the listed output is spent", async () => {
    const k = koiosOver(sameBlock, limitsAgain);
    const post = k.post.bind(k);
    Object.assign(k, {
      post: async (url: string, body: { _utxo_refs?: string[] }) =>
        url === "utxo_info" ? (body._utxo_refs ?? []).map((ref) => ({ tx_hash: ref.slice(0, 64), tx_index: Number(ref.slice(65)) })) : post(url, body as never),
    });
    expect(await addressReflects(k as never, vault.address, H)).toBe(false);
  });

  // A transaction that spends a followed output but whose
  // outcome lookup does not find it yet is asked again, and the search does
  // not pass its block meanwhile: its continuation is what a later block's
  // transaction spends.
  it("does not pass a block while a transaction in it that spends a followed output has an unknown outcome", async () => {
    const spender = "3d2f0c3b5e6a7d8e9f00112233445566778899aabbccddeeff00112233445599";
    const { valid_contract: _v, ...limitsRow } = info[limits]!;
    info[spender] = { ...info[limitsAgain], tx_hash: spender, ...at(4_118_231), inputs: [{ tx_hash: limits, tx_index: 0 }, { tx_hash: funding, tx_index: 7 }] };
    const k = koiosOver([{ tx_hash: H, ...listedAt(4_118_230) }, { tx_hash: limits, ...listedAt(4_118_230) }, { tx_hash: spender, ...listedAt(4_118_231) }], spender);
    const post = k.post.bind(k);
    // The outcome lookup (tx_info without inputs) does not find the limits change at first.
    let lookups = 0;
    Object.assign(k, {
      post: async (url: string, body: { _tx_hashes?: string[]; _inputs?: boolean }) => {
        if (url === "tx_info" && body._tx_hashes?.[0] === limits) return body._inputs ? [limitsRow] : lookups++ === 0 ? [] : [{ ...limitsRow, valid_contract: true }];
        return post(url, body as never);
      },
    });
    expect(await addressReflects(k as never, vault.address, H)).toBe(false);
    expect(await addressReflects(k as never, vault.address, H)).toBe(true);
  });

  // Every request a check makes counts against its bound,
  // Koios's validity fallback included (Mesh's fetchTxInfo: tx_info, then
  // tx_cbor). Eight owner limits changes in a row, each spending the
  // vault output of the one before, in blocks after the refill's, each
  // answered without valid_contract.
  it("keeps each check within its request bound when every followed transaction needs Koios's validity fallback", async () => {
    const chainOf = Array.from({ length: 8 }, (_, i) => `${(i + 1).toString(16)}c${"0".repeat(61)}a`.slice(0, 64));
    chainOf.forEach((tx_hash, i) => {
      info[tx_hash] = {
        tx_hash, block_hash: (4_118_240 + i).toString(16).padStart(64, "3"), block_height: 4_118_240 + i, tx_timestamp: 1_796_990_000 + 4_118_240 + i, tx_block_index: 0,
        inputs: [{ tx_hash: i === 0 ? H : chainOf[i - 1], tx_index: i === 0 ? 1 : 0 }, { tx_hash: funding, tx_index: 10 + i }],
        outputs: [toVault(0), { tx_index: 1, payment_addr: { bech32: owner } }],
      };
    });
    const k = koiosOver([{ tx_hash: H, ...listedAt(4_118_230) }, ...chainOf.map((tx_hash, i) => ({ tx_hash, ...listedAt(4_118_240 + i) }))], chainOf.at(-1)!);
    const post = k.post.bind(k);
    let requests = 0;
    Object.assign(k, {
      post: (url: string, body: never) => (requests++, post(url, body)),
      fetchTxInfo: async (hash: string) => ((requests += 2), { hash, validContract: true }),
    });
    const answers: boolean[] = [];
    const perCheck: number[] = [];
    while (answers.at(-1) !== true && answers.length < 40) {
      const before = requests;
      answers.push(await addressReflects(k as never, vault.address, H));
      perCheck.push(requests - before);
    }
    expect(answers.at(-1)).toBe(true);
    expect(Math.max(...perCheck)).toBeLessThanOrEqual(MAX_READS);
  });

  it("goes on across checks to a spender past 20 deposits, on an address whose newest 1,000 transactions came after it", async () => {
    // 20 deposits to the
    // vault's address between the refill and the limits change that spent
    // its output, more than one check reads, and 1,200 after it; Koios's
    // first answer, newest first, would hold neither the refill nor its spender.
    const spender = "2a1f0c3b5e6a7d8e9f00112233445566778899aabbccddeeff00112233445588";
    info[spender] = { ...info[limits], tx_hash: spender, ...at(4_118_251) };
    const deposit = (i: number, height: number): Listed => {
      const tx_hash = `d${(i + 1).toString(16).padStart(63, "0")}`;
      info[tx_hash] = { tx_hash, ...at(height), tx_block_index: 0, inputs: [{ tx_hash: funding, tx_index: i + 3 }], outputs: [toVault(0)] };
      return { tx_hash, ...listedAt(height) };
    };
    const earlier = Array.from({ length: 20 }, (_, i) => deposit(i, 4_118_231 + i));
    const later = Array.from({ length: 1200 }, (_, i) => deposit(20 + i, 4_118_252 + Math.floor(i / 6)));
    const koios = koiosOver([{ tx_hash: H, ...listedAt(4_118_230) }, ...earlier, { tx_hash: spender, ...listedAt(4_118_251) }, ...later], spender);
    const answers: Seen[] = [];
    while (answers.at(-1) !== true && answers.length < 20) answers.push(await refillSeen(koios as never, H, vault));
    expect(answers.at(-1)).toBe(true);
    expect(answers.length).toBeGreaterThan(2);
  });
});

// A held transaction lapses when its input is spent by
// another transaction, so only an actual transaction hash names that spender.
describe("who spent a held transaction's input, on a Blockfrost-shaped index", () => {
  const TX = "4d1e2c3b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f00f";
  const SPENDER = "9c1f0c3b5e6a7d8e9f00112233445566778899aabbccddeeff00112233445566";
  const index = (consumed_by_tx: unknown) => ({ get: async () => ({ hash: TX, outputs: [{ output_index: 0, consumed_by_tx }] }) });

  it("is the transaction the index names, none when it says unspent, and unknown for any other answer", async () => {
    expect(await inputSpender(index(SPENDER) as never, `${TX}#0`)).toBe(SPENDER);
    expect(await inputSpender(index(null) as never, `${TX}#0`)).toBe(null);
    for (const other of ["", "spent", SPENDER.slice(0, 63), 1]) expect(await inputSpender(index(other) as never, `${TX}#0`)).toBeUndefined();
  });
});
