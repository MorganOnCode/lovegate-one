import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { DEFAULT_PROTOCOL_PARAMETERS, MeshWallet, OfflineFetcher, TxBuilder } from "@meshsdk/core";

import {
  chainReads,
  holdForJournal,
  journalSubmits,
  keepsReserve,
  LAPSE_MARGIN_MS,
  landRefill,
  markReported,
  readJournal,
  reserveRefill,
  roundStep,
  settle,
  type SettleReads,
  signCallKeepingReserve,
  unsettledOf,
} from "./live-round.js";
import { liveStatus } from "./live-status.js";

// The live demo's float drained while the owner left 9 ADA refill requests
// unanswered: each expired, the agent kept paying 1 ADA calls, and at
// 1.55 ADA the float could no longer pay a refill's own fee (about 3.3 ADA
// with change), so no refill could be built again. Floats below are the live
// log's.
const ADA = 1_000_000n;
const ada = (text: string) => BigInt(Math.round(Number(text) * 1e6));
const round = (float: string, over: Partial<Parameters<typeof roundStep>[0]> = {}) =>
  roundStep({ frozen: false, waiting: false, round: 3, cosignEvery: 6, float: ada(float), price: ADA, ...over });

describe("a live demo round", () => {
  it("refills before a call would eat the fee reserve, after an unanswered request expired", () => {
    // Round 68: the float held 3.89 ADA and the agent paid another call.
    expect(round("3.89")).toBe("refill-reserve");
    // Where the live float ended, unable to build any refill.
    expect(round("1.55")).toBe("refill-reserve");
  });

  it("still pays calls while the float keeps its reserve", () => {
    expect(round("12.07")).toBe("buy");
    // 6.00 less the call and the most its network fee may be leaves 4.00 ADA.
    expect(round("6.00")).toBe("buy");
  });

  it("counts a call's network fee: 5.00 ADA less 1 ADA and 0.17 ADA would leave 3.83, under the reserve", () => {
    // Round 1 of the first live run: 5.00 ADA paid a call and left 3.83 ADA.
    expect(round("5.00")).toBe("refill-reserve");
    // Up to 0.876 ADA on preprod's parameters, bounded at 1 ADA.
    expect(round("5.99")).toBe("refill-reserve");
  });

  it("keeps the owner's turn first: a waiting request or a freeze spends nothing, whatever the float", () => {
    expect(round("1.55", { waiting: true })).toBe("wait-for-owner");
    expect(round("1.55", { frozen: true })).toBe("probe-frozen");
  });

  it("keeps the scheduled co-sign request when the float can pay its fee", () => {
    expect(round("10.73", { round: 2 })).toBe("ask-cosign");
    expect(round("4.99", { round: 2 })).toBe("refill-reserve");
  });

  // A co-sign threshold of 0 ADA is allowed: every refill then needs the
  // owner, and the reserve refill must still ask for a real amount.
  it("asks for a positive refill back up to the float's target, whatever the co-sign threshold", () => {
    expect(reserveRefill(ada("1.55"), 8n * ADA, ADA)).toBe(ada("6.45"));
    expect(reserveRefill(ada("4.99"), 8n * ADA, ADA)).toBe(6n * ADA);
  });

  // Every refill the agent sends reads the same in the console: its stages,
  // hash and fee, money moving only once it lands, and an unseen landing as
  // unknown rather than a refusal. The waits below stand in for the chain.
  it("reports a refill it sent through to landing, or as unknown when it is not seen", async () => {
    const H = "72f95fe34336b7bcecb53daad2515266aa44c6c258abec795e84008f2621a0ab";
    const ada2 = (q: bigint) => `${(Number(q) / 1e6).toFixed(2)} ADA`;
    const r = { txHash: H, amount: ada("6.45"), fee: ada("1.14") };
    const at = (lines: string[], t0: number) => lines.map((l, i) => `${new Date(t0 + i * 1000).toISOString().replace(".000", "")} ${l}`);
    const t0 = Date.parse("2026-12-11T10:14:00Z");
    const start = [`round 3: budget left 30.00 ADA, float 1.55 ADA, in the vault 267.59 ADA; agent-3, a round every 30 s`, "building a refill of 6.45 ADA from the vault: the float (1.55 ADA) is near its fee reserve"];

    const landed: string[] = [];
    expect(await landRefill((l) => landed.push(l), async () => {}, r, ada2)).toBe(true);
    const ok = liveStatus(at([...start, ...landed], t0), t0 + 10_000);
    expect(ok.payment).toMatchObject({ kind: "refill", stage: 4, hash: H });
    expect(ok.payment?.reached).toHaveLength(4);
    expect(ok.events.at(-1)).toMatchObject({ kind: "refill", hash: H, amount: 6.45, fee: 1.14 });
    expect(ok.state).toBe("between");

    const lost: string[] = [];
    const quiet = console.error;
    console.error = () => {};
    try {
      expect(await landRefill((l) => lost.push(l), async () => Promise.reject(new Error("not seen in 180 s")), r, ada2)).toBe(false);
    } finally {
      console.error = quiet;
    }
    const unknown = liveStatus(at([...start, ...lost], t0), t0 + 10_000);
    expect(unknown.events.filter((e) => e.kind === "refill")).toEqual([]);
    expect(unknown.events.at(-1)).toMatchObject({ kind: "info", hash: H });
    expect(unknown.events.at(-1)?.text).not.toMatch(/refus/);
    expect(unknown.state).toBe("error");
  });
});

// The production build and signature on Mesh's own builder: a throwaway
// agent wallet whose float outputs are given offline, preprod's fee
// parameters as read through the provider (minFeeA 44, minFeeB 155381,
// maxTxSize 16384), and nothing sent anywhere.
async function float(...amounts: string[]) {
  const fetcher = new OfflineFetcher("preprod");
  const wallet = new MeshWallet({ networkId: 0, fetcher, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  const outputs = amounts.map((a, i) => ({ input: { txHash: "5e".repeat(32), outputIndex: i }, output: { address, amount: [{ unit: "lovelace", quantity: String(ada(a)) }] } }));
  if (outputs.length > 0) fetcher.addUTxOs(outputs);
  const params = { ...DEFAULT_PROTOCOL_PARAMETERS, minFeeA: 44, minFeeB: 155381, maxTxSize: 16384 };
  return { wallet, builder: new TxBuilder({ network: "preprod", provider: fetcher, params }) };
}
const seller = async () => (await float()).wallet.getChangeAddress();

describe("a call's built payment", () => {
  // The gate lets 6.00 ADA through on the fee's bound; the built payment's
  // own fee decides.
  it("is paid when its fee leaves the reserve: 6.00 less 1 ADA and the 0.17 ADA measured on preprod", () => {
    expect(keepsReserve(ada("6.00"), ADA, ada("0.17"))).toBe(true);
    expect(keepsReserve(ada("6.00"), ADA, ada("1.00"))).toBe(true);
  });

  it("is not signed when its fee is above the bound the gate assumed", () => {
    expect(keepsReserve(ada("6.00"), ADA, ada("1.01"))).toBe(false);
  });


  it("is signed by the agent's wallet when the outputs it is built from keep the reserve after it", async () => {
    const { wallet, builder } = await float("3.00", "3.00");
    const to = await seller();
    const call = await signCallKeepingReserve(builder, wallet, to, ADA);
    if (!("signed" in call)) throw new Error("refused");
    // Every key the payment needs has signed, so it can be submitted.
    expect(call.signed.signedTx).toBeDefined();
    expect(call.signed.parts.some((p) => p.kind === "output" && p.output.address === to && BigInt(p.output.amount.coin) === ADA)).toBe(true);
  });

  it("is refused before signing when those outputs would fall under the reserve", async () => {
    // 5.00 ADA held when it is built, as in the first live round, though an
    // earlier read may have said more.
    const { wallet, builder } = await float("5.00");
    const call = await signCallKeepingReserve(builder, wallet, await seller(), ADA);
    expect("refused" in call && call.refused.held).toBe(ada("5.00"));
  });
});

// A submit can fail after the provider took the transaction. The agent keeps
// what it sent from just before the submit until the chain settles it, and
// spends nothing meanwhile, so an unknown outcome never leads to a second
// withdrawal and a late confirmation still counts once.
describe("a transaction the agent sent and has not settled", () => {
  async function sent() {
    const { wallet, builder } = await float("12.00");
    const to = await seller();
    const call = await signCallKeepingReserve(builder, wallet, to, ADA);
    if (!("signed" in call)) throw new Error("refused");
    const built = call.signed;
    const outputs = built.parts.flatMap((p) => (p.kind === "output" ? [{ address: p.output.address, lovelace: String(p.output.amount.coin) }] : []));
    return { built, float: await wallet.getChangeAddress(), outputs, input: `${"5e".repeat(32)}#0` };
  }
  const journalFile = () => join(mkdtempSync(join(tmpdir(), "live-journal-")), "journal.json");
  const reads = (made: { address: string; lovelace: string }[] | null, at: Record<string, string[]> = {}): SettleReads => ({
    outputsOf: async () => made && made.map((o) => ({ address: o.address, lovelace: BigInt(o.lovelace) })),
    utxosAt: async (address) => at[address] ?? [],
  });

  it("is recorded before the provider is asked: hash, end of validity, what it spends and what it pays", async () => {
    const { built, outputs, input } = await sent();
    const file = journalFile();
    let seen: unknown = null;
    const provider = {
      submitTx: async (): Promise<string> => {
        seen = readJournal(file);
        throw new Error("socket hang up");
      },
    };
    journalSubmits(provider, file, () => ({ kind: "payment", amount: ADA, fee: 0n }));
    await expect(provider.submitTx(built.signedTx!)).rejects.toThrow("socket hang up");
    expect(seen).toEqual({ txHash: built.txHash, until: built.validity?.until, kind: "payment", amount: "1000000", fee: "0", inputs: [input], outputs });
    expect(readJournal(file)).toEqual(seen);
  });

  it("refuses another submit while one is unsettled, before the provider is asked", async () => {
    const first = await sent();
    const other = await sent();
    const file = journalFile();
    const asked: string[] = [];
    const provider = { submitTx: async (cbor: string) => (asked.push(cbor), "") };
    journalSubmits(provider, file, () => ({ kind: "payment", amount: ADA, fee: 0n }));
    await provider.submitTx(first.built.signedTx!);
    await expect(provider.submitTx(other.built.signedTx!)).rejects.toThrow(`transaction ${first.built.txHash} is not settled yet; nothing was sent`);
    expect(asked).toEqual([first.built.signedTx]);
  });

  it("has landed once the chain shows what it pays and the float no longer lists what it spent", async () => {
    const { built, outputs, float, input } = await sent();
    const u = unsettledOf(built.signedTx!, { kind: "payment", amount: ADA, fee: 0n });
    expect(await settle(u, reads(outputs, { [float]: ["ab".repeat(32) + "#1"] }), [float], 0)).toBe("landed");
    expect(await settle(u, reads(outputs, { [float]: [input] }), [float], 0)).toBe("lagging");
  });

  it("has failed when the chain shows it without what it pays", async () => {
    const { built, outputs, float } = await sent();
    const u = unsettledOf(built.signedTx!, { kind: "refill", amount: 8n * ADA, fee: ADA });
    expect(await settle(u, reads(outputs.slice(1)), [float], 0)).toBe("failed");
  });

  it("stays open while it can still land, and has lapsed a margin after its end of validity", async () => {
    const { built, float } = await sent();
    const u = unsettledOf(built.signedTx!, { kind: "payment", amount: ADA, fee: 0n });
    const until = built.validity!.until!;
    expect(await settle(u, reads(null), [float], until - 60_000)).toBe("open");
    expect(await settle(u, reads(null), [float], until + LAPSE_MARGIN_MS - 1)).toBe("open");
    expect(await settle(u, reads(null), [float], until + LAPSE_MARGIN_MS)).toBe("lapsed");
    expect(await settle({ ...u, until: null }, reads(null), [float], until + 2 * LAPSE_MARGIN_MS)).toBe("open");
  });

  it("holds the round while the chain cannot be read, then hands a late confirmation over once", async () => {
    const { built, outputs, float } = await sent();
    const file = journalFile();
    const provider = {
      submitTx: async (): Promise<string> => {
        throw new Error("socket hang up");
      },
    };
    journalSubmits(provider, file, () => ({ kind: "payment", amount: ADA, fee: 0n }));
    await expect(provider.submitTx(built.signedTx!)).rejects.toThrow();
    const lines: string[] = [];
    const late: string[] = [];
    const round = (r: SettleReads) => holdForJournal(file, r, [float], 0, (l) => lines.push(l), async (u) => void late.push(u.txHash));
    const unreadable: SettleReads = {
      outputsOf: async () => {
        throw new Error("its /txs read failed");
      },
      utxosAt: async () => [],
    };
    expect(await round(unreadable)).toBe(true);
    expect(await round(reads(null))).toBe(true);
    expect(await round(reads(outputs))).toBe(false);
    expect(await round(reads(outputs))).toBe(false);
    expect(late).toEqual([built.txHash]);
    expect(lines).toEqual([
      `holding: transaction ${built.txHash} could not be looked up on chain; spending nothing until it can`,
      `holding: transaction ${built.txHash} was sent and is not seen on chain yet; spending nothing until it lands or lapses`,
    ]);
  });

  it("adds nothing to the log for a confirmation already reported", async () => {
    const { built, outputs, float } = await sent();
    const file = journalFile();
    const provider = { submitTx: async (_c: string) => "" };
    journalSubmits(provider, file, () => ({ kind: "payment", amount: ADA, fee: 0n }));
    await provider.submitTx(built.signedTx!);
    markReported(file, built.txHash);
    const late: string[] = [];
    expect(await holdForJournal(file, reads(outputs), [float], 0, () => {}, async (u) => void late.push(u.txHash))).toBe(false);
    expect([late, readJournal(file)]).toEqual([[], null]);
  });
});

// The chain's answers as Mesh's Blockfrost provider gives them: an HTTP error
// is thrown as JSON text with its status.
describe("the chain reads that settle a transaction", () => {
  const thrown = (status: number) => JSON.stringify({ data: { status_code: status, error: "Not Found", message: "The requested component has not been found." }, headers: {}, status });
  const fetching = (answer: () => Promise<unknown[]>) =>
    chainReads({ fetchUTxOs: answer as never, fetchAddressUTxOs: async () => [{ input: { txHash: "ab".repeat(32), outputIndex: 1 }, output: { address: "addr_test1", amount: [] } }] });

  it("reads a 404, or no outputs, as the chain not showing the transaction", async () => {
    expect(await fetching(async () => Promise.reject(thrown(404))).outputsOf("ab".repeat(32))).toBeNull();
    expect(await fetching(async () => []).outputsOf("ab".repeat(32))).toBeNull();
  });

  it("throws on any other failure, so the transaction stays unsettled", async () => {
    await expect(fetching(async () => Promise.reject(thrown(429))).outputsOf("ab".repeat(32))).rejects.toBe(thrown(429));
  });

  it("lists what an address holds as hash#index", async () => {
    expect(await fetching(async () => []).utxosAt("addr_test1")).toEqual([`${"ab".repeat(32)}#1`]);
  });
});

describe("the refill asked for near the reserve", () => {
  // The live fee config: 1% of the payout with a 1 ADA floor, paid from the
  // vault on top of the payout.
  const outflow = async (a: bigint) => a + (a / 100n > ADA ? a / 100n : ADA);
  const at = (over: Partial<Parameters<typeof reserveRefill>[0]>) =>
    reserveRefill({ cosignAbove: 8n * ADA, price: ADA, budgetLeft: 30n * ADA, ...over }, outflow);

  it("is the co-sign amount when the budget left pays it and its fee", async () => {
    expect(await at({})).toBe(8n * ADA);
  });

  it("is cut to what the budget left pays with its fee when the co-sign amount equals the budget", async () => {
    // 30 ADA plus its 1 ADA fee is over a fresh 30 ADA period; 29 plus 1 fits.
    expect(await at({ cosignAbove: 30n * ADA })).toBe(29n * ADA);
  });

  it("is a call with its fee plus the reserve when the co-sign amount is zero", async () => {
    // 1 ADA call, 1 ADA fee bound, 4 ADA reserve.
    expect(await at({ cosignAbove: 0n })).toBe(6n * ADA);
  });

  it("is none when the budget left cannot pay the least refill with its fee", async () => {
    // 3 ADA left would pay a 2 ADA refill and its 1 ADA fee, but the float
    // pays that refill's network fee too and would still not reach a call.
    expect(await at({ budgetLeft: 3n * ADA })).toBe(null);
    expect(await at({ budgetLeft: 6n * ADA })).toBe(null);
    expect(await at({ budgetLeft: 7n * ADA })).toBe(6n * ADA);
  });
});
