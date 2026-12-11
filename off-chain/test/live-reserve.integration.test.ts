// The live demo agent's float on a Yaci devnet at the lowest balance a paid
// call may leave it (its 4 ADA fee reserve). On preprod the agent kept paying
// while its co-sign requests expired unanswered, until the float could not
// pay a refill's own fee and no refill could be built again (review finding
// cover-expired-refill-fee-reserve). Here a request is queued from that float
// and left to expire; a later round's replacement must still build, wait for
// the owner (8 ADA plus the protocol fee is above the 8 ADA co-sign amount),
// and land once the owner co-signs. Runs only when a devnet is up.

import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import type { NetworkInput } from "@meshsdk/core";
import { YaciProvider } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { AgentClient, cosignAndSubmit, type PendingCosign } from "../src/agent.js";
import { hasBundledBlueprint } from "../src/blueprint.js";
import { ADA as LIVE_ADA, FLOAT_FEE_RESERVE, reserveRefill, roundStep } from "../src/demo/live-round.js";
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

(canRun ? describe : describe.skip)("the live agent's fee reserve on a Yaci devnet", () => {
  it(
    "builds a replacement refill for the owner after a request from a 4 ADA float expires",
    async () => {
      const provider = new YaciProvider(indexerUrl, adminUrl);
      const network: NetworkInput = await devnetNetwork(provider, indexerUrl, adminUrl);
      const input: ChainInput = { provider, network, proposeTtlMs: 20_000, spendTtlMs: 20_000 };

      const protocolKey = await fundedAccount(provider, ["10", "100"]);
      const treasury = await fundedAccount(provider, ["5"]);
      const owner = await fundedAccount(provider, ["10", "500", "100"]);
      const seller = await fundedAccount(provider, ["5"]);
      // One output of exactly the reserve: what the float holds after the
      // cheapest call the round gate lets it pay.
      const agent = await fundedAccount(provider, [String(Number(FLOAT_FEE_RESERVE) / 1e6)]);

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
        { cosignAbove: deployment.cosignAbove, float: floatAtStart, price: LIVE_ADA, budgetLeft: (await client.status()).budgetLeft },
        async (a) => (await client.refillCost(a)).outflow,
      );
      expect(amount).toBe(8n * ADA);
      const quote = await client.refillCost(amount!);
      expect(quote.outflow).toBeGreaterThan(deployment.cosignAbove);
      const replacement = await client.requestRefill(amount!);
      expect(replacement.status).toBe("needs-cosign");
      const pending = queued[1]!;
      expect(pending.amount).toBe((8n * ADA).toString());

      // The owner's co-sign lands it; what the float paid for it is within the reserve.
      const vaultBefore = (await vault.read())!.lovelace;
      await waitForHash(provider, await cosignAndSubmit(owner.wallet, vault, pending));
      const floatAfter = await client.floatBalance();
      const networkFee = floatAtStart + 8n * ADA - floatAfter;
      console.log(`replacement refill: float ${floatAtStart} -> ${floatAfter} lovelace; the float paid ${networkFee} lovelace for it`);
      expect(networkFee).toBeGreaterThan(0n);
      expect(networkFee).toBeLessThan(FLOAT_FEE_RESERVE);
      expect((await vault.read())!.lovelace).toBe(vaultBefore - quote.outflow);
      expect(roundStep({ frozen: false, waiting: false, round: 4, cosignEvery: 6, float: floatAfter, price: LIVE_ADA })).toBe("buy");
    },
    15 * 60_000,
  );
});
