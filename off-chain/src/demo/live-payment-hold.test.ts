import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DEFAULT_PROTOCOL_PARAMETERS, resolveTxHash } from "@meshsdk/core";
import { deserializeTx } from "@meshsdk/core-cst";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { type ChainProvider, newMnemonic, walletFromMnemonic } from "../node.js";
import { CALL_VALIDITY_SLOTS, sendCallPayment } from "./live-call.js";
import { ADA, adaText, finishCall, liveRound, Receipts, redeemCall, redeemOwed, RefillHold, type RoundStatus, validityEnd } from "./live-round.js";

// A call payment goes out through the
// live agent's own payment step, held on disk before its bytes reach the
// submitter. One whose answer is lost is held through a restart, keeps the
// agent from spending or handing its float to another task, and once the
// chain shows it, its call is served by its hash without paying again. Either
// way its receipt is owed on disk before the payment stops being held, and
// stays owed until the seller serves that payment's call. The payment is a
// real Mesh transaction, built and signed from a disposable wallet; the chain
// and the seller are stand-ins.

// agent-3's float on preprod when the first live run paid its calls, and its vault.
const FLOAT_AT_START = 12_070_000n;
const STATUS: RoundStatus = { budgetLeft: 30n * ADA, float: FLOAT_AT_START, vaultBalance: 267_590_000n, frozen: false };
// A preprod slot near this demo's runs.
const TIP = 113_064_840;
// The float's one output: the refill that paid it.
const FLOAT_INPUT = "72f95fe34336b7bcecb53daad2515266aa44c6c258abec795e84008f2621a0ab";
/** The network fee a signed transaction's own body states, in lovelace. */
const signedFee = (tx: string) => deserializeTx(tx).body().fee().toString();

// Answers as the demo seller (seller.ts) does for a confirmed payment, or,
// with `unmatched`, a 200 that names no payment.
const seller = { requests: [] as string[], url: "", unmatched: false };
const server = createServer((req, res) => {
  const paidWith = String(req.headers["x-payment-tx"] ?? "");
  seller.requests.push(paidWith);
  res.writeHead(paidWith ? 200 : 402, { "content-type": "application/json" });
  res.end(JSON.stringify(paidWith && !seller.unmatched ? { quote: "ADA/USD 0.4521", paidWith } : {}));
});
beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  seller.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/quote`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

/**
 * agent-3's float as a disposable wallet with one output, a seller's address,
 * and a submitter that takes the bytes and then answers (`answer`) or drops
 * the connection. At the moment the bytes arrive it reads the saved hold.
 */
async function float(holdFile: string, answer: boolean) {
  const submitted: string[] = [];
  const heldAtSubmit: unknown[] = [];
  let floatAddress = "";
  const provider = {
    fetchAddressUTxOs: async (address: string) =>
      address === floatAddress ? [{ input: { txHash: FLOAT_INPUT, outputIndex: 0 }, output: { address, amount: [{ unit: "lovelace", quantity: FLOAT_AT_START.toString() }] } }] : [],
    fetchProtocolParameters: async () => DEFAULT_PROTOCOL_PARAMETERS,
    submitTx: async (tx: string) => {
      submitted.push(tx);
      heldAtSubmit.push(existsSync(holdFile) ? JSON.parse(readFileSync(holdFile, "utf8")) : undefined);
      if (answer) return resolveTxHash(tx);
      throw JSON.stringify({ code: "ECONNRESET", message: "socket hang up" });
    },
  } as unknown as ChainProvider;
  const wallet = await walletFromMnemonic(provider, 0, newMnemonic());
  floatAddress = await wallet.getChangeAddress();
  const sellerAddress = await (await walletFromMnemonic(provider, 0, newMnemonic())).getChangeAddress();
  return { provider, wallet, sellerAddress, submitted, heldAtSubmit };
}

describe("a call payment whose submit answer was lost", () => {
  it("is held through a restart and a pause request, then its call is served by its hash, with one submit", async () => {
    const dir = mkdtempSync(join(tmpdir(), "live-payment-hold-"));
    const holdFile = join(dir, "live-agent-held-payment-agent-3.json");
    const pauseFile = join(dir, "live-agent-pause-agent-3");
    const chain = { slot: TIP, found: null as boolean | null };
    const { provider, wallet, sellerAddress, submitted, heldAtSubmit } = await float(holdFile, false);

    const lines: string[] = [];
    const steps: string[] = [];
    const owedWhileServed: unknown[] = [];
    const receipts = new Receipts(join(dir, "live-agent-receipts-agent-3.json"));
    const refills = new RefillHold(async () => chain.slot);
    const round = (n: number, payments: RefillHold) =>
      liveRound(n, {
        refills: { hold: refills, seen: async () => null },
        payments: { hold: payments, seen: async () => chain.found },
        serve: async (h) => {
          receipts.add(h);
          owedWhileServed.push(receipts.list());
          await redeemOwed(receipts, h, (x) => redeemCall(seller.url, x), (line) => lines.push(line));
        },
        waiting: async () => undefined,
        status: async () => STATUS,
        act: async (step) => {
          steps.push(step);
          if (step !== "buy") return;
          const sent = await sendCallPayment(payments, { network: "preprod", provider }, wallet, sellerAddress, ADA, chain.slot);
          lines.push(`buy: ${"refused" in sent ? "refused" : sent.status}`);
        },
        pauseFile,
        cosignEvery: 6,
        price: ADA,
        log: (line) => lines.push(line),
      });

    // Round 3 buys: the payment's bytes go out once and its answer is lost.
    await round(3, new RefillHold(async () => chain.slot, holdFile));
    expect(steps).toEqual(["buy"]);
    expect(lines.at(-1)).toBe("buy: unknown");
    expect(submitted).toHaveLength(1);
    const txHash = resolveTxHash(submitted[0]!);
    // Already saved when the bytes reached the submitter, with the validity
    // end signed into them, the float output it spends, and what it moves:
    // the price and its fee as its signed bytes state it.
    expect(heldAtSubmit).toEqual([{ txHash, until: validityEnd(submitted[0]!), input: `${FLOAT_INPUT}#0`, amount: ADA.toString(), fee: signedFee(submitted[0]!) }]);

    // The agent restarts: the hold comes back from its file, with the
    // validity end signed into the bytes that were sent.
    const payments = new RefillHold(async () => chain.slot, holdFile);
    expect(payments.open).toEqual(heldAtSubmit[0]);
    expect(payments.open!.until).toBe(TIP + CALL_VALIDITY_SLOTS);

    // Another task asks for the float while the lookup cannot be read: no
    // spend, and no handoff, since the payment may still land.
    writeFileSync(pauseFile, "");
    await round(4, payments);
    expect(lines.at(-1)).toBe(`round 4: payment ${txHash} is not seen on chain yet; spending nothing until it lands or its validity ends`);

    // The chain shows it: that round serves the call it paid for, by its hash, and pays nothing.
    chain.found = true;
    await round(5, payments);
    // With what it moved, kept since its dispatch though its answer was lost: the price and its network fee.
    expect(lines.slice(-2)).toEqual([`payment ${txHash} is on chain: 1.00 ADA, fee ${adaText(BigInt(signedFee(submitted[0]!)))}`, `seller receipt for payment ${txHash}: served`]);
    expect(seller.requests).toEqual([txHash]);
    // Owed on disk while the receipt was asked for, and no longer once it was served.
    expect(owedWhileServed).toEqual([[txHash]]);
    expect(receipts.list()).toEqual([]);
    expect(payments.open).toBeUndefined();
    expect(existsSync(holdFile)).toBe(false);

    // Only now is the float handed over.
    await round(6, payments);
    expect(lines.at(-1)).toBe(`paused for another task: nothing of mine is held, unconfirmed or waits for the owner; spending nothing until ${pauseFile} is removed`);
    expect(steps).toEqual(["buy"]);
    expect(submitted).toHaveLength(1);
    expect(lines.filter((l) => l.startsWith("paused"))).toHaveLength(1);
  });
});

describe("a call payment whose submit was answered", () => {
  it("owes its receipt on disk before it stops being held, and until the seller serves that payment's call", async () => {
    const dir = mkdtempSync(join(tmpdir(), "live-payment-hold-"));
    const holdFile = join(dir, "live-agent-held-payment-agent-3.json");
    const receipts = new Receipts(join(dir, "live-agent-receipts-agent-3.json"));
    seller.requests = [];
    const { provider, wallet, sellerAddress, submitted, heldAtSubmit } = await float(holdFile, true);
    const payments = new RefillHold(async () => TIP, holdFile);
    const sent = await sendCallPayment(payments, { network: "preprod", provider }, wallet, sellerAddress, ADA, TIP);
    if ("refused" in sent || sent.status !== "submitted") throw new Error(`expected an answered submit, got ${JSON.stringify(sent, (_, v) => (typeof v === "bigint" ? String(v) : v))}`);
    expect(sent.txHash).toBe(resolveTxHash(submitted[0]!));
    expect(heldAtSubmit).toEqual([{ txHash: sent.txHash, until: TIP + CALL_VALIDITY_SLOTS, input: `${FLOAT_INPUT}#0`, amount: ADA.toString(), fee: signedFee(submitted[0]!) }]);

    const lines: string[] = [];
    const atServe: { held: boolean; owed: string[] }[] = [];
    const log = (line: string) => void lines.push(line);
    // The seller's first answer names no payment: the receipt stays owed.
    seller.unmatched = true;
    await finishCall(payments, sent.txHash, {
      confirm: async () => {},
      serve: async (h) => {
        atServe.push({ held: existsSync(holdFile), owed: receipts.list() });
        await redeemOwed(receipts, h, (x) => redeemCall(seller.url, x), log);
      },
      receipts,
      log,
    });
    expect(atServe).toEqual([{ held: false, owed: [sent.txHash] }]);
    expect(lines).toEqual([`payment ${sent.txHash} confirmed`, `seller receipt for payment ${sent.txHash}: refused (200)`]);
    expect(receipts.list()).toEqual([sent.txHash]);
    // A later round asks for that receipt again, and only that.
    seller.unmatched = false;
    await redeemOwed(receipts, sent.txHash, (x) => redeemCall(seller.url, x), log);
    expect(lines.at(-1)).toBe(`seller receipt for payment ${sent.txHash}: served`);
    expect(receipts.list()).toEqual([]);
    expect(seller.requests).toEqual([sent.txHash, sent.txHash]);
    expect(payments.open).toBeUndefined();
    expect(submitted).toHaveLength(1);
  });
});

describe("a held refill a round finds landed", () => {
  // A landed
  // refill is settled when the round sees it; only a paid call waits for its
  // receipt. The refill here is the one that paid the float its one output.
  it("is no longer held on disk when the round acknowledges a pause", async () => {
    const dir = mkdtempSync(join(tmpdir(), "live-refill-hold-"));
    const refillFile = join(dir, "live-agent-held-agent-3.json");
    const pauseFile = join(dir, "live-agent-pause-agent-3");
    writeFileSync(pauseFile, "");
    const refills = new RefillHold(async () => TIP, refillFile);
    refills.dispatching(FLOAT_INPUT, TIP + 600);
    const lines: string[] = [];
    const heldAtPause: boolean[] = [];
    await liveRound(7, {
      refills: { hold: refills, seen: async () => true },
      payments: { hold: new RefillHold(async () => TIP), seen: async () => null },
      serve: async () => {
        throw new Error("no call is served");
      },
      waiting: async () => undefined,
      status: async () => STATUS,
      act: async () => {
        throw new Error("nothing is spent while paused");
      },
      pauseFile,
      cosignEvery: 6,
      price: ADA,
      log: (line) => {
        if (line.startsWith("paused")) heldAtPause.push(existsSync(refillFile));
        lines.push(line);
      },
    });
    expect(lines[0]).toBe(`refill ${FLOAT_INPUT} landed`);
    expect(lines.at(-1)).toBe(`paused for another task: nothing of mine is held, unconfirmed or waits for the owner; spending nothing until ${pauseFile} is removed`);
    expect(heldAtPause).toEqual([false]);
  });
});
