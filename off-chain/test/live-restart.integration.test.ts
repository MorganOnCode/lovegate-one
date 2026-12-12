// The live demo agent's call payments on a Yaci devnet, through the code the
// agent runs (live-call.ts, live-round.ts): one call is paid and credited to
// the seller. A second call's payment reaches the node while its answer is
// lost; the agent is then restarted from its hold file, as after a crash, and
// its rounds send nothing until that payment is found on chain (its first
// read failing, as an index that cannot answer), serve its call exactly once,
// and only then spend again. Runs only when a devnet is up.

import { existsSync, mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { config as loadDotenv } from "dotenv";
import { YaciProvider } from "@meshsdk/core";
import { deserializeTx } from "@meshsdk/core-cst";
import { afterAll, describe, expect, it } from "vitest";

import { waitPast } from "../src/node.js";
import { chainSlot, inputSpender, paymentSeen, sendCallPayment } from "../src/demo/live-call.js";
import { adaText, finishCall, liveRound, Receipts, redeemCall, redeemOwed, RefillHold } from "../src/demo/live-round.js";
import { devnetNetwork, fundedAccount, nodeReason, poll, waitForHash } from "./devnet.js";

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}
const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "";

const ADA = 1_000_000n;

/** What `seller` holds from transaction `txHash`, in lovelace. */
async function paidBy(provider: YaciProvider, seller: string, txHash: string): Promise<bigint[]> {
  return (await provider.fetchUTxOs(txHash))
    .filter((u) => u.output.address === seller)
    .map((u) => BigInt(u.output.amount.find((a) => a.unit === "lovelace")!.quantity));
}

// The demo seller's answers (seller.ts), on loopback: a call served once
// per payment hash, then "payment already used" naming it. Every receipt
// request is counted by hash.
const asked: string[] = [];
const servedOnce = new Set<string>();
const seller = createServer((req, res) => {
  const paidWith = String(req.headers["x-payment-tx"] ?? "");
  asked.push(paidWith);
  res.writeHead(servedOnce.has(paidWith) ? 402 : 200, { "content-type": "application/json" });
  res.end(JSON.stringify(servedOnce.has(paidWith) ? { error: "payment already used", paidWith } : { quote: "ADA/USD 0.4521", paidWith }));
  servedOnce.add(paidWith);
});
afterAll(() => new Promise<void>((r) => seller.close(() => r())));

(canRun ? describe : describe.skip)("the live agent's call payments on a Yaci devnet, across a restart", () => {
  it(
    "credits the seller once per call, and after a lost answer and a restart sends nothing until that payment is found, then serves it once",
    async () => {
      const real = new YaciProvider(indexerUrl, adminUrl);
      const network = await devnetNetwork(real, indexerUrl, adminUrl);
      const agent = await fundedAccount(real, ["20"]);
      const payee = await fundedAccount(real, ["2"]);
      await new Promise<void>((r) => seller.listen(0, "127.0.0.1", r));
      const sellerUrl = `http://127.0.0.1:${(seller.address() as AddressInfo).port}/quote`;
      const dir = mkdtempSync(join(tmpdir(), "live-hold-"));
      const file = join(dir, "held-payment.json");
      const receipts = new Receipts(join(dir, "receipts.json"));
      const lines: string[] = [];
      const log = (l: string) => void lines.push(l);
      // The agent's own receipt step: owe it on disk, then ask the seller.
      const serve = async (h: string) => {
        receipts.add(h);
        await redeemOwed(receipts, h, (x) => redeemCall(sellerUrl, x), log);
      };

      // A call paid as the agent pays it, and served once it confirms.
      const before = new RefillHold(() => chainSlot(real), file);
      const first = await sendCallPayment(before, { network, provider: real }, agent.wallet, payee.address, ADA, await chainSlot(real), (h) => log(`signed the payment: ${h}`));
      if ("refused" in first || first.status !== "submitted") throw new Error(`expected an answered submit, got ${JSON.stringify(first)}`);
      // Confirmed as the agent confirms a payment: once its float's listing is past it.
      await finishCall(before, first.txHash, { confirm: (h) => waitPast(real, h, [agent.address]), serve, receipts, log });
      expect(lines).toContain(`seller receipt for payment ${first.txHash}: served`);
      expect(before.open).toBeUndefined();
      expect(await paidBy(real, payee.address, first.txHash)).toEqual([ADA]);
      // The devnet's indexer can show a block before the node that takes
      // submissions has adopted it; a payment built from its change then
      // reads as spending spent inputs. Wait two blocks past it.
      const landedAt = Number((await real.get(`txs/${first.txHash}`)).block_height);
      await poll(
        async () => Number((await real.get("blocks/latest")).height),
        (height) => height >= landedAt + 2,
        120,
        1000,
      );

      // A call whose payment reaches the node but whose answer is lost.
      const lossy = new YaciProvider(indexerUrl, adminUrl);
      const send = lossy.submitTx.bind(lossy);
      let lostBytes = "";
      let nodeAnswer = "";
      lossy.submitTx = async (cbor: string) => {
        lostBytes = cbor;
        nodeAnswer = await send(cbor).then(
          (h) => `took ${h}`,
          (err: unknown) => `refused: ${nodeReason(err)}`,
        );
        throw JSON.stringify({ code: "ECONNRESET", message: "socket hang up" });
      };
      const crashed = new RefillHold(() => chainSlot(real), file);
      const lost = await sendCallPayment(crashed, { network, provider: lossy }, agent.wallet, payee.address, ADA, await chainSlot(real));
      if ("refused" in lost || lost.status !== "unknown") throw new Error(`expected an unknown outcome, got ${JSON.stringify(lost)}`);
      // The node took it: only the answer was lost.
      expect(nodeAnswer).toBe(`took ${lost.txHash}`);
      const lostFee = BigInt(deserializeTx(lostBytes).body().fee());
      await waitForHash(real, lost.txHash);

      // A fresh agent process: the hold is read back from its file, and its
      // provider counts every submit it is asked for.
      const fresh = new YaciProvider(indexerUrl, adminUrl);
      const dispatched: string[] = [];
      const sendFresh = fresh.submitTx.bind(fresh);
      fresh.submitTx = async (cbor: string) => {
        dispatched.push(cbor);
        return sendFresh(cbor);
      };
      const payments = new RefillHold(() => chainSlot(fresh), file, (ref) => inputSpender(fresh, ref));
      expect(payments.open?.txHash).toBe(lost.txHash);
      // The lost payment's own bytes, delivered again through the agent's
      // watched submitter, go nowhere while it is held.
      await expect(payments.watch(fresh).submitTx(lostBytes)).rejects.toThrow(`transaction ${lost.txHash} is not settled yet; nothing was sent`);
      expect(dispatched).toEqual([]);
      const refills = new RefillHold(() => chainSlot(fresh), undefined, (ref) => inputSpender(fresh, ref));
      refills.shareWith(payments);
      const acted: number[] = [];
      let round = 0;
      // The first recovery read after the restart fails, as an index that
      // cannot answer does; later ones are the chain's own.
      let unavailable = 1;
      // Each round as the live agent runs it. Its status and its spend are
      // this test's: a round that reaches them would spend, so none may
      // until the held payment is served.
      const nextRound = () =>
        liveRound(++round, {
          refills: { hold: refills, seen: async () => true },
          payments: { hold: payments, seen: async (h) => (unavailable-- > 0 ? null : paymentSeen(fresh, h, agent.address)) },
          serve,
          waiting: async () => undefined,
          status: async () => ({ budgetLeft: 30n * ADA, float: 10n * ADA, vaultBalance: 100n * ADA, frozen: false }),
          act: async () => void acted.push(round),
          pauseFile: join(dir, "no-pause-file"),
          cosignEvery: 6,
          price: ADA,
          log,
        });
      // The failed read holds the round: nothing acts, nothing is sent.
      await nextRound();
      expect(lines.at(-1)).toBe(`round 1: payment ${lost.txHash} is not seen on chain yet; spending nothing until it lands or its validity ends`);
      expect(acted).toEqual([]);
      expect(dispatched).toEqual([]);
      const onChain = `payment ${lost.txHash} is on chain: 1.00 ADA, fee ${adaText(lostFee)}`;
      await poll(
        async () => (await nextRound(), lines.filter((l) => l === onChain).length),
        (n) => n > 0,
        120,
        1000,
      ).catch((err: unknown) => {
        throw new Error(`${String(err)}; last lines: ${lines.slice(-3).join(" | ")}`);
      });
      const servedAt = round;
      expect(servedAt).toBeGreaterThan(1);
      console.log(`lost-answer payment ${lost.txHash}: held ${servedAt - 1} round(s), the first on a failed read, then served`);
      expect(acted).toEqual([]);
      // The rounds after it spend again, and confirm and serve nothing a second time.
      await nextRound();
      await nextRound();
      expect(acted).toEqual([servedAt + 1, servedAt + 2]);
      expect(lines.filter((l) => l === onChain)).toHaveLength(1);
      expect(lines.filter((l) => l === `seller receipt for payment ${lost.txHash}: served`)).toHaveLength(1);
      expect(asked).toEqual([first.txHash, lost.txHash]);
      expect(receipts.list()).toEqual([]);
      expect(payments.open).toBeUndefined();
      expect(existsSync(file)).toBe(false);
      // Nothing was sent again, neither new bytes nor the lost payment's own.
      expect(dispatched).toEqual([]);
      expect(await paidBy(real, payee.address, first.txHash)).toEqual([ADA]);
      expect(await paidBy(real, payee.address, lost.txHash)).toEqual([ADA]);
    },
    10 * 60_000,
  );
});
