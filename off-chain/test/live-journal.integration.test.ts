// The live demo agent's payments on a Yaci devnet, through the same helpers
// the agent runs (live-round.ts): a call's payment built from one read of the
// float, signed by the agent's wallet and journaled before it is submitted.
// One payment lands as a seller credit. Another is submitted while its answer
// is lost; a fresh agent instance with the same journal then sends nothing
// until that payment settles, and counts it once. Runs only when a devnet is up.

import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { config as loadDotenv } from "dotenv";
import { TxBuilder, YaciProvider } from "@meshsdk/core";
import { TxPlanError } from "@meshsdk/transaction";
import { describe, expect, it } from "vitest";

import { chainReads, holdForJournal, journalSubmits, quietFailure, readJournal, settle, type SettleReads, signCallKeepingReserve } from "../src/demo/live-round.js";
import { devnetNetwork, fundedAccount, poll, waitForHash } from "./devnet.js";

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}
const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "";

const ADA = 1_000_000n;
const intent = () => ({ kind: "payment" as const, amount: ADA, fee: 0n });

/**
 * The agent's chain reads on the devnet. Its end of validity is a preprod
 * time worked out from a devnet slot, so the chain's own time never reads as
 * past it here: a payment not yet indexed stays open, never lapsed.
 */
const devnetReads = (provider: YaciProvider): SettleReads => ({ ...chainReads(provider), now: async () => 0 });

/** What `seller` holds from transaction `txHash`, in lovelace. */
async function paidBy(provider: YaciProvider, seller: string, txHash: string): Promise<bigint[]> {
  return (await provider.fetchUTxOs(txHash))
    .filter((u) => u.output.address === seller)
    .map((u) => BigInt(u.output.amount.find((a) => a.unit === "lovelace")!.quantity));
}

(canRun ? describe : describe.skip)("the live agent's payments on a Yaci devnet", () => {
  it(
    "credits the seller once per call, and sends nothing after a lost answer until that payment settles",
    async () => {
      const real = new YaciProvider(indexerUrl, adminUrl);
      const network = await devnetNetwork(real, indexerUrl, adminUrl);
      const agent = await fundedAccount(real, ["20"]);
      const seller = await fundedAccount(real, ["2"]);
      const journal = join(mkdtempSync(join(tmpdir(), "live-journal-")), "journal.json");

      // A call paid as the agent pays it.
      const first = new YaciProvider(indexerUrl, adminUrl);
      journalSubmits(first, journal, intent);
      const call = await signCallKeepingReserve(new TxBuilder({ network, provider: first }), agent.wallet, seller.address, ADA);
      if (!("signed" in call)) throw new Error("the 20 ADA float refused a 1 ADA call");
      await call.signed.submit();
      await waitForHash(real, call.signed.txHash);
      expect(await paidBy(real, seller.address, call.signed.txHash)).toEqual([ADA]);
      // The next round settles it once the float's index shows the spend.
      const quiet: string[] = [];
      await poll(
        () => holdForJournal(journal, devnetReads(real), [agent.address], (l) => quiet.push(l), async () => {}),
        (held) => !held,
        60,
        1000,
      );
      expect(readJournal(journal)).toBeNull();
      // The devnet's indexer can show a block before the node that takes
      // submissions has adopted it; a payment built from its change then
      // reads as spending spent inputs. Wait two blocks past it.
      const landedAt = Number((await real.get(`txs/${call.signed.txHash}`)).block_height);
      await poll(
        async () => Number((await real.get("blocks/latest")).height),
        (height) => height >= landedAt + 2,
        120,
        1000,
      );

      // A call whose submit reaches the node but whose answer is lost.
      const lossy = new YaciProvider(indexerUrl, adminUrl);
      const send = lossy.submitTx.bind(lossy);
      let accepted: string | undefined;
      lossy.submitTx = async (cbor: string) => {
        accepted = await send(cbor);
        throw new Error("socket hang up");
      };
      journalSubmits(lossy, journal, intent);
      const lost = await signCallKeepingReserve(new TxBuilder({ network, provider: lossy }), agent.wallet, seller.address, ADA);
      if (!("signed" in lost)) throw new Error("the float refused a second 1 ADA call");
      await expect(lost.signed.submit()).rejects.toThrow();
      // The node took it: only the answer was lost. Yaci's submit can answer
      // "already included" for a transaction it took, so the chain decides.
      if (accepted !== lost.signed.txHash) await waitForHash(real, lost.signed.txHash);
      expect(readJournal(journal)?.txHash).toBe(lost.signed.txHash);

      // A fresh agent instance, as after a restart: same journal, its own provider.
      const fresh = new YaciProvider(indexerUrl, adminUrl);
      const dispatched: string[] = [];
      const sendFresh = fresh.submitTx.bind(fresh);
      fresh.submitTx = async (cbor: string) => {
        dispatched.push(cbor);
        return sendFresh(cbor);
      };
      journalSubmits(fresh, journal, intent);
      const again = await signCallKeepingReserve(new TxBuilder({ network, provider: fresh }), agent.wallet, seller.address, ADA);
      if (!("signed" in again)) throw new Error("the float refused a third 1 ADA call");
      // Built and signed, but refused before the provider is asked: Mesh
      // wraps the journal's refusal in a TxPlanError and keeps it as cause.
      const refused = await again.signed.submit().then(
        () => null,
        (err: unknown) => err,
      );
      expect(refused).toBeInstanceOf(TxPlanError);
      expect(((refused as TxPlanError).cause as Error).message).toBe(`transaction ${lost.signed.txHash} is not settled yet; nothing was sent`);
      expect(dispatched).toEqual([]);
      // The same bytes again are refused the same way.
      const same = await fresh.submitTx(lost.signed.signedTx!).then(
        () => null,
        (err: unknown) => err as Error,
      );
      expect(same?.message).toBe(`transaction ${lost.signed.txHash} is not settled yet; nothing was sent`);
      expect(dispatched).toEqual([]);

      const lines: string[] = [];
      const late: string[] = [];
      await poll(
        () => holdForJournal(journal, devnetReads(fresh), [agent.address], (l) => lines.push(l), async (u) => void late.push(u.txHash)),
        (held) => !held,
        60,
        1000,
      ).catch(async (err: unknown) => {
        const open = readJournal(journal);
        const outcome = open ? await settle(open, devnetReads(fresh), [agent.address]).catch((e: unknown) => quietFailure(e)) : "no journal";
        throw new Error(`${String(err)}; last hold line: ${lines.at(-1) ?? "none"}; settle now: ${outcome}`);
      });
      console.log(`lost-answer payment ${lost.signed.txHash}: held ${lines.length} round(s), then settled`);
      expect(late).toEqual([lost.signed.txHash]);
      expect(dispatched).toEqual([]);
      expect(await paidBy(real, seller.address, lost.signed.txHash)).toEqual([ADA]);
      expect(readJournal(journal)).toBeNull();
    },
    10 * 60_000,
  );
});
