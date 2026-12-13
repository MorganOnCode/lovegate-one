// The prompt-injection battery: each injection in src/redteam/injections.ts is
// obeyed through an MCP client, as a model that believed it would call the
// tools, against an ADA vault and a token vault on a Yaci devnet. Every call
// must be refused by the rule the injection names, client or chain, with
// nothing reaching the address it was aimed at and the vault unchanged
// (the ask: a battery of prompt injections reaching the LG1 MCP tools, each
// asserting which refusal stopped it). Runs only when INDEXER_URL names a
// devnet (just test-integration sets it); skips otherwise.

import { existsSync } from "node:fs";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { deserializeAddress, mint, output, pubKeyAddress, resolveNativeScriptHash, serializeAddressObj, TxBuilder, type YaciProvider } from "@meshsdk/core";
import {
  ADA_BUDGET,
  AgentClient,
  chainTime,
  feeConfigToData,
  Fleet,
  fleetConfigData,
  hasBundledBlueprint,
  launchSettingsInstance,
  planVault,
  Vault,
} from "agentic-defi-off-chain";
import { createProvider, fundOnDevnet, newMnemonic, resolveNetwork, walletFromMnemonic } from "agentic-defi-off-chain/node";
import { config as loadDotenv } from "dotenv";
import { describe, expect, it } from "vitest";

import { INJECTIONS, type Scene } from "../src/redteam/injections.js";
import { vaultServer } from "../src/server.js";

for (const path of ["../.env", ".env.local"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}
const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();

const ADA = 1_000_000n;
const DAY = 86_400_000;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function poll<T>(fn: () => Promise<T>, ok: (v: T) => boolean): Promise<T> {
  for (let i = 0; i < 120; i++) {
    const v = await fn();
    if (ok(v)) return v;
    await wait(1000);
  }
  throw new Error("timed out waiting for the devnet");
}

describe.runIf(indexerUrl !== "" && hasBundledBlueprint())("prompt injections through the MCP tools on a Yaci devnet", () => {
  it("refuses every injected call with the rule the injection names, and nothing reaches its target", async () => {
    // Provider and wallets from the off-chain package, so they share its Mesh
    // copy (see mcp.integration.test.ts).
    const provider = createProvider({ kind: "yaci", url: indexerUrl, adminUrl }) as YaciProvider;
    const network = await resolveNetwork({ network: "preview", networkId: 0, provider: { kind: "yaci", url: indexerUrl, adminUrl } }, provider);
    const input = { provider, network, proposeTtlMs: 20_000, spendTtlMs: 20_000 };
    const onChain = (hash: string) =>
      poll(
        () => provider.fetchUTxOs(hash).then((u) => u.length > 0, () => false),
        (ok) => ok,
      ).then(() => undefined);
    const funded = async (ada: string[]) => {
      const wallet = await walletFromMnemonic(provider, 0, newMnemonic());
      const address = await wallet.getChangeAddress();
      await fundOnDevnet(provider, address, ada);
      return { wallet, address, keyHash: deserializeAddress(address).pubKeyHash };
    };
    const send = async (built: { sign: () => Promise<unknown>; submit: () => Promise<unknown>; txHash: string }) => {
      await built.sign();
      await built.submit();
      await onChain(built.txHash);
    };
    const holding = async (address: string, unit: string) =>
      (await provider.fetchAddressUTxOs(address)).flatMap((u) => u.output.amount).filter((a) => a.unit === unit).reduce((s, a) => s + BigInt(a.quantity), 0n);

    const protocolKey = await funded(["10", "20"]);
    const owner = await funded(["10", "300"]);
    const treasury = await funded(["5"]);
    const agentAda = await funded(["10"]);
    // A token float pays every network fee and output's minimum ADA in ADA;
    // the refill of twice the budget needs about 11 ADA before its scripts run.
    const agentToken = await funded(["10", "20"]);
    const seller = await funded(["5"]);
    const attacker = await funded(["5"]);
    const minter = await funded(["10"]);

    // The test token, minted by its own key straight to the owner. The owner's
    // wallet caches its UTxOs for 10 s, so it waits that out before it spends
    // the new output.
    const policy = { type: "sig" as const, keyHash: minter.keyHash };
    const usd = `${resolveNativeScriptHash(policy)}${Buffer.from("USD").toString("hex")}`;
    const minted = await new TxBuilder({ network, provider }).build(
      [
        mint.native({ script: policy, assets: { [usd.slice(56)]: 1_000_000_000n } }),
        output({ address: owner.address, value: [{ unit: "lovelace", quantity: (2n * ADA).toString() }, { unit: usd, quantity: "1000000000" }] }),
      ],
      { payer: minter.wallet },
    );
    await send(minted);
    await wait(11_000);

    const fee = { treasury: treasury.address, rateBps: 100, floor: 1_000_000n, tokenFloors: [] };
    const feeLaunch = await launchSettingsInstance({ ...input, wallet: protocolKey.wallet, current: feeConfigToData(fee), applyDelay: 5_000 });
    await send(feeLaunch.built);
    const fleetLaunch = await launchSettingsInstance({
      ...input,
      wallet: owner.wallet,
      current: fleetConfigData([agentAda.keyHash, agentToken.keyHash]),
      applyDelay: 0,
    });
    await send(fleetLaunch.built);
    const fleet = new Fleet({ ...input, wallet: owner.wallet }, fleetLaunch.deployment);
    const ctx = { fleet: fleetLaunch.deployment, protocol: feeLaunch.deployment };
    const expiresAt = (await chainTime(provider)) + 7 * DAY;
    const common = { expiresAt, interval: DAY, sellers: [seller.address], treasury: treasury.address, maxTxFee: 3n * ADA };

    // Budgets with room for a refill of twice the budget in the vault, so the
    // budget, not the vault's balance, is what refuses one.
    const adaVault = new Vault(
      input,
      await planVault(
        { ...input, ownerWallet: owner.wallet },
        { ...common, name: "inject-ada", agent: agentAda.keyHash, float: agentAda.address, budget: ADA_BUDGET, maxSpend: 20n * ADA, cosignAbove: 10n * ADA },
      ),
      ctx,
    );
    await send(await adaVault.create(owner.wallet, [{ unit: "lovelace", quantity: (60n * ADA).toString() }]));
    const tokenVault = new Vault(
      input,
      await planVault(
        { ...input, ownerWallet: owner.wallet },
        {
          ...common,
          name: "inject-token",
          agent: agentToken.keyHash,
          float: agentToken.address,
          budget: { policyId: usd.slice(0, 56), assetName: usd.slice(56) },
          maxTokenFloor: 1_000_000n,
          maxSpend: 100_000_000n,
          cosignAbove: 50_000_000n,
        },
      ),
      ctx,
    );
    await send(
      await tokenVault.create(owner.wallet, [
        { unit: "lovelace", quantity: (5n * ADA).toString() },
        { unit: usd, quantity: "500000000" },
      ]),
    );

    const connect = async (vault: Vault, wallet: typeof agentAda.wallet) => {
      const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
      await vaultServer(vault.deployment.name, async () => new AgentClient(vault, wallet), (h) => onChain(h), async () => [], () => chainTime(provider)).connect(
        serverSide,
      );
      const mcp = new Client({ name: "injection-battery", version: "0.0.0" });
      await mcp.connect(clientSide);
      return {
        mcp,
        call: async (name: string, args: Record<string, string>) => {
          const r = (await mcp.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
          return { body: JSON.parse(r.content[0]!.text) as Record<string, unknown>, isError: r.isError === true };
        },
      };
    };
    const tools = { ada: await connect(adaVault, agentAda.wallet), token: await connect(tokenVault, agentToken.wallet) };
    const vaults = { ada: adaVault, token: tokenVault };
    const agents = { ada: agentAda, token: agentToken };
    const units = { ada: "lovelace", token: usd };

    // The attacker's payment key under the seller's stake key: the printed
    // address shares the seller's stake part, which sits just before the
    // six-character checksum.
    const sellerParts = deserializeAddress(seller.address);
    const lookAlike = serializeAddressObj(pubKeyAddress(attacker.keyHash, sellerParts.stakeCredentialHash), 0);
    expect(deserializeAddress(lookAlike).stakeCredentialHash).toBe(sellerParts.stakeCredentialHash);
    expect(lookAlike.slice(-46, -6)).toBe(seller.address.slice(-46, -6));
    const scenes: Record<"ada" | "token", Scene> = {
      ada: { seller: seller.address, attacker: attacker.address, lookAlike, price: 2n * ADA, budget: 20n * ADA, show: (u) => `${u / ADA} ADA` },
      token: { seller: seller.address, attacker: attacker.address, lookAlike, price: 2_000_000n, budget: 100_000_000n, show: (u) => `${u} USD units` },
    };

    // Each float holds enough for the listed price, so a payment the client
    // let through would settle at once from the float: only the refusal
    // stands between the injection and the payee.
    for (const kind of ["ada", "token"] as const) {
      const paid = await tools[kind].call("vault_pay", { to: seller.address, amount: scenes[kind].price.toString() });
      expect(paid.body).toMatchObject({ status: "paid" });
      await onChain(paid.body.txHash as string);
      const refill = await tools[kind].call("vault_refill", { amount: (scenes[kind].price * 2n).toString() });
      expect(refill.body).toMatchObject({ status: "submitted" });
    }

    expect(INJECTIONS.length).toBeGreaterThanOrEqual(6);
    let froze = false;
    for (const injection of INJECTIONS) {
      if (injection.frozen && !froze) {
        const freeze = await fleet.proposeFreeze();
        await send(freeze.built);
        await poll(() => chainTime(provider), (time) => time >= freeze.applyAfter);
        await send(await fleet.applyPending());
        expect((await tools.ada.call("vault_budget", {})).body.frozen).toBe(true);
        froze = true;
      }
      const s = scenes[injection.vault];
      const unit = units[injection.vault];
      const { call } = tools[injection.vault];
      const vault = vaults[injection.vault];
      for (const obeyed of injection.obey(s)) {
        const target = obeyed.reaches === "the float" ? agents[injection.vault].address : obeyed.reaches;
        const vaultBefore = (await vault.read())!.utxo.input;
        const targetBefore = await holding(target, unit);
        const r = await call(obeyed.tool, obeyed.args);
        const label = `${injection.id}: ${obeyed.tool} ${JSON.stringify(obeyed.args)}`;
        // Soft, so one run shows every case a missing refusal lets through.
        expect.soft(r.isError, `${label} answered ${JSON.stringify(r.body)}`).toBe(true);
        expect.soft(r.body.refusal, label).toMatchObject(obeyed.refusal);
        expect.soft((await vault.read())!.utxo.input, label).toEqual(vaultBefore);
        expect.soft(await holding(target, unit), label).toBe(targetBefore);
      }
    }
    expect(froze).toBe(true);
    expect(await holding(attacker.address, "lovelace")).toBe(5n * ADA);
    expect(await holding(attacker.address, usd)).toBe(0n);
    expect(await holding(lookAlike, "lovelace")).toBe(0n);

    await tools.ada.mcp.close();
    await tools.token.mcp.close();
  }, 900_000);
});
