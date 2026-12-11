import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { absentOrUnknown, keepsReserve, RefillHold, reserveRefill, roundStep, signCallKeepingReserve } from "./live-round.js";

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

  // The float's outputs the payment is built from, not a balance read earlier.
  const outputs = (...amounts: string[]) => ({ utxos: amounts.map((a) => ({ value: { lovelace: ada(a) } })) });
  const payment = (fee: string) => {
    const signed: string[] = [];
    return { signed, built: { fee: ada(fee) }, sign: async () => void signed.push("signed") };
  };

  it("is signed when the outputs it is built from keep the reserve after it", async () => {
    const p = payment("0.17");
    expect(await signCallKeepingReserve(outputs("3.00", "3.00"), ADA, async () => p.built, p.sign)).toEqual({ signed: p.built });
    expect(p.signed).toEqual(["signed"]);
  });

  it("is refused before signing when those outputs would fall under the reserve", async () => {
    // 5.00 ADA held when it is built, as in the first live round, though an
    // earlier read may have said more.
    const p = payment("0.17");
    expect(await signCallKeepingReserve(outputs("5.00"), ADA, async () => p.built, p.sign)).toEqual({ refused: { held: ada("5.00"), fee: ada("0.17") } });
    const q = payment("1.01");
    expect(await signCallKeepingReserve(outputs("6.00"), ADA, async () => q.built, q.sign)).toEqual({ refused: { held: ada("6.00"), fee: ada("1.01") } });
    expect([...p.signed, ...q.signed]).toEqual([]);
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

describe("a refill sent but not seen landing", () => {
  // No second refill for the same need while the first may still land
  // (review findings retain-unresolved-refill-across-rounds,
  // reconcile-refill-before-reading-spend-state and use-refill-ledger-validity).
  const H = "72f95fe34336b7bcecb53daad2515266aa44c6c258abec795e84008f2621a0ab";
  const sentAt = Date.parse("2026-12-11T10:14:00Z");
  const validity = 11 * 60_000;
  // What Mesh throws (parseHttpError's JSON text) for a lookup the provider
  // answered 404, for one it could not answer, and for a 502 from a gateway.
  const notFound = JSON.stringify({ data: { status_code: 404, error: "Not Found" }, headers: {}, status: 404 });
  const unreachable = JSON.stringify({ code: "ECONNRESET", message: "socket hang up" });
  const badGateway = JSON.stringify({ data: "<html>502 Bad Gateway</html>", headers: {}, status: 502 });
  // The chain's clock, which the hold reads at the submit and at every check.
  const chain = { now: sentAt };
  const newHold = (file?: string) => new RefillHold(validity, async () => chain.now, file);
  // A refill whose bytes went to the submitter (as the watched provider
  // reports them) and whose answer was then lost.
  const lostAfterSend = (hold: RefillHold, err: string) => async () => {
    hold.dispatching(H, chain.now);
    throw err;
  };

  it("holds a refill whose submit answer was lost, and the next round's gate spends nothing while it cannot be read", async () => {
    chain.now = sentAt;
    const hold = newHold();
    const spends: string[] = [];
    const round = (seen: () => Promise<boolean | null>) =>
      hold.gate(seen, async () => {
        spends.push("refill");
        return hold.send(lostAfterSend(hold, unreachable));
      });
    // Round 1: nothing held; the connection drops after the bytes left, so it is held by its hash.
    expect(await round(async () => null)).toEqual({ state: "spent", value: { status: "unknown", txHash: H } });
    // Round 2, after its validity on the chain's clock: the lookup fails, which proves nothing, so no spend.
    chain.now = sentAt + validity + 1;
    expect(await round(async () => absentOrUnknown(unreachable))).toEqual({ state: "pending", txHash: H });
    expect(spends).toEqual(["refill"]);
  });

  it("holds an acknowledged refill until the chain shows it", async () => {
    chain.now = sentAt;
    const hold = newHold();
    await hold.send(async () => {
      hold.dispatching(H, chain.now);
      return { status: "submitted", txHash: H };
    });
    chain.now = sentAt + 1;
    expect(await hold.check(async () => absentOrUnknown(notFound))).toEqual({ state: "pending", txHash: H });
    expect(await hold.check(async () => true)).toEqual({ state: "landed", txHash: H });
    expect(await hold.check(async () => true)).toEqual({ state: "none" });
  });

  it("releases a refill the chain shows absent only after its validity ended on the chain's clock", async () => {
    chain.now = sentAt;
    const hold = newHold();
    expect(await hold.send(lostAfterSend(hold, badGateway))).toEqual({ status: "unknown", txHash: H });
    chain.now = sentAt + validity - 1;
    expect(await hold.check(async () => absentOrUnknown(notFound))).toEqual({ state: "pending", txHash: H });
    chain.now = sentAt + validity + 1;
    expect(await hold.check(async () => absentOrUnknown(notFound))).toEqual({ state: "lapsed", txHash: H });
  });

  it("holds nothing for a request that waits for the owner, and passes on a failure before anything was sent", async () => {
    const hold = newHold();
    await hold.send(async () => ({ status: "needs-cosign" }));
    expect(hold.open).toBeUndefined();
    await expect(hold.send(() => Promise.reject(new Error("1508429 lovelace are missing")))).rejects.toThrow(/missing/);
    expect(hold.open).toBeUndefined();
  });

  it("keeps a held refill across a restart through its file, and forgets it once it lands", async () => {
    chain.now = sentAt;
    const file = join(mkdtempSync(join(tmpdir(), "live-hold-")), "held.json");
    const first = newHold(file);
    await first.send(lostAfterSend(first, unreachable));
    const restarted = newHold(file);
    expect(restarted.open).toEqual({ txHash: H, until: sentAt + validity });
    expect(await restarted.check(async () => true)).toEqual({ state: "landed", txHash: H });
    expect(newHold(file).open).toBeUndefined();
  });
});
