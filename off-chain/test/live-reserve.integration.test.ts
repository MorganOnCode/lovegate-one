// The live demo agent's float on a Yaci devnet at the lowest balance a paid
// call may leave it (its 4 ADA fee reserve). On preprod the agent kept paying
// while its co-sign requests expired unanswered, until the float could not pay
// a refill's own fee and no refill could be built again. Here a request is
// queued from that float and left to expire; a later round's reserve refill
// must still build and land on the agent's key alone (the owner chose that the
// agent refills its low float by itself: the 8 ADA co-sign amount less its
// protocol fee); the next call is then paid through the agent's own payment
// step. A float of 2 ADA cannot build that
// replacement at all. A refill whose submit answer is lost is held, and no
// second refill is sent for it. Runs only when a devnet is up.

import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import { deserializeTx } from "@meshsdk/core-cst";
import { type NetworkInput, YaciProvider } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { AgentClient, cosignAndSubmit, type PendingCosign } from "../src/agent.js";
import { hasBundledBlueprint } from "../src/blueprint.js";
import { chainSlot, refillSeen, sendCallPayment, txLookup } from "../src/demo/live-call.js";
import { absentOrUnknown, ADA as LIVE_ADA, FLOAT_FEE_RESERVE, PAYMENT_FEE_BOUND, RefillHold, reserveRefill, roundStep, type Seen, sendRefill } from "../src/demo/live-round.js";
import { waitForRefill, waitPast } from "../src/node.js";
import {
  ADA_BUDGET,
  type BudgetAsset,
  chainTime,
  type ChainInput,
  feeConfigToData,
  fleetConfigData,
  launchSettingsInstance,
  planVault,
  Vault,
  type VaultContext,
} from "../src/vault.js";
import { devnetNetwork, fundedAccount, poll, submit, waitForHash } from "./devnet.js";

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}
const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();

const ADA = 1_000_000n;
const DAY = 86_400_000;

/** A vault with agent-3's preprod limits and fee config, its agent's float holding one output of `floatAda`. */
async function liveVault(floatAda: string) {
  const provider = new YaciProvider(indexerUrl, adminUrl);
  const network: NetworkInput = await devnetNetwork(provider, indexerUrl, adminUrl);
  const input: ChainInput = { provider, network, proposeTtlMs: 20_000, spendTtlMs: 20_000 };

  const protocolKey = await fundedAccount(provider, ["10", "100"]);
  const treasury = await fundedAccount(provider, ["5"]);
  const owner = await fundedAccount(provider, ["10", "500", "100"]);
  const seller = await fundedAccount(provider, ["5"]);
  const agent = await fundedAccount(provider, [floatAda]);

  // The live deployment's fee config: 1% with a 1 ADA floor.
  const feeLaunch = await launchSettingsInstance({
    ...input,
    wallet: protocolKey.wallet,
    current: feeConfigToData({ treasury: treasury.address, rateBps: 100, floor: ADA, tokenFloors: [] }),
    applyDelay: 5_000,
  });
  await submit(provider, feeLaunch.built);
  const fleetLaunch = await launchSettingsInstance({
    ...input,
    wallet: owner.wallet,
    current: fleetConfigData([agent.keyHash]),
    applyDelay: 0,
  });
  await submit(provider, fleetLaunch.built);
  const ctx: VaultContext = { fleet: fleetLaunch.deployment, protocol: feeLaunch.deployment };

  // agent-3's limits on preprod: 30 ADA a period, co-sign above 8 ADA.
  const deployment = await planVault(
    { ...input, ownerWallet: owner.wallet },
    {
      name: "agent-live",
      agent: agent.keyHash,
      float: agent.address,
      expiresAt: (await chainTime(provider)) + 7 * DAY,
      budget: ADA_BUDGET as BudgetAsset,
      interval: DAY,
      maxSpend: 30n * ADA,
      cosignAbove: 8n * ADA,
      sellers: [seller.address],
      treasury: treasury.address,
      maxTxFee: 3n * ADA,
    },
  );
  const vault = new Vault(input, deployment, ctx);
  await submit(provider, await vault.create(owner.wallet, [{ unit: "lovelace", quantity: (100n * ADA).toString() }]));
  const queued: PendingCosign[] = [];
  const client = new AgentClient(vault, agent.wallet, { onCosign: async (p) => void queued.push(p) });
  return { provider, network, input, ctx, owner, seller, agent, treasury, deployment, vault, queued, client };
}

const lovelaceAt = async (provider: YaciProvider, address: string) =>
  (await provider.fetchAddressUTxOs(address)).flatMap((u) => u.output.amount).filter((a) => a.unit === "lovelace").reduce((s, a) => s + BigInt(a.quantity), 0n);

(canRun ? describe : describe.skip)("the live agent's fee reserve on a Yaci devnet", () => {
  it(
    "refills by itself, under the co-sign amount, after a request from a 4 ADA float expires, then pays a call",
    async () => {
      // One output of exactly the reserve: the least the round gate lets a call leave.
      const { provider, network, owner, seller, agent, treasury, deployment, vault, queued, client } = await liveVault(String(Number(FLOAT_FEE_RESERVE) / 1e6));
      const floatAtStart = await client.floatBalance();
      expect(floatAtStart).toBe(FLOAT_FEE_RESERVE);

      // The scheduled request, left unanswered until it expires.
      const scheduled = await client.requestRefill(deployment.cosignAbove + ADA);
      expect(scheduled.status).toBe("needs-cosign");
      const expired = queued[0]!;
      await poll(() => chainTime(provider), (now) => now > expired.validUntil, 120, 1000);
      await expect(cosignAndSubmit(owner.wallet, vault, expired)).rejects.toThrow(/Refusing to co-sign/);
      expect(await client.floatBalance()).toBe(floatAtStart);

      // The next round, with no request waiting: the float cannot pay a call
      // and keep its reserve, so the agent asks for a refill instead.
      expect(roundStep({ frozen: false, waiting: false, round: 3, cosignEvery: 6, float: floatAtStart, price: LIVE_ADA })).toBe("refill-reserve");
      const amount = await reserveRefill(
        { cosignAbove: deployment.cosignAbove, price: LIVE_ADA, budgetLeft: (await client.status()).budgetLeft },
        async (a) => (await client.refillCost(a)).outflow,
      );
      if (amount === null) throw new Error("no reserve refill fits a fresh period's budget");
      expect(amount).toBeGreaterThanOrEqual(LIVE_ADA + PAYMENT_FEE_BOUND + FLOAT_FEE_RESERVE);
      const vaultBefore = (await vault.read())!.lovelace;
      const treasuryBefore = await lovelaceAt(provider, treasury.address);
      const replacement = await client.requestRefill(amount);
      if (replacement.status !== "submitted") throw new Error(`expected the agent to send it alone, got ${replacement.status}`);
      expect(queued).toHaveLength(1);

      // It lands with no owner signature. What left the vault, the payout to
      // the float plus the protocol fee the treasury received, is exactly the
      // 8 ADA co-sign amount, read from the ledger rather than the quote.
      await waitForHash(provider, replacement.txHash);
      const treasuryCredit = (await lovelaceAt(provider, treasury.address)) - treasuryBefore;
      expect(treasuryCredit).toBeGreaterThan(0n);
      expect(amount + treasuryCredit).toBe(8n * ADA);
      expect(vaultBefore - (await vault.read())!.lovelace).toBe(8n * ADA);
      const floatAfter = await client.floatBalance();
      const networkFee = BigInt((await provider.fetchTxInfo(replacement.txHash)).fees);
      expect(floatAfter).toBe(floatAtStart + amount - networkFee);
      console.log(`replacement refill: float ${floatAtStart} -> ${floatAfter} lovelace; the float paid ${networkFee} lovelace for it`);
      expect(networkFee).toBeGreaterThan(0n);
      expect(networkFee).toBeLessThan(FLOAT_FEE_RESERVE);
      expect(roundStep({ frozen: false, waiting: false, round: 4, cosignEvery: 6, float: floatAfter, price: LIVE_ADA })).toBe("buy");

      // The next call, through the live agent's own payment step: built from
      // one read of the float, signed by the agent's wallet once the reserve
      // holds, and sent through the payment hold, which holds it from the
      // moment its bytes leave until its own lookup finds it.
      const sellerBefore = await lovelaceAt(provider, seller.address);
      const payments = new RefillHold(() => chainSlot(provider));
      const call = await sendCallPayment(payments, { network, provider }, agent.wallet, seller.address, LIVE_ADA, await chainSlot(provider));
      if ("refused" in call) throw new Error(`the call was refused at ${call.refused.held} lovelace`);
      if (call.status !== "submitted") throw new Error(`expected an answered submit, got ${JSON.stringify(call)}`);
      expect(payments.open?.txHash).toBe(call.txHash);
      await waitForHash(provider, call.txHash);
      await poll(
        () => payments.check((h) => txLookup(provider, h)),
        (r) => r.state === "landed",
        120,
      );
      expect(payments.open).toBeUndefined();
      const floatAfterCall = await client.floatBalance();
      console.log(`call: float ${floatAfter} -> ${floatAfterCall} lovelace, fee ${call.fee}`);
      expect(await lovelaceAt(provider, seller.address)).toBe(sellerBefore + LIVE_ADA);
      expect(floatAfterCall).toBe(floatAfter - LIVE_ADA - call.fee);
      expect(floatAfterCall).toBeGreaterThanOrEqual(FLOAT_FEE_RESERVE);
    },
    15 * 60_000,
  );

  it(
    "cannot build that replacement from a 2 ADA float",
    async () => {
      // Under the reserve, no request was ever queued: the replacement itself is what fails.
      const { client, deployment, queued } = await liveVault("2");
      expect(await client.floatBalance()).toBe(2n * ADA);
      const amount = await reserveRefill(
        { cosignAbove: deployment.cosignAbove, price: LIVE_ADA, budgetLeft: (await client.status()).budgetLeft },
        async (a) => (await client.refillCost(a)).outflow,
      );
      if (amount === null) throw new Error("no reserve refill fits a fresh period's budget");
      await expect(client.requestRefill(amount)).rejects.toThrow(/lovelace are missing/);
      expect(queued).toEqual([]);
    },
    15 * 60_000,
  );
  // A refill built right after a payment, from the same
  // long-lived agent wallet, as the live agent's reserve branch builds it
  // (sendRefill through the refill hold's watched provider), must not spend
  // the float output that payment already spent.
  it(
    "builds and lands a refill from the float right after a payment from it, with the same wallet",
    async () => {
      const { provider, network, input, ctx, seller, agent, deployment, vault } = await liveVault("12");
      const payments = new RefillHold(() => chainSlot(provider));
      const refills = new RefillHold(() => chainSlot(provider));
      refills.shareWith(payments);
      const sellerBefore = await lovelaceAt(provider, seller.address);
      const call = await sendCallPayment(payments, { network, provider }, agent.wallet, seller.address, LIVE_ADA, await chainSlot(provider));
      if ("refused" in call || call.status !== "submitted") throw new Error(`expected an answered submit, got ${JSON.stringify(call)}`);
      // Confirmed where the next build reads, as the live agent confirms a payment.
      await waitPast(provider, call.txHash, [agent.address]);
      expect((await payments.check((h) => txLookup(provider, h))).state).toBe("landed");
      expect(await lovelaceAt(provider, seller.address)).toBe(sellerBefore + LIVE_ADA);

      const client = new AgentClient(new Vault({ ...input, provider: refills.watch(provider) }, deployment, ctx), agent.wallet);
      const vaultBefore = (await vault.read())!.lovelace;
      const quote = await client.refillCost(5n * ADA);
      const lines: string[] = [];
      await sendRefill(refills, client, 5n * ADA, { what: "a refill of 5.00 ADA", why: "the float is near its fee reserve", wait: (h) => waitForRefill(provider, h, vault), log: (l) => lines.push(l) });
      console.log(lines.join("\n"));
      const landed = lines.find((l) => /^refill [0-9a-f]{64} landed: /.test(l));
      expect(landed).toBeDefined();
      expect(refills.open).toBeUndefined();
      expect((await vault.read())!.lovelace).toBe(vaultBefore - quote.outflow);
      expect((await provider.fetchAddressUTxOs(agent.address)).some((u) => u.input.txHash === landed!.slice(7, 71))).toBe(true);
    },
    15 * 60_000,
  );

  it(
    "holds a refill whose submit answer is lost and sends no second one",
    async () => {
      // The node takes
      // the refill, then the connection drops before the answer arrives.
      const { provider, input, ctx, agent, deployment, vault } = await liveVault("10");
      let submits = 0;
      let sentBytes = "";
      const lossy = new Proxy(provider, {
        get(target, prop) {
          if (prop === "submitTx") {
            return async (tx: string) => {
              submits++;
              sentBytes = tx;
              await target.submitTx(tx);
              throw JSON.stringify({ code: "ECONNRESET", message: "socket hang up" });
            };
          }
          const v = Reflect.get(target, prop, target);
          return typeof v === "function" ? v.bind(target) : v;
        },
      });
      // The live agent's wiring: its vault submits through the hold's watched provider.
      const hold = new RefillHold(() => chainSlot(provider));
      const watched = new AgentClient(new Vault({ ...input, provider: hold.watch(lossy) }, deployment, ctx), agent.wallet);
      const vaultBefore = (await vault.read())!.lovelace;
      const quote = await watched.refillCost(5n * ADA);
      // Each round as the live agent runs it: behind the hold's gate, a refill.
      const round = (seen: (h: string) => Promise<Seen>) => hold.gate(seen, () => hold.send(() => watched.requestRefill(5n * ADA)));

      // Round 1: the refill goes out and its answer is lost.
      const first = await round((h) => refillSeen(provider, h, vault));
      if (first.state !== "spent" || first.value.status !== "unknown") throw new Error(`expected an unknown outcome, got ${JSON.stringify(first)}`);
      const sent = first.value as { status: "unknown"; txHash: string };
      expect(hold.open?.txHash).toBe(sent.txHash);
      // Held until the validity end signed into the bytes that were sent,
      // read here with Mesh's own decoder.
      expect(hold.open!.until).toBe(Number(deserializeTx(sentBytes).body().ttl()));
      // Round 2: the lookup cannot be read, which proves nothing; the gate
      // keeps the would-be refill from being built or sent.
      const unreadable = async () => absentOrUnknown(JSON.stringify({ code: "ECONNRESET", message: "socket hang up" }));
      expect(await round(unreadable)).toEqual({ state: "pending", txHash: sent.txHash });
      expect(submits).toBe(1);
      // Later rounds see it land where the next spend reads, and release it.
      await poll(
        () => hold.check((h) => refillSeen(provider, h, vault)),
        (r) => r.state === "landed",
        120,
      );
      expect(submits).toBe(1);
      expect(hold.open).toBeUndefined();
      expect((await vault.read())!.lovelace).toBe(vaultBefore - quote.outflow);
      expect((await provider.fetchAddressUTxOs(agent.address)).some((u) => u.input.txHash === sent.txHash)).toBe(true);
      // A transaction the chain has never seen answers the provider's 404: absent, not unknown.
      expect(await refillSeen(provider, "00".repeat(32), vault)).toBe(false);
    },
    15 * 60_000,
  );
});
