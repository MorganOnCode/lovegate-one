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
  quietFailure,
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
  /** The chain as `settle` reads it: the transaction shown with these outputs (or not at all), what each address lists, and its time. */
  const reads = (
    made: { address: string; lovelace: string }[] | null,
    at: Record<string, string[]> = {},
    opts: { valid?: boolean; spentBy?: Record<number, string>; spender?: { hash: string; inputs: string[]; outputs?: { index: number; address: string; spentBy?: string }[]; valid?: boolean }; now?: number; inputShown?: boolean } = {},
  ): SettleReads => ({
    tx: async (h) =>
      opts.spender && h === opts.spender.hash
        ? { valid: opts.spender.valid ?? true, inputs: opts.spender.inputs, outputs: (opts.spender.outputs ?? []).map((o) => ({ ...o, spentBy: o.spentBy ?? null })) }
        : made
          ? { valid: opts.valid ?? true, inputs: [], outputs: made.map((o, index) => ({ index, address: o.address, spentBy: opts.spentBy?.[index] ?? null })) }
          : // The transaction its input came from, which the chain does show.
            h === "5e".repeat(32) && opts.inputShown !== false
            ? { valid: true, inputs: [], outputs: [] }
            : null,
    utxosAt: async (address) => at[address] ?? [],
    now: async () => opts.now ?? 0,
  });
  const changeOf = (outputs: { address: string }[], float: string) => outputs.findIndex((o) => o.address === float);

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
    const told: string[] = [];
    journalSubmits(provider, file, () => ({ kind: "payment", amount: ADA, fee: 0n }), (h) => told.push(h));
    await expect(provider.submitTx(built.signedTx!)).rejects.toThrow("socket hang up");
    expect(seen).toEqual({ txHash: built.txHash, until: built.validity?.until, kind: "payment", amount: "1000000", fee: "0", inputs: [input], outputs });
    expect(readJournal(file)).toEqual(seen);
    // The agent hears the hash before the provider answers, so a lost answer reads as sent.
    expect(told).toEqual([built.txHash]);
  });

  it("refuses every submit while one is unsettled, the same bytes again included, before the provider is asked", async () => {
    const first = await sent();
    const other = await sent();
    const file = journalFile();
    const asked: string[] = [];
    const provider = { submitTx: async (cbor: string) => (asked.push(cbor), "") };
    journalSubmits(provider, file, () => ({ kind: "payment", amount: ADA, fee: 0n }));
    await provider.submitTx(first.built.signedTx!);
    markReported(file, first.built.txHash);
    await expect(provider.submitTx(other.built.signedTx!)).rejects.toThrow(`transaction ${first.built.txHash} is not settled yet; nothing was sent`);
    await expect(provider.submitTx(first.built.signedTx!)).rejects.toThrow(`transaction ${first.built.txHash} is not settled yet; nothing was sent`);
    expect(asked).toEqual([first.built.signedTx]);
    // The journal still says it was reported: a second delivery does not reset it.
    expect(readJournal(file)?.reported).toBe(true);
  });

  it("has landed once the float lists its change and no longer lists what it spent", async () => {
    const { built, outputs, float, input } = await sent();
    const u = unsettledOf(built.signedTx!, { kind: "payment", amount: ADA, fee: 0n });
    const change = `${built.txHash}#${changeOf(outputs, float)}`;
    expect(await settle(u, reads(outputs, { [float]: [change] }), [float])).toBe("landed");
    expect(await settle(u, reads(outputs, { [float]: [input, change] }), [float])).toBe("lagging");
    // An index behind the transaction lists neither: empty is not landed.
    expect(await settle(u, reads(outputs, { [float]: [] }), [float])).toBe("lagging");
    // Its change already spent by a later transaction: that transaction's own
    // output stands in for it only when listed at the same address, only when
    // the chain shows that transaction valid and spending the change.
    const i = changeOf(outputs, float);
    const later = "1a".repeat(32);
    const spender = { hash: later, inputs: [`${built.txHash}#${i}`], outputs: [{ index: 0, address: float }] };
    const spent = { spentBy: { [i]: later }, spender };
    expect(await settle(u, reads(outputs, { [float]: [`${later}#0`] }, spent), [float])).toBe("landed");
    expect(await settle(u, reads(outputs, { [float]: [] }, spent), [float])).toBe("lagging");
    expect(await settle(u, reads(outputs, { [float]: [`${later}#0`] }, { ...spent, spender: { ...spender, inputs: [] } }), [float])).toBe("lagging");
    expect(await settle(u, reads(outputs, { [float]: [`${later}#0`] }, { ...spent, spender: { ...spender, valid: false } }), [float])).toBe("lagging");
    // A listed entry with the later hash that the later transaction did not make there.
    expect(await settle(u, reads(outputs, { [float]: [`${later}#1`] }, spent), [float])).toBe("lagging");
    expect(await settle(u, reads(outputs, { [float]: [`${later}#0`] }, { ...spent, spender: { ...spender, outputs: [{ index: 0, address: "addr_test1other" }] } }), [float])).toBe("lagging");
  });

  it("holds while the float still lists an output the chain says was spent", async () => {
    const { built, outputs, float } = await sent();
    const u = unsettledOf(built.signedTx!, { kind: "payment", amount: ADA, fee: 0n });
    const i = changeOf(outputs, float);
    const later = "1a".repeat(32);
    const spent = { spentBy: { [i]: later }, spender: { hash: later, inputs: [`${built.txHash}#${i}`], outputs: [{ index: 0, address: float }] } };
    expect(await settle(u, reads(outputs, { [float]: [`${built.txHash}#${i}`] }, spent), [float])).toBe("lagging");
    expect(await settle(u, reads(outputs, { [float]: [`${built.txHash}#${i}`, `${later}#0`] }, spent), [float])).toBe("lagging");
  });

  it("holds while the float lists a later transaction's output the chain says was spent, even beside one that was not", async () => {
    const { built, outputs, float } = await sent();
    const u = unsettledOf(built.signedTx!, { kind: "payment", amount: ADA, fee: 0n });
    const i = changeOf(outputs, float);
    const later = "1a".repeat(32);
    const spender = { hash: later, inputs: [`${built.txHash}#${i}`], outputs: [{ index: 0, address: float }, { index: 1, address: float, spentBy: "2b".repeat(32) }] };
    const spent = { spentBy: { [i]: later }, spender };
    expect(await settle(u, reads(outputs, { [float]: [`${later}#1`] }, spent), [float])).toBe("lagging");
    expect(await settle(u, reads(outputs, { [float]: [`${later}#0`, `${later}#1`] }, spent), [float])).toBe("lagging");
    // Dropping the spent one leaves an output that later transaction made
    // here and that has moved on again: not accounted for at this depth.
    expect(await settle(u, reads(outputs, { [float]: [`${later}#0`] }, spent), [float])).toBe("lagging");
  });

  it("holds until every output a later transaction made at a watched address is listed, and none of its inputs are", async () => {
    const { built, outputs, float } = await sent();
    const u = unsettledOf(built.signedTx!, { kind: "payment", amount: ADA, fee: 0n });
    const i = changeOf(outputs, float);
    const later = "1a".repeat(32);
    const vault = "addr_test1vault";
    const other = `${"3c".repeat(32)}#0`;
    const spender = { hash: later, inputs: [`${built.txHash}#${i}`, other], outputs: [{ index: 0, address: float }, { index: 1, address: vault }] };
    const spent = { spentBy: { [i]: later }, spender };
    expect(await settle(u, reads(outputs, { [float]: [`${later}#0`], [vault]: [`${later}#1`] }, spent), [float, vault])).toBe("landed");
    // A sibling it made at the vault is missing from the vault's listing.
    expect(await settle(u, reads(outputs, { [float]: [`${later}#0`], [vault]: [] }, spent), [float, vault])).toBe("lagging");
    // Another input it spent is still listed at the vault.
    expect(await settle(u, reads(outputs, { [float]: [`${later}#0`], [vault]: [`${later}#1`, other] }, spent), [float, vault])).toBe("lagging");
  });

  it("stays unsettled when the chain lists other outputs than the ones it was signed with", async () => {
    const { built, outputs, float } = await sent();
    const u = unsettledOf(built.signedTx!, { kind: "payment", amount: ADA, fee: 0n });
    const change = { [float]: [`${built.txHash}#${changeOf(outputs, float)}`] };
    const mismatch = "the chain's outputs for the transaction do not match the ones it was signed with";
    await expect(settle(u, reads([], change), [float])).rejects.toThrow(mismatch);
    await expect(settle(u, reads(outputs.slice(1), change), [float])).rejects.toThrow(mismatch);
    await expect(settle(u, reads(outputs.map((o) => ({ ...o, address: "addr_test1other" })), change), [float])).rejects.toThrow(mismatch);
  });

  it("has failed when the chain shows its scripts failed", async () => {
    const { built, outputs, float } = await sent();
    const u = unsettledOf(built.signedTx!, { kind: "refill", amount: 8n * ADA, fee: ADA });
    expect(await settle(u, reads(outputs, {}, { valid: false }), [float])).toBe("failed");
  });

  it("stays open while the chain's time allows it to land, and has lapsed a margin after its end of validity", async () => {
    const { built, float } = await sent();
    const u = unsettledOf(built.signedTx!, { kind: "payment", amount: ADA, fee: 0n });
    const until = built.validity!.until!;
    expect(await settle(u, reads(null, {}, { now: until - 60_000 }), [float])).toBe("open");
    expect(await settle(u, reads(null, {}, { now: until + LAPSE_MARGIN_MS - 1 }), [float])).toBe("open");
    expect(await settle(u, reads(null, {}, { now: until + LAPSE_MARGIN_MS }), [float])).toBe("lapsed");
    expect(await settle({ ...u, until: null }, reads(null, {}, { now: until + 2 * LAPSE_MARGIN_MS }), [float])).toBe("open");
    // A lookup that does not show the transaction its input came from cannot tell absent from unsupported.
    await expect(settle(u, reads(null, {}, { now: until + LAPSE_MARGIN_MS, inputShown: false }), [float])).rejects.toThrow("does not show the transaction its input came from either");
    // A tip that cannot be read keeps it unsettled.
    await expect(settle(u, { ...reads(null), now: async () => Number.NaN }, [float])).rejects.toThrow("the chain's time could not be read");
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
    const round = (r: SettleReads) => holdForJournal(file, r, [float], (l) => lines.push(l), async (u) => void late.push(u.txHash));
    const unreadable: SettleReads = {
      ...reads(null),
      tx: async () => {
        throw new Error("its /txs read failed");
      },
    };
    const change = { [float]: [`${built.txHash}#${changeOf(outputs, float)}`] };
    expect(await round(unreadable)).toBe(true);
    expect(await round(reads(null))).toBe(true);
    expect(await round(reads(outputs, change))).toBe(false);
    expect(await round(reads(outputs, change))).toBe(false);
    expect(late).toEqual([built.txHash]);
    expect(lines).toEqual([
      `holding: transaction ${built.txHash} could not be looked up on chain; spending nothing until it can`,
      `holding: transaction ${built.txHash} was sent and is not seen on chain yet; spending nothing until it lands or lapses`,
    ]);
  });

  it("logs a failed lookup as its status and the transaction, never the provider's words", async () => {
    const { built, float } = await sent();
    const file = journalFile();
    const provider = { submitTx: async (_c: string) => "" };
    journalSubmits(provider, file, () => ({ kind: "payment", amount: ADA, fee: 0n }));
    await provider.submitTx(built.signedTx!);
    // A provider error as Mesh throws it, carrying its answer's body and headers.
    const marker = "disposable-marker-7f3a";
    const failing: SettleReads = {
      ...reads(null),
      tx: async () => {
        throw JSON.stringify({ data: { message: marker }, headers: { project_id: marker }, status: 429 });
      },
    };
    const errors: string[] = [];
    const error = console.error;
    console.error = (...args: unknown[]) => void errors.push(args.map(String).join(" "));
    try {
      await holdForJournal(file, failing, [float], () => {}, async () => {});
    } finally {
      console.error = error;
    }
    expect(errors).toEqual([`settling transaction ${built.txHash}: HTTP 429`]);
  });

  it("adds nothing to the log for a confirmation already reported", async () => {
    const { built, outputs, float } = await sent();
    const file = journalFile();
    const provider = { submitTx: async (_c: string) => "" };
    journalSubmits(provider, file, () => ({ kind: "payment", amount: ADA, fee: 0n }));
    await provider.submitTx(built.signedTx!);
    markReported(file, built.txHash);
    const late: string[] = [];
    const change = { [float]: [`${built.txHash}#${changeOf(outputs, float)}`] };
    expect(await holdForJournal(file, reads(outputs, change), [float], () => {}, async (u) => void late.push(u.txHash))).toBe(false);
    expect([late, readJournal(file)]).toEqual([[], null]);
  });
});

// The chain's answers as Mesh's Blockfrost provider gives them: an HTTP error
// is thrown as JSON text with its status.
describe("the chain reads that settle a transaction", () => {
  const thrown = (status: number) => JSON.stringify({ data: { status_code: status, error: "Not Found", message: "The requested component has not been found." }, headers: {}, status });
  const hash = "ab".repeat(32);
  /** A Blockfrost-compatible provider answering each path from `answers`; a path it lacks throws a 500. */
  const provider = (answers: Record<string, () => Promise<unknown>>, listed: unknown[] = []) =>
    chainReads({
      get: async (url: string) => (answers[url] ?? (async () => Promise.reject(thrown(500))))(),
      fetchAddressUTxOs: async () => listed,
    } as never);

  it("reads a 404 as the chain not showing the transaction", async () => {
    expect(await provider({ [`txs/${hash}`]: async () => Promise.reject(thrown(404)) }).tx(hash)).toBeNull();
  });

  it("throws on any other failure, so the transaction stays unsettled", async () => {
    await expect(provider({ [`txs/${hash}`]: async () => Promise.reject(thrown(429)) }).tx(hash)).rejects.toBe(thrown(429));
  });

  it("reads its scripts' result and its outputs, leaving out collateral", async () => {
    const reads = provider({
      [`txs/${hash}`]: async () => ({ hash, valid_contract: false }),
      [`txs/${hash}/utxos`]: async () => ({
        inputs: [
          { tx_hash: "5e".repeat(32), output_index: 0, collateral: false, reference: false },
          { tx_hash: "5f".repeat(32), output_index: 1, collateral: true, reference: false },
          { tx_hash: "60".repeat(32), output_index: 2, collateral: false, reference: true },
        ],
        outputs: [
          { address: "addr_test1a", output_index: 0, collateral: false, consumed_by_tx: null },
          { address: "addr_test1b", output_index: 1, collateral: false, consumed_by_tx: "cd".repeat(32) },
          { address: "addr_test1c", output_index: 2, collateral: true, consumed_by_tx: null },
        ],
      }),
    });
    expect(await reads.tx(hash)).toEqual({
      valid: false,
      inputs: [`${"5e".repeat(32)}#0`],
      outputs: [
        { index: 0, address: "addr_test1a", spentBy: null },
        { index: 1, address: "addr_test1b", spentBy: "cd".repeat(32) },
      ],
    });
  });

  // Yaci Store, the devnet's indexer, answers in its own shape.
  it("reads Yaci Store's invalid flag and output indexes", async () => {
    const reads = provider({
      [`txs/${hash}`]: async () => ({ hash, invalid: true }),
      [`txs/${hash}/utxos`]: async () => ({ hash, inputs: [], outputs: [{ tx_hash: hash, output_index: 1, address: "addr_test1a", amount: [] }] }),
    });
    expect(await reads.tx(hash)).toEqual({ valid: false, inputs: [], outputs: [{ index: 1, address: "addr_test1a", spentBy: null }] });
  });

  it("refuses an output listed without an address rather than reading it as one", async () => {
    const reads = provider({
      [`txs/${hash}`]: async () => ({ hash, valid_contract: true }),
      [`txs/${hash}/utxos`]: async () => ({ inputs: [], outputs: [{ output_index: 0, collateral: false }] }),
    });
    await expect(reads.tx(hash)).rejects.toThrow("the transaction's outputs had no address");
  });

  // Public preprod Koios, which the agent and the signer may be pointed at.
  it("reads a transaction through Koios: shown, or an empty list when it is not", async () => {
    const asked: unknown[] = [];
    const koios = (answer: unknown[], fromCbor?: boolean) =>
      chainReads({
        _axiosInstance: { defaults: { baseURL: "https://preprod.koios.rest/api/v1/" } },
        post: async (url: string, body: unknown) => (asked.push([url, body]), answer),
        // Mesh's own lookup, which reads validity from the transaction's CBOR when the row has none.
        fetchTxInfo: async () => (fromCbor === undefined ? {} : { validContract: fromCbor }),
      } as never);
    const row = { tx_hash: hash, inputs: [{ tx_hash: "5e".repeat(32), tx_index: 0 }], outputs: [{ tx_index: 0, payment_addr: { bech32: "addr_test1a" } }] };
    expect(await koios([]).tx(hash)).toBeNull();
    const shown = { valid: true, inputs: [`${"5e".repeat(32)}#0`], outputs: [{ index: 0, address: "addr_test1a", spentBy: null }] };
    expect(await koios([{ ...row, valid_contract: true }]).tx(hash)).toEqual(shown);
    expect(asked[0]).toMatchObject(["tx_info", { _tx_hashes: [hash] }]);
    expect(await koios([row], true).tx(hash)).toEqual(shown);
    await expect(koios([row]).tx(hash)).rejects.toThrow("the transaction lookup did not say whether its scripts passed");
  });

  it("names in fixed words an answer that does not say whether its scripts passed", async () => {
    const reads = provider({ [`txs/${hash}`]: async () => ({ hash }) });
    const err = await reads.tx(hash).catch((e: unknown) => e);
    expect(quietFailure(err)).toBe("the transaction lookup did not say whether its scripts passed");
  });

  it("lists what an address holds as hash#index", async () => {
    const reads = provider({}, [{ input: { txHash: hash, outputIndex: 1 }, output: { address: "addr_test1", amount: [] } }]);
    expect(await reads.utxosAt("addr_test1")).toEqual([`${hash}#1`]);
  });

  it("throws when an address listing fails, rather than reading it as empty", async () => {
    // Mesh's provider answers [] when its request fails; the listing behind it fails too.
    await expect(provider({}, []).utxosAt("addr_test1")).rejects.toThrow("Could not read addr_test1");
  });
});

describe("a failure as a service log names it", () => {
  it("names only known kinds and codes, never whatever text an error carries", () => {
    const marker = "disposable-marker-55d0";
    const odd = Object.assign(new Error(marker), { name: marker, code: marker });
    expect(quietFailure(odd)).toBe("other");
    expect(quietFailure(Object.assign(new Error(marker), { code: "ECONNRESET" }))).toBe("Error ECONNRESET");
    expect(quietFailure(JSON.stringify({ status: 503, data: { message: marker } }))).toBe("HTTP 503");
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
