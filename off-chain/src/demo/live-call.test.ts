import { describe, expect, it } from "vitest";

import { refillSeen } from "./live-call.js";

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
  const chain = (
    tx: () => Promise<{ hash?: unknown }>,
    listed: Record<string, string[] | "404">,
  ) => ({
    get: async (url: string) => {
      if (url !== `txs/${H}`) throw new Error(`unexpected read ${url}`);
      return tx();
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

  it("is unknown when the transaction is found but a later read answers 404", async () => {
    expect(await seen(chain(async () => ({ hash: H }), { [vault.address]: "404", [vault.deployment.float]: [H] }))).toBe(null);
  });

  it("is absent only for the provider's 404 for the transaction", async () => {
    expect(await seen(chain(() => Promise.reject(notFound), {}))).toBe(false);
    expect(await seen(chain(() => Promise.reject(JSON.stringify({ code: "ETIMEDOUT", message: "timeout" })), {}))).toBe(null);
  });
});
