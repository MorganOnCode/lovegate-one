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
  // `history` answers an address's recent transactions (addresses/<a>/transactions).
  const chain = (
    tx: () => Promise<{ hash?: unknown }>,
    listed: Record<string, string[] | "404">,
    history: Record<string, string[]> = {},
  ) => ({
    get: async (url: string) => {
      if (url === `txs/${H}`) return tx();
      const a = /^addresses\/(addr_test1[0-9a-z]+)\/transactions\?order=desc&count=100$/.exec(url)?.[1];
      if (a) return (history[a] ?? []).map((tx_hash) => ({ tx_hash }));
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

  it("is seen when an output it made was already spent but the address history names it", async () => {
    // Review finding recognize-indexed-then-spent-refill: an owner's limits
    // change can spend the vault's continuation before the agent looks.
    const later = "9c1f0c3b5e6a7d8e9f00112233445566778899aabbccddeeff00112233445566";
    expect(
      await seen(chain(async () => ({ hash: H }), { [vault.deployment.float]: [H], [vault.address]: [later] }, { [vault.address]: [later, H] })),
    ).toBe(true);
    expect(await seen(chain(async () => ({ hash: H }), { [vault.deployment.float]: [H], [vault.address]: [later] }, { [vault.address]: [later] }))).toBe(null);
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
