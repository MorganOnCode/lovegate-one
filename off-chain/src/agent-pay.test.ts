import { DEFAULT_PROTOCOL_PARAMETERS } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { AgentClient } from "./agent.js";
import { type ChainProvider, newMnemonic, walletFromMnemonic } from "./node.js";
import type { Vault } from "./vault.js";

// A refill that `pay` sends to top the float up to its configured target is
// sized from the same read of the float that the refill is built and checked
// on. If the float's listing changes after that read, the size still comes
// from the read the build used, so the signed withdrawal matches what
// justified it. The payment is a real Mesh build from a disposable wallet;
// the chain and the vault are stand-ins, and the vault's build stops the
// payment once the requested amount is seen, so nothing is signed or sent.

const ADA = 1_000_000n;
// agent-3's demo settings: 1 ADA calls, and a float topped up to 20 ADA.
const PRICE = ADA;
const TARGET = 20n * ADA;
// The float holds half an ADA at the first read; a second read lists 3 ADA.
const FIRST = 500_000n;
const LATER = 3n * ADA;
const INPUT = "72f95fe34336b7bcecb53daad2515266aa44c6c258abec795e84008f2621a0ab";

class Prepared extends Error {}

async function stage() {
  let floatAddress = "";
  let later = false;
  const provider = {
    fetchAddressUTxOs: async (address: string) =>
      address === floatAddress
        ? [{ input: { txHash: INPUT, outputIndex: 0 }, output: { address, amount: [{ unit: "lovelace", quantity: (later ? LATER : FIRST).toString() }] } }]
        : [],
    fetchProtocolParameters: async () => DEFAULT_PROTOCOL_PARAMETERS,
    get: async (path: string) => (path === "blocks/latest" ? { time: 1_796_990_000 } : null),
  } as unknown as ChainProvider;
  const wallet = await walletFromMnemonic(provider, 0, newMnemonic());
  floatAddress = await wallet.getChangeAddress();
  const seller = await (await walletFromMnemonic(provider, 0, newMnemonic())).getChangeAddress();
  const asked: bigint[] = [];
  const vault = {
    deployment: { name: "agent-3", budget: { policyId: "", assetName: "" }, sellers: [seller], float: floatAddress, maxSpend: 30n * ADA, interval: 3_600_000, owner: "00".repeat(28) },
    address: floatAddress,
    input: { network: "preprod", provider },
    protocol: { fetch: async () => ({}) },
    fleet: { read: async () => ({ frozen: false }) },
    read: async () => {
      // Every later read of the float lists another balance.
      later = true;
      return {
        state: { period: 0, accSpend: 0n },
        balance: 200n * ADA,
        utxo: { output: { amount: [{ unit: "lovelace", quantity: (200n * ADA).toString() }], plutusData: "d87980" } },
      };
    },
    quote: async (want: bigint) => ({ outflow: want + ADA, feeFromVault: ADA }),
    prepareSpend: async (_payer: unknown, want: bigint) => {
      asked.push(want);
      throw new Prepared();
    },
  } as unknown as Vault;
  return { client: new AgentClient(vault, wallet, { floatTarget: TARGET }), seller, asked };
}

describe("a refill pay sends to reach the float target", () => {
  it("is sized from the float read the refill is built on, not a later read", async () => {
    const { client, seller, asked } = await stage();
    await expect(client.pay(seller, PRICE, async () => undefined)).rejects.toBeInstanceOf(Prepared);
    // 20 ADA target less the 0.5 ADA first read; a later read would give 17 ADA.
    expect(asked).toEqual([19_500_000n]);
  });
});
