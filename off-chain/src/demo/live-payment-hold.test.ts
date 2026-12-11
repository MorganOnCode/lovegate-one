import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DEFAULT_PROTOCOL_PARAMETERS, resolveTxHash } from "@meshsdk/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { type ChainProvider, newMnemonic, walletFromMnemonic } from "../node.js";
import { CALL_VALIDITY_SLOTS, sendCallPayment } from "./live-call.js";
import { ADA, liveRound, RefillHold, type RoundStatus, serveCall, validityEnd } from "./live-round.js";

// Review findings exercise-production-payment-hold and
// complete-recovered-call-with-original-payment: a call payment whose submit
// answer is lost goes out through the live agent's own payment step, is held
// through a restart, keeps the agent from spending or handing its float to
// another task, and once the chain shows it, its call is served by its hash
// without paying again. The payment is a real Mesh transaction, built and
// signed from a disposable wallet; the chain and the seller are stand-ins.

// agent-3's float on preprod when the first live run paid its calls, and its vault.
const FLOAT_AT_START = 12_070_000n;
const STATUS: RoundStatus = { budgetLeft: 30n * ADA, float: FLOAT_AT_START, vaultBalance: 267_590_000n, frozen: false };
// A preprod slot near this demo's runs.
const TIP = 113_064_840;
// The float's one output: the refill that paid it.
const FLOAT_INPUT = "72f95fe34336b7bcecb53daad2515266aa44c6c258abec795e84008f2621a0ab";

const seller = { requests: [] as string[], url: "" };
const server = createServer((req, res) => {
  const paidWith = String(req.headers["x-payment-tx"] ?? "");
  seller.requests.push(paidWith);
  res.writeHead(paidWith ? 200 : 402, { "content-type": "application/json" });
  res.end("{}");
});
beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  seller.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/quote`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe("a call payment whose submit answer was lost", () => {
  it("is held through a restart and a pause request, then its call is served by its hash, with one submit", async () => {
    const dir = mkdtempSync(join(tmpdir(), "live-payment-hold-"));
    const holdFile = join(dir, "live-agent-held-payment-agent-3.json");
    const pauseFile = join(dir, "live-agent-pause-agent-3");
    const chain = { slot: TIP, found: null as boolean | null };
    const submitted: string[] = [];
    let floatAddress = "";
    // The node takes the payment, then the connection drops before its answer arrives.
    const provider = {
      fetchAddressUTxOs: async (address: string) =>
        address === floatAddress ? [{ input: { txHash: FLOAT_INPUT, outputIndex: 0 }, output: { address, amount: [{ unit: "lovelace", quantity: FLOAT_AT_START.toString() }] } }] : [],
      fetchProtocolParameters: async () => DEFAULT_PROTOCOL_PARAMETERS,
      submitTx: async (tx: string) => {
        submitted.push(tx);
        throw JSON.stringify({ code: "ECONNRESET", message: "socket hang up" });
      },
    } as unknown as ChainProvider;
    const wallet = await walletFromMnemonic(provider, 0, newMnemonic());
    floatAddress = await wallet.getChangeAddress();
    const sellerAddress = await (await walletFromMnemonic(provider, 0, newMnemonic())).getChangeAddress();

    const lines: string[] = [];
    const steps: string[] = [];
    const refills = new RefillHold(async () => chain.slot);
    const round = (n: number, payments: RefillHold) =>
      liveRound(n, {
        refills: { hold: refills, seen: async () => null },
        payments: { hold: payments, seen: async () => chain.found },
        serve: async (h) => void lines.push(await serveCall(seller.url, h)),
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

    // The agent restarts: the hold comes back from its file, with the
    // validity end signed into the bytes that were sent.
    const payments = new RefillHold(async () => chain.slot, holdFile);
    expect(payments.open).toEqual({ txHash, until: validityEnd(submitted[0]!) });
    expect(payments.open!.until).toBe(TIP + CALL_VALIDITY_SLOTS);

    // Another task asks for the float while the lookup cannot be read: no
    // spend, and no handoff, since the payment may still land.
    writeFileSync(pauseFile, "");
    await round(4, payments);
    expect(lines.at(-1)).toBe(`round 4: payment ${txHash} is not seen on chain yet; spending nothing until it lands or its validity ends`);

    // The chain shows it: that round serves the call it paid for, by its hash, and pays nothing.
    chain.found = true;
    await round(5, payments);
    expect(lines.slice(-2)).toEqual([`payment ${txHash} is on chain`, `payment ${txHash} confirmed; seller receipt served`]);
    expect(seller.requests).toEqual([txHash]);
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
