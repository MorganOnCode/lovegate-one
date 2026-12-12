import { KoiosProvider } from "@meshsdk/core";
import { addressReflects } from "agentic-defi-off-chain";
import { describe, expect, it } from "vitest";

// The console makes its Koios provider from its own Mesh install, and the
// linked off-chain package must read it with Koios's calls (tx_info,
// address_txs), not Blockfrost's paths, to see a refill whose vault output an
// owner's limits change spent.

const H = "72f95fe34336b7bcecb53daad2515266aa44c6c258abec795e84008f2621a0ab";
const LIMITS = "9c1f0c3b5e6a7d8e9f00112233445566778899aabbccddeeff00112233445566";
const BEFORE = "4d1e2c3b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f00f";
const FUNDING = "7ebfe491358b8f55175de60b78dd6b7972722623fac658b4ace3dde850610a8b";
// agent-3's vault on preprod, and an owner wallet's change address.
const VAULT = "addr_test1wrlw8asdqxyadraws5van7x6fjyslfymlrxdnwvltr9nylsdlcvge";
const OWNER = "addr_test1qqskwgtje6afr6rjcg74lahuju8m6h7m023ujs3xje5qpjfdqfascgs7l3xh40twlklr05t6sz0u7glpz8kwf0axjpsqpnxwut";
// tx_info's shape with _inputs: the refill paid the vault (#1); the limits change, two blocks on, spent that.
const block = (height: number) => ({ block_hash: height.toString(16).padStart(64, "3"), block_height: height, tx_timestamp: 1_796_990_000 + height, valid_contract: true });
const info: Record<string, unknown> = {
  [H]: { tx_hash: H, ...block(4_118_230), inputs: [{ tx_hash: BEFORE, tx_index: 0 }], outputs: [{ tx_index: 1, payment_addr: { bech32: VAULT } }] },
  [LIMITS]: {
    tx_hash: LIMITS,
    ...block(4_118_232),
    inputs: [{ tx_hash: H, tx_index: 1 }, { tx_hash: FUNDING, tx_index: 1 }],
    outputs: [{ tx_index: 0, payment_addr: { bech32: VAULT } }, { tx_index: 1, payment_addr: { bech32: OWNER } }],
  },
};

describe("a Koios provider the console made", () => {
  it("is read with Koios's calls by the off-chain package's refill wait", async () => {
    const paths: string[] = [];
    const koios = Object.assign(Object.create(KoiosProvider.prototype) as KoiosProvider, {
      post: async (url: string, body: { _tx_hashes?: string[]; _utxo_refs?: string[] }) => {
        paths.push(url.split("?")[0]!);
        if (url === "tx_info") return (body._tx_hashes ?? []).map((h) => info[h]).filter(Boolean);
        // Koios's own answer for whether listed outputs were spent since.
        if (url === "utxo_info") return (body._utxo_refs ?? []).map((ref) => ({ tx_hash: ref.slice(0, 64), tx_index: Number(ref.slice(65)), is_spent: false }));
        if (url.startsWith("address_txs?")) return [H, LIMITS].map((tx_hash) => ({ tx_hash, block_height: (info[tx_hash] as { block_height: number }).block_height }));
        throw new Error(`unexpected Koios call ${url}`);
      },
      get: async (url: string) => {
        paths.push(url);
        throw new Error(`a Blockfrost path was read: ${url}`);
      },
      fetchAddressUTxOs: async () => [{ input: { txHash: LIMITS, outputIndex: 0 } }],
    });
    expect(await addressReflects(koios, VAULT, H)).toBe(true);
    expect(paths.every((p) => p === "tx_info" || p === "address_txs" || p === "utxo_info")).toBe(true);
  });
});
