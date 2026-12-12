import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  absentOrUnknown,
  adoptLegacyJournal,
  journalLine,
  keepsReserve,
  liveRound,
  reconcileQueue,
  redeemCall,
  RefillHold,
  reserveRefill,
  sendRefill,
  roundStep,
  signCallKeepingReserve,
} from "./live-round.js";

// The live demo's float drained while the owner left 9 ADA refill requests
// unanswered: each expired, the agent kept paying 1 ADA calls, and at
// 1.55 ADA the float could no longer pay a refill's own fee (about 3.3 ADA
// with change), so no refill could be built again. Floats below are the live log's.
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

  // The owner chose that agent-3 refills its low float by itself, under the
  // 8 ADA co-sign amount, rather than asking the owner for every refill.
  it("is the most the agent may take without the owner: the co-sign amount less its fee", async () => {
    // Live preprod quote: the fee is the treasury output's minimum, 1.14 ADA.
    const live = async (a: bigint) => a + 1_140_000n;
    const amount = await reserveRefill({ cosignAbove: 8n * ADA, price: ADA, budgetLeft: 30n * ADA }, live);
    expect(amount).toBe(6_860_000n);
    expect(await live(amount!)).toBe(8n * ADA);
  });

  it("is a call with its fee plus the reserve, for the owner, when the co-sign amount less its fee is less", async () => {
    // 6 ADA less its 1 ADA fee is 5 ADA, under the 6 ADA least refill.
    expect(await at({ cosignAbove: 6n * ADA })).toBe(6n * ADA);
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
  // No second refill for the same need while the first may still land.
  const H = "72f95fe34336b7bcecb53daad2515266aa44c6c258abec795e84008f2621a0ab";
  // A preprod slot near this demo's runs, and the signed validity end of a
  // refill built then: SPEND_TTL_MS (10 minutes) of one-second slots later.
  const sentSlot = 113_064_840;
  const until = sentSlot + 600;
  // What Mesh throws (parseHttpError's JSON text) for a lookup the provider
  // answered 404, for one it could not answer, and for a 502 from a gateway.
  const notFound = JSON.stringify({ data: { status_code: 404, error: "Not Found" }, headers: {}, status: 404 });
  const unreachable = JSON.stringify({ code: "ECONNRESET", message: "socket hang up" });
  const badGateway = JSON.stringify({ data: "<html>502 Bad Gateway</html>", headers: {}, status: 502 });
  // The chain tip's slot, which the hold reads before every lookup.
  const chain = { slot: sentSlot };
  const newHold = (file?: string) => new RefillHold(async () => chain.slot, file);
  // A refill whose bytes went to the submitter (as the watched provider
  // reports them, with its signed validity end) and whose answer was then lost.
  const lostAfterSend = (hold: RefillHold, err: string) => async () => {
    hold.dispatching(H, until);
    throw err;
  };

  it("holds a refill whose submit answer was lost, and the next round's gate spends nothing while it cannot be read", async () => {
    chain.slot = sentSlot;
    const hold = newHold();
    const spends: string[] = [];
    const round = (seen: () => Promise<boolean | null>) =>
      hold.gate(seen, async () => {
        spends.push("refill");
        return hold.send(lostAfterSend(hold, unreachable));
      });
    // Round 1: nothing held; the connection drops after the bytes left, so it is held by its hash.
    expect(await round(async () => null)).toEqual({ state: "spent", value: { status: "unknown", txHash: H } });
    // Round 2, past its validity end: the lookup fails, which proves nothing, so no spend.
    chain.slot = until + 1;
    expect(await round(async () => absentOrUnknown(unreachable))).toEqual({ state: "pending", txHash: H });
    expect(spends).toEqual(["refill"]);
  });

  it("holds an acknowledged refill until the chain shows it", async () => {
    chain.slot = sentSlot;
    const hold = newHold();
    await hold.send(async () => {
      hold.dispatching(H, until);
      return { status: "submitted", txHash: H };
    });
    expect(await hold.check(async () => absentOrUnknown(notFound))).toEqual({ state: "pending", txHash: H, details: {} });
    expect(await hold.check(async () => true)).toEqual({ state: "landed", txHash: H, details: {} });
    expect(await hold.check(async () => true)).toEqual({ state: "none" });
  });

  // A 404 can come from an index behind the chain, and so can a second one:
  // absence counts only once the index, read after the tip passed the
  // validity end, shows the input the refill spends unspent, or spent by
  // another transaction. The input is the vault output the refill spent.
  it("releases a refill as absent only when the index shows its input unspent or spent by another, read after the tip passed its validity end", async () => {
    const input = "4d1e2c3b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f00f#0";
    const other = "9c1f0c3b5e6a7d8e9f00112233445566778899aabbccddeeff00112233445566";
    const spentBy: { by: string | null | undefined } = { by: undefined };
    const asked: string[] = [];
    const hold = new RefillHold(async () => chain.slot, undefined, async (ref) => (asked.push(ref), spentBy.by));
    chain.slot = sentSlot;
    expect(
      await hold.send(async () => {
        hold.dispatching(H, until, input);
        throw badGateway;
      }),
    ).toEqual({ status: "unknown", txHash: H });
    // Before the validity end, a 404 and an unspent input prove nothing: it may still land.
    chain.slot = until;
    spentBy.by = null;
    expect(await hold.check(async () => absentOrUnknown(notFound))).toEqual({ state: "pending", txHash: H, details: {} });
    // The tip passes the validity end only while the lookup is under way:
    // that 404 was not read after the expiry, so it proves nothing yet.
    expect(
      await hold.check(async () => {
        chain.slot = until + 1;
        return absentOrUnknown(notFound);
      }),
    ).toEqual({ state: "pending", txHash: H, details: {} });
    expect(asked).toEqual([]);
    // After it: repeated 404s while the index cannot say who spent the input, or says the refill did (its lookup lagging), keep it held.
    spentBy.by = undefined;
    expect(await hold.check(async () => absentOrUnknown(notFound))).toEqual({ state: "pending", txHash: H, details: {} });
    expect(await hold.check(async () => absentOrUnknown(notFound))).toEqual({ state: "pending", txHash: H, details: {} });
    spentBy.by = H;
    expect(await hold.check(async () => absentOrUnknown(notFound))).toEqual({ state: "pending", txHash: H, details: {} });
    // A failed lookup proves nothing, whatever the index says of the input.
    spentBy.by = null;
    expect(await hold.check(async () => absentOrUnknown(unreachable))).toEqual({ state: "pending", txHash: H, details: {} });
    expect(asked).toEqual([input, input, input]);
    expect(await hold.check(async () => absentOrUnknown(notFound))).toEqual({ state: "lapsed", txHash: H, details: {} });
    // Spent by another transaction: this one can never land.
    const again = new RefillHold(async () => chain.slot, undefined, async () => other);
    again.dispatching(H, until, input);
    expect(await again.check(async () => absentOrUnknown(notFound))).toEqual({ state: "lapsed", txHash: H, details: {} });
    // A hold that kept no input never lapses on absence.
    const bare = new RefillHold(async () => chain.slot, undefined, async () => null);
    bare.dispatching(H, until);
    expect(await bare.check(async () => absentOrUnknown(notFound))).toEqual({ state: "pending", txHash: H, details: {} });
  });

  // One transaction outstanding across the agent's holds: a refill held
  // stops a payment's dispatch, and a payment held stops a refill's.
  it("refuses a dispatch on either of two shared holds while the other holds a transaction", () => {
    const refills = newHold();
    const payments = newHold();
    refills.shareWith(payments);
    refills.dispatching(H, until);
    expect(() => payments.dispatching("9c".repeat(32), until)).toThrow(`transaction ${H} is not settled yet; nothing was sent`);
    expect(payments.open).toBeUndefined();
    refills.landed();
    payments.dispatching("9c".repeat(32), until);
    expect(() => refills.dispatching(H, until)).toThrow(`transaction ${"9c".repeat(32)} is not settled yet; nothing was sent`);
  });

  // The fee held before a refill's bytes leave is the fee of
  // the refill built, even when the fee Settings change between the quote
  // and the build. Each read of the Settings below returns the next one: the
  // 1.14 ADA protocol fee of this demo's refills, then a raised 1.52 ADA.
  it("holds the fee of the refill it built, from the same read of the fee Settings", async () => {
    const hold = newHold();
    const settings = ["1140000", "1520000"];
    let reads = 0;
    const read = (fees?: string) => fees ?? settings[Math.min(reads++, settings.length - 1)]!;
    let heldFee: string | undefined;
    let builtFee: bigint | undefined;
    await sendRefill(
      hold,
      {
        feeSettings: async () => read(),
        refillCost: async (_a, fees) => ({ feeFromVault: BigInt(read(fees)) }),
        requestRefill: async (amount, fees) => {
          const fee = BigInt(read(fees));
          builtFee = fee;
          hold.dispatching(H, until);
          heldFee = hold.open?.fee;
          return { status: "submitted", txHash: H, amount, fee };
        },
      },
      6n * ADA,
      { what: "a refill of 6.00 ADA", wait: async () => {}, log: () => {} },
    );
    expect([heldFee, builtFee]).toEqual(["1140000", 1_140_000n]);
  });

  it("holds nothing for a request that waits for the owner, and passes on a failure before anything was sent", async () => {
    const hold = newHold();
    await hold.send(async () => ({ status: "needs-cosign" }));
    expect(hold.open).toBeUndefined();
    await expect(hold.send(() => Promise.reject(new Error("1508429 lovelace are missing")))).rejects.toThrow(/missing/);
    expect(hold.open).toBeUndefined();
    // A refill without a validity end is refused before it is sent.
    await expect(hold.send(async () => hold.dispatching(H, Number.NaN))).rejects.toThrow(/validity end/);
    expect(hold.open).toBeUndefined();
  });

  it("keeps a held refill across a restart through its file, and forgets it once it lands", async () => {
    chain.slot = sentSlot;
    const file = join(mkdtempSync(join(tmpdir(), "live-hold-")), "held.json");
    const first = newHold(file);
    await first.send(lostAfterSend(first, unreachable));
    const restarted = newHold(file);
    expect(restarted.open).toEqual({ txHash: H, until });
    expect(await restarted.check(async () => true)).toEqual({ state: "landed", txHash: H, details: {} });
    expect(newHold(file).open).toBeUndefined();
  });

  // The hold is the one outstanding transaction: the submitter it watches
  // sends nothing else, nor the held transaction's own bytes again, until
  // the chain settles it.
  it("refuses every dispatch while a transaction is held, the held one's own included, and keeps its record", async () => {
    chain.slot = sentSlot;
    const file = join(mkdtempSync(join(tmpdir(), "live-hold-")), "held.json");
    const hold = newHold(file);
    await hold.send(lostAfterSend(hold, unreachable));
    const kept = readFileSync(file, "utf8");
    const other = "1c".repeat(32);
    expect(() => hold.dispatching(H, until)).toThrow(`transaction ${H} is not settled yet; nothing was sent`);
    expect(() => hold.dispatching(other, until + 5)).toThrow(`transaction ${H} is not settled yet; nothing was sent`);
    // After a restart too, read back from its file.
    expect(() => newHold(file).dispatching(H, until)).toThrow(/not settled yet/);
    expect(readFileSync(file, "utf8")).toBe(kept);
  });

  it("settles a transaction whose scripts failed on chain at once, without waiting for its validity end", async () => {
    chain.slot = sentSlot;
    const hold = newHold();
    await hold.send(lostAfterSend(hold, unreachable));
    expect(await hold.check(async () => "failed")).toEqual({ state: "failed", txHash: H, details: {} });
    expect(hold.open).toBeUndefined();
  });

  it("refuses to start from a hold file it cannot read", () => {
    const dir = mkdtempSync(join(tmpdir(), "live-hold-"));
    const cut = join(dir, "cut.json");
    writeFileSync(cut, `{"txHash":"${H}","un`);
    expect(() => newHold(cut)).toThrow(/cannot be read/);
    const noEnd = join(dir, "no-end.json");
    writeFileSync(noEnd, JSON.stringify({ txHash: H, until: null }));
    expect(() => newHold(noEnd)).toThrow(/cannot be read/);
  });
});

describe("what the service journal gets for an error", () => {
  // A provider's words never reach the journal.
  const marker = "DIAGMARKER";
  it("keeps the stage, known code and status and drops everything else", () => {
    const meshError = JSON.stringify({ data: { message: marker }, headers: { "x-trace": marker }, status: 503 });
    expect(journalLine("refill follow-up", meshError)).toBe("refill follow-up, status 503");
    const thrown = Object.assign(new Error(`upstream said ${marker}`), { code: "ECONNRESET" });
    expect(journalLine("round failed", thrown)).toBe("round failed, Error, code ECONNRESET");
    // Values shaped like a name or a code but not known ones are dropped.
    class DiagMarker extends Error {}
    const shaped = Object.assign(new DiagMarker("x"), { name: "DiagMarker", code: "DIAGMARKER_LEAK", status: 7 });
    expect(journalLine("round failed", shaped)).toBe("round failed");
  });
});

describe("the co-sign queue each round", () => {
  // An expired request still holds its
  // inputs until the chain settles it.
  const mine = "72f95fe34336b7bcecb53daad2515266aa44c6c258abec795e84008f2621a0ab";
  const theirs = "9c1f0c3b5e6a7d8e9f00112233445566778899aabbccddeeff00112233445566";
  const validUntil = Date.parse("2026-12-11T10:24:00Z");
  const row = (id: string, vault: string) => ({ id, request: { id, vault, validUntil } });
  const never = async () => {
    throw new Error("looked up a request it does not own");
  };

  it("keeps a request waiting until the tip is a slot past its validity end, unless its co-sign is on chain", async () => {
    expect(await reconcileQueue([row(mine, "agent-3")], "agent-3", validUntil + 1000, async () => false)).toEqual({ waiting: mine, retire: [], unresolved: [] });
    expect(await reconcileQueue([row(mine, "agent-3")], "agent-3", validUntil + 1000, async () => null)).toEqual({ waiting: mine, retire: [], unresolved: [] });
    // The owner's co-sign landed but its queue file was not removed: no answer can change it.
    expect(await reconcileQueue([row(mine, "agent-3")], "agent-3", validUntil + 1000, async () => true)).toEqual({ waiting: undefined, retire: [{ id: mine, landed: true }], unresolved: [] });
  });

  it("retires an expired request only when the chain settles it", async () => {
    const after = validUntil + 1001;
    expect(await reconcileQueue([row(mine, "agent-3")], "agent-3", after, async () => false)).toEqual({ waiting: undefined, retire: [{ id: mine, landed: false }], unresolved: [] });
    expect(await reconcileQueue([row(mine, "agent-3")], "agent-3", after, async () => true)).toEqual({ waiting: undefined, retire: [{ id: mine, landed: true }], unresolved: [] });
    expect(await reconcileQueue([row(mine, "agent-3")], "agent-3", after, async () => null)).toEqual({
      waiting: mine,
      retire: [],
      unresolved: [{ id: mine, why: "unchecked" }],
    });
  });

  it("retires nothing when the tip's time cannot be read", async () => {
    await expect(reconcileQueue([row(mine, "agent-3")], "agent-3", Number.NaN, async () => false)).rejects.toThrow(/tip/);
  });

  it("counts an unreadable queue file as waiting and leaves another vault's request alone", async () => {
    expect(await reconcileQueue([{ id: mine, problem: "unreadable (Unexpected end of JSON input)" }, row(theirs, "agent-1")], "agent-3", validUntil + 5000, never)).toEqual({
      waiting: mine,
      retire: [],
      unresolved: [{ id: mine, why: "unreadable" }],
    });
  });
});

// The buyer before this one kept its outstanding transaction in
// .live-unsettled.json; this buyer's holds read only their own files.
describe("the previous buyer's journal", () => {
  const H = "72f95fe34336b7bcecb53daad2515266aa44c6c258abec795e84008f2621a0ab";
  // A preprod time, and the one-second slot that holds it: preprod's slot
  // 86,400 began at 1,655,769,600 s, its Shelley era's start.
  const untilMs = 1_768_834_440_000;
  const untilSlot = 86_400 + (untilMs - 1_655_769_600_000) / 1000;
  const files = () => {
    const dir = mkdtempSync(join(tmpdir(), "live-legacy-"));
    return { legacy: join(dir, ".live-unsettled.json"), holds: { payment: join(dir, "held-payment.json"), refill: join(dir, "held.json") } };
  };

  it("is taken over by the matching hold, which then refuses any dispatch until the chain settles it", async () => {
    const f = files();
    writeFileSync(f.legacy, JSON.stringify({ txHash: H, until: untilMs, kind: "payment", amount: "1000000", fee: "0", inputs: [], outputs: [] }));
    expect(adoptLegacyJournal(f.legacy, f.holds)).toBe(H);
    expect(existsSync(f.legacy)).toBe(false);
    const hold = new RefillHold(async () => 0, f.holds.payment);
    expect(hold.open).toEqual({ txHash: H, until: untilSlot, amount: "1000000" });
    expect(() => hold.dispatching(H, untilSlot)).toThrow(/not settled yet/);
  });

  it("stops the agent when it cannot be read, has no end, or meets a hold already holding another transaction", () => {
    const unreadable = files();
    writeFileSync(unreadable.legacy, `{"txHash":"${H}","un`);
    expect(() => adoptLegacyJournal(unreadable.legacy, unreadable.holds)).toThrow(/cannot be taken over/);
    const noEnd = files();
    writeFileSync(noEnd.legacy, JSON.stringify({ txHash: H, until: null, kind: "refill", amount: "5000000", fee: "50000" }));
    expect(() => adoptLegacyJournal(noEnd.legacy, noEnd.holds)).toThrow(/cannot be taken over/);
    const both = files();
    writeFileSync(both.legacy, JSON.stringify({ txHash: H, until: untilMs, kind: "refill", amount: "5000000", fee: "50000" }));
    writeFileSync(both.holds.refill, JSON.stringify({ txHash: "1c".repeat(32), until: untilSlot }));
    expect(() => adoptLegacyJournal(both.legacy, both.holds)).toThrow(/both name an outstanding transaction/);
    expect(existsSync(both.legacy)).toBe(true);
    // The payment hold holding something stops a refill's takeover too: one transaction outstanding in all.
    const crossed = files();
    writeFileSync(crossed.legacy, JSON.stringify({ txHash: H, until: untilMs, kind: "refill", amount: "5000000", fee: "50000" }));
    writeFileSync(crossed.holds.payment, JSON.stringify({ txHash: "1c".repeat(32), until: untilSlot }));
    expect(() => adoptLegacyJournal(crossed.legacy, crossed.holds)).toThrow(/both name an outstanding transaction/);
    expect(existsSync(crossed.legacy)).toBe(true);
    expect(existsSync(crossed.holds.refill)).toBe(false);
    expect(adoptLegacyJournal(files().legacy, files().holds)).toBeNull();
  });
});

// The console keeps a loop's vault and pace from its round lines once its
// start line has left the log's tail.
describe("a round's status line", () => {
  it("names the loop's vault and pace", async () => {
    const lines: string[] = [];
    const none = new RefillHold(async () => 0);
    await liveRound(9, {
      refills: { hold: none, seen: async () => null },
      payments: { hold: new RefillHold(async () => 0), seen: async () => null },
      serve: async () => {},
      waiting: async () => "fb542ff2562590dea70cb5644450cf1a5f4a517fef645cca5267d08d18d0309a",
      status: async () => ({ budgetLeft: 21_000_000n, float: 9_400_000n, vaultBalance: 258_590_000n, frozen: false }),
      act: async () => {},
      pauseFile: join(tmpdir(), "no-such-pause-file"),
      cosignEvery: 6,
      price: 1_000_000n,
      log: (l) => lines.push(l),
      identity: "agent-3, a round every 30 s",
    });
    expect(lines[0]).toBe("round 9: budget left 21.00 ADA, float 9.40 ADA, in the vault 258.59 ADA; agent-3, a round every 30 s");
  });
});

// A confirmed movement is said before its hold goes, so an
// interruption in between says it again (the panel counts it once by hash)
// rather than never; a movement the previous buyer already reported is not
// said a second time.
describe("what landed while held", () => {
  const H = "72f95fe34336b7bcecb53daad2515266aa44c6c258abec795e84008f2621a0ab";
  const P = "ced65af999ede460eb4d380d49b166d9cb4a064cbffcad23898f69e0ca2b9332";
  const round = (refills: RefillHold, payments: RefillHold, log: (l: string) => void, served: string[] = []) =>
    liveRound(7, {
      refills: { hold: refills, seen: async () => true },
      payments: { hold: payments, seen: async () => true },
      serve: async (h) => void served.push(h),
      waiting: async () => undefined,
      status: async () => ({ budgetLeft: 21_000_000n, float: 9_400_000n, vaultBalance: 258_590_000n, frozen: false }),
      act: async () => {},
      pauseFile: join(tmpdir(), "no-such-pause-file"),
      cosignEvery: 6,
      price: 1_000_000n,
      log,
    });

  it("says a landed refill with its amount and fee while its hold is still on disk, then lets it go", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "live-landed-")), "held.json");
    writeFileSync(file, JSON.stringify({ txHash: H, until: 600, amount: "6000000", fee: "1140000" }));
    const onDisk: boolean[] = [];
    const lines: string[] = [];
    await round(new RefillHold(async () => 0, file), new RefillHold(async () => 0), (l) => {
      lines.push(l);
      onDisk.push(existsSync(file));
    });
    expect(lines[0]).toBe(`refill ${H} landed: 6.00 ADA, fee 1.14 ADA`);
    expect(onDisk[0]).toBe(true);
    expect(existsSync(file)).toBe(false);
  });

  it("does not say again a payment the previous buyer reported, and still asks for its receipt", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "live-landed-")), "held-payment.json");
    writeFileSync(file, JSON.stringify({ txHash: P, until: 600, amount: "1000000", reported: true }));
    const lines: string[] = [];
    const served: string[] = [];
    await round(new RefillHold(async () => 0), new RefillHold(async () => 0, file), (l) => lines.push(l), served);
    expect(lines).toEqual([]);
    expect(served).toEqual([P]);
  });
});

// The seller says "payment already used" while its first
// check of a payment is still running, and that check can fail; only an
// answer naming the payment as served, or used by a completed receipt,
// lets the agent stop asking for it.
describe("the seller's answer to a receipt request", () => {
  const P = "ced65af999ede460eb4d380d49b166d9cb4a064cbffcad23898f69e0ca2b9332";
  const answers = (status: number, body: unknown) =>
    new Promise<{ url: string; close: () => void }>((resolve) => {
      const server = createServer((_req, res) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      });
      server.listen(0, "127.0.0.1", () => resolve({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/quote`, close: () => server.close() }));
    });

  for (const [status, body, read] of [
    [200, { quote: "ADA/USD 0.4521", paidWith: P }, "served"],
    [402, { error: "payment already used", paidWith: P }, "already redeemed"],
    [409, { error: "payment check in progress", paidWith: P }, "pending"],
    // An older seller's answer, naming no payment: not proof it was served.
    [402, { error: "payment already used" }, "refused (402)"],
    [200, { quote: "ADA/USD 0.4521" }, "refused (200)"],
  ] as const) {
    it(`reads ${status} ${JSON.stringify(body)} as ${read}`, async () => {
      const seller = await answers(status, body);
      try {
        expect(await redeemCall(seller.url, P)).toBe(read);
      } finally {
        seller.close();
      }
    });
  }
});
