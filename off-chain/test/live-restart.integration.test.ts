// The live demo agent's call payments on a Yaci devnet, through the code the
// agent runs (live-call.ts, live-round.ts): one call is paid and credited to
// the seller. A second call's payment reaches the node while its answer is
// lost; the agent is then restarted from its hold file, as after a crash, and
// its rounds send nothing until that payment is found on chain, serve its
// call exactly once, and only then spend again. Runs only when a devnet is up.

import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { config as loadDotenv } from "dotenv";
import { YaciProvider } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { waitForTx } from "../src/node.js";
import { chainSlot, sendCallPayment, txLookup } from "../src/demo/live-call.js";
import { finishCall, liveRound, RefillHold } from "../src/demo/live-round.js";
import { devnetNetwork, fundedAccount, poll } from "./devnet.js";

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

(canRun ? describe : describe.skip)("the live agent's call payments on a Yaci devnet, across a restart", () => {
  it(
    "credits the seller once per call, and after a lost answer and a restart sends nothing until that payment is found, then serves it once",
    async () => {
      const real = new YaciProvider(indexerUrl, adminUrl);
      const network = await devnetNetwork(real, indexerUrl, adminUrl);
      const agent = await fundedAccount(real, ["20"]);
      const seller = await fundedAccount(real, ["2"]);
      const file = join(mkdtempSync(join(tmpdir(), "live-hold-")), "held-payment.json");
      const lines: string[] = [];
      const log = (l: string) => void lines.push(l);

      // A call paid as the agent pays it, and served once it confirms.
      const before = new RefillHold(() => chainSlot(real), file);
      const first = await sendCallPayment(before, { network, provider: real }, agent.wallet, seller.address, ADA, await chainSlot(real));
      if ("refused" in first || first.status !== "submitted") throw new Error(`expected an answered submit, got ${JSON.stringify(first)}`);
      const served: string[] = [];
      await finishCall(before, first.txHash, { confirm: (h) => waitForTx(real, h, agent.address), serve: async (h) => void served.push(h), log });
      expect(served).toEqual([first.txHash]);
      expect(before.open).toBeUndefined();
      expect(await paidBy(real, seller.address, first.txHash)).toEqual([ADA]);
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
      lossy.submitTx = async (cbor: string) => {
        lostBytes = cbor;
        await send(cbor);
        throw JSON.stringify({ code: "ECONNRESET", message: "socket hang up" });
      };
      const crashed = new RefillHold(() => chainSlot(real), file);
      const lost = await sendCallPayment(crashed, { network, provider: lossy }, agent.wallet, seller.address, ADA, await chainSlot(real));
      if ("refused" in lost || lost.status !== "unknown") throw new Error(`expected an unknown outcome, got ${JSON.stringify(lost)}`);
      // The bytes did reach the node.
      expect(lostBytes).not.toBe("");

      // A fresh agent process: the hold is read back from its file, and its
      // provider counts every submit it is asked for.
      const fresh = new YaciProvider(indexerUrl, adminUrl);
      const dispatched: string[] = [];
      const sendFresh = fresh.submitTx.bind(fresh);
      fresh.submitTx = async (cbor: string) => {
        dispatched.push(cbor);
        return sendFresh(cbor);
      };
      const payments = new RefillHold(() => chainSlot(fresh), file);
      expect(payments.open?.txHash).toBe(lost.txHash);
      const refills = new RefillHold(() => chainSlot(fresh));
      const late: string[] = [];
      const acted: number[] = [];
      let round = 0;
      // Each round as the live agent runs it. Its status and its spend are
      // this test's: a round that reaches them would spend, so none may
      // until the held payment is served.
      const nextRound = () =>
        liveRound(++round, {
          refills: { hold: refills, seen: async () => true },
          payments: { hold: payments, seen: (h) => txLookup(fresh, h) },
          serve: async (h) => void late.push(h),
          waiting: async () => undefined,
          status: async () => ({ budgetLeft: 30n * ADA, float: 10n * ADA, vaultBalance: 100n * ADA, frozen: false }),
          act: async () => void acted.push(round),
          pauseFile: join(tmpdir(), "no-such-pause-file"),
          cosignEvery: 6,
          price: ADA,
          log,
        });
      await poll(
        async () => (await nextRound(), late.length),
        (n) => n > 0,
        120,
        1000,
      );
      const servedAt = round;
      console.log(`lost-answer payment ${lost.txHash}: held ${servedAt - 1} round(s), then served`);
      expect(late).toEqual([lost.txHash]);
      expect(acted).toEqual([]);
      // The rounds after it spend again, and serve nothing a second time.
      await nextRound();
      await nextRound();
      expect(late).toEqual([lost.txHash]);
      expect(acted).toEqual([servedAt + 1, servedAt + 2]);
      expect(payments.open).toBeUndefined();
      expect(existsSync(file)).toBe(false);
      // Nothing was sent again, neither new bytes nor the lost payment's own.
      expect(dispatched).toEqual([]);
      expect(await paidBy(real, seller.address, lost.txHash)).toEqual([ADA]);
      expect(lines).toContain(`payment ${lost.txHash} is on chain`);
    },
    10 * 60_000,
  );
});
