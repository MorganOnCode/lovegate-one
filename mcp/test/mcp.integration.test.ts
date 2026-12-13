// The MCP server's four tools, through which an agent checks its budget,
// requests a refill, pays and sees its refills waiting for the owner, and
// keeps refilling after the owner changes the vault's limits, driven by an
// MCP client against a vault on a Yaci devnet. Runs only when INDEXER_URL
// names a devnet (just test-integration sets it); skips otherwise.

import { existsSync } from "node:fs";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { deserializeAddress, type YaciProvider } from "@meshsdk/core";
import {
  ADA_BUDGET,
  AgentClient,
  type DeploymentRecord,
  queueRow,
  chainTime,
  feeConfigToData,
  fleetConfigData,
  hasBundledBlueprint,
  launchSettingsInstance,
  type PendingCosign,
  planVault,
  Vault,
} from "agentic-defi-off-chain";
import { createProvider, fundOnDevnet, newMnemonic, resolveNetwork, walletFromMnemonic } from "agentic-defi-off-chain/node";
import { config as loadDotenv } from "dotenv";
import { describe, expect, it } from "vitest";

import { latestClient, latestVault } from "../src/latest.js";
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

describe.runIf(indexerUrl !== "" && hasBundledBlueprint())("agent vault MCP server on a Yaci devnet", () => {
  it("checks the budget, refills, pays, waits for a co-sign, refuses past the budget naming the rule, and refills after a limit change", async () => {
    // Provider and wallets from the off-chain package, so they share its Mesh
    // copy: a wallet's UTxO cache is cleared on a submit only through the
    // provider object of the same copy, and a stale cache spends spent inputs.
    const provider = createProvider({ kind: "yaci", url: indexerUrl, adminUrl }) as YaciProvider;
    const network = await resolveNetwork({ network: "preview", networkId: 0, provider: { kind: "yaci", url: indexerUrl, adminUrl } }, provider);
    const input = { provider, network, proposeTtlMs: 20_000, spendTtlMs: 20_000 };
    const lovelaceAt = async (address: string) =>
      (await provider.fetchAddressUTxOs(address)).flatMap((u) => u.output.amount).filter((a) => a.unit === "lovelace").reduce((s, a) => s + BigInt(a.quantity), 0n);
    const onChain = (hash: string) =>
      poll(
        () => provider.fetchUTxOs(hash).then((u) => u.length > 0, () => false),
        (ok) => ok,
      ).then(() => undefined);
    // One at a time: see fundOnDevnet.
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

    const protocolKey = await funded(["10", "20"]);
    const owner = await funded(["10", "200"]);
    const treasury = await funded(["5"]);
    const agent = await funded(["10"]);
    const seller = await funded(["5"]);

    const fee = { treasury: treasury.address, rateBps: 100, floor: 1_000_000n, tokenFloors: [] };
    const feeLaunch = await launchSettingsInstance({ ...input, wallet: protocolKey.wallet, current: feeConfigToData(fee), applyDelay: 5_000 });
    await send(feeLaunch.built);
    const fleetLaunch = await launchSettingsInstance({ ...input, wallet: owner.wallet, current: fleetConfigData([agent.keyHash]), applyDelay: 0 });
    await send(fleetLaunch.built);
    const ctx = { fleet: fleetLaunch.deployment, protocol: feeLaunch.deployment };
    const terms = {
      name: "agent-mcp",
      agent: agent.keyHash,
      float: agent.address,
      expiresAt: (await chainTime(provider)) + 7 * DAY,
      budget: ADA_BUDGET,
      interval: DAY,
      maxSpend: 50n * ADA,
      cosignAbove: 20n * ADA,
      sellers: [seller.address],
      treasury: treasury.address,
      maxTxFee: 3n * ADA,
    };
    const deployment = await planVault({ ...input, ownerWallet: owner.wallet }, terms);
    const vault = new Vault(input, deployment, ctx);
    await send(await vault.create(owner.wallet, [{ unit: "lovelace", quantity: (100n * ADA).toString() }]));
    // A limit change needs the wallet script by reference, as vault-create
    // and the app leave it.
    const refs = await vault.publishReferenceScripts(owner.wallet);
    await send(refs.built);

    // The record the server reads on each budget, refill and pay call, as the
    // app or the CLI stores it.
    let record: DeploymentRecord = {
      network: "devnet",
      protocol: { ...feeLaunch.deployment, treasury: treasury.address },
      fleet: fleetLaunch.deployment,
      vaults: [{ ...deployment, refs: refs.refs }],
      txs: [],
    };
    const warnings: string[] = [];
    const current = latestVault(async () => record, "agent-mcp", { record, vault: record.vaults[0]! }, (m) => warnings.push(m));
    const queued: PendingCosign[] = [];
    const server = vaultServer(
      "agent-mcp",
      latestClient(current, input, agent.wallet, { onCosign: async (p) => void queued.push(p) }),
      onChain,
      async () => [
        ...queued.map((p) => queueRow(p.id, JSON.stringify(p))),
        // Beside this vault's own requests: another vault's valid request, a
        // file of this vault's that names another transaction, and one that
        // does not parse. Only the first kind of this vault's is listed.
        ...queued.map((p) => queueRow("cd".repeat(32), JSON.stringify({ ...p, vault: "another-vault", id: "cd".repeat(32), txHash: "cd".repeat(32) }))),
        ...queued.map((p) => queueRow("ee".repeat(32), JSON.stringify(p))),
        queueRow("ff".repeat(32), "{ not json"),
      ],
      () => chainTime(provider),
    );
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const mcp = new Client({ name: "devnet-test", version: "0.0.0" });
    await mcp.connect(clientSide);
    const call = async (name: string, args: Record<string, string> = {}) => {
      const r = (await mcp.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
      return { body: JSON.parse(r.content[0]!.text) as Record<string, unknown>, isError: r.isError === true };
    };

    expect((await mcp.listTools()).tools.map((t) => t.name).sort()).toEqual(["vault_budget", "vault_pay", "vault_pending", "vault_refill"]);

    const start = await call("vault_budget");
    expect(start.isError).toBe(false);
    expect(start.body).toMatchObject({ vault: "agent-mcp", unit: "lovelace", budgetLeft: "50000000", cosignAbove: "20000000", frozen: false });

    // A 5 ADA refill pays the 1 ADA fee floor and lands in the float. The
    // agent reads and pays right after it with no wait of its own: on preprod
    // a payment sent before the refill was in a block spent the same float
    // input and the ledger refused it.
    const floatBefore = await lovelaceAt(agent.address);
    const refill = await call("vault_refill", { amount: (5n * ADA).toString() });
    expect(refill.body).toMatchObject({ status: "submitted", amount: "5000000" });
    const afterRefill = await call("vault_budget");
    const networkFee = BigInt(refill.body.networkFee as string);
    expect(await lovelaceAt(agent.address)).toBe(floatBefore + 5n * ADA - networkFee);
    const protocolFee = BigInt(refill.body.protocolFee as string);
    expect(protocolFee).toBeGreaterThanOrEqual(1_000_000n);
    expect(afterRefill.body.budgetLeft).toBe((50n * ADA - 5n * ADA - protocolFee).toString());

    // The agent pays the seller 3 ADA from its float.
    const sellerBefore = await lovelaceAt(seller.address);
    const paid = await call("vault_pay", { to: seller.address, amount: (3n * ADA).toString() });
    expect(paid.body).toMatchObject({ status: "paid" });
    await onChain(paid.body.txHash as string);
    expect(await lovelaceAt(seller.address)).toBe(sellerBefore + 3n * ADA);

    // Above the 20 ADA co-sign amount the refill waits for the owner.
    const vaultBefore = (await vault.read())!.utxo.input;
    const big = await call("vault_refill", { amount: (25n * ADA).toString() });
    expect(big.body).toMatchObject({ status: "needs-cosign" });
    expect(queued.map((p) => p.id)).toEqual([big.body.pendingId]);
    expect((await vault.read())!.utxo.input).toEqual(vaultBefore);

    // The agent sees its own refill waiting for the owner, under its file's
    // id; files it cannot trust are listed apart, another vault's not at all.
    const waiting = await call("vault_pending");
    expect(waiting.isError).toBe(false);
    expect(waiting.body).toEqual({
      pending: [
        expect.objectContaining({ pendingId: big.body.pendingId, amount: "25000000", unit: "lovelace", to: agent.address, expired: false }),
      ],
      unusable: [
        { file: "ee".repeat(32), problem: "names another transaction inside" },
        { file: "ff".repeat(32), problem: expect.stringMatching(/^unreadable/) },
      ],
    });

    // A purchase whose refill passes the budget left is refused by the
    // client before any refill is built or sent, and nothing moves. The
    // refusal names the rule beside the error text.
    const over = await call("vault_pay", { to: seller.address, amount: (60n * ADA).toString() });
    expect(over.isError).toBe(true);
    expect(over.body.error).toMatch(/exceeds the budget left this period/);
    expect(over.body.refusal).toEqual({ rule: "budget-per-period", by: "client", why: over.body.error, tryInstead: expect.any(String) });
    expect((await vault.read())!.utxo.input).toEqual(vaultBefore);

    // A refill past the budget left is refused by the agent rule when the
    // transaction is evaluated, and nothing moves or is queued for the owner.
    const overRefill = await call("vault_refill", { amount: (45n * ADA).toString() });
    expect(overRefill.isError).toBe(true);
    // The builder's own words, after the failing part's kind: the evaluator
    // ran the scripts and one failed.
    expect(overRefill.body.error).toMatch(/^withdrawal: script evaluation failed: /);
    expect(overRefill.body.refusal).toMatchObject({ rule: "budget-per-period", by: "chain", tryInstead: expect.any(String) });
    expect(overRefill.body.refusal).toHaveProperty("why", expect.stringContaining((50n * ADA - 5n * ADA - protocolFee).toString()));
    expect(queued).toHaveLength(1);
    expect((await vault.read())!.utxo.input).toEqual(vaultBefore);

    // Task goal: a script address is refused before anything moves, because a
    // float payment carries no datum and could be locked there for good. The
    // vault's own smart-wallet address is a script that needs a datum; 20 ADA
    // is more than the float holds, so a missed refusal would also refill.
    const payTool = (await mcp.listTools()).tools.find((t) => t.name === "vault_pay")!;
    expect(payTool.description).toMatch(/script address.*locked for good/);
    const floatBeforeScript = await lovelaceAt(agent.address);
    const toScript = await call("vault_pay", { to: vault.address, amount: (20n * ADA).toString() });
    expect(toScript.isError).toBe(true);
    expect(toScript.body.error).toMatch(/is a script address.*carries no datum.*locked for good/);
    expect((await vault.read())!.utxo.input).toEqual(vaultBefore);
    expect(await lovelaceAt(agent.address)).toBe(floatBeforeScript);

    const end = await call("vault_budget");
    expect(end.body.budgetLeft).toBe((50n * ADA - 5n * ADA - protocolFee).toString());

    // The owner changes the limits while the server runs, and the record then
    // holds what changeLimits returns. The new agent_rule instance has another
    // script hash and starts a fresh period count; the same server reads it
    // and refills under it without a restart.
    const limited = new Vault(input, record.vaults[0]!, ctx);
    const changed = await limited.changeLimits(owner.wallet, { ...limited.deployment, maxSpend: 40n * ADA, cosignAbove: 15n * ADA });
    await send(changed.built);
    expect(new Vault(input, changed.deployment, ctx).ruleHash).not.toBe(limited.ruleHash);
    record = { ...record, vaults: [changed.deployment] };
    const renewed = await call("vault_budget");
    expect(renewed.isError).toBe(false);
    expect(renewed.body).toMatchObject({ budgetLeft: "40000000", cosignAbove: "15000000" });
    const later = await call("vault_refill", { amount: (2n * ADA).toString() });
    expect(later.body).toMatchObject({ status: "submitted", amount: "2000000" });
    const laterFee = BigInt(later.body.protocolFee as string);
    expect((await call("vault_budget")).body.budgetLeft).toBe((40n * ADA - 2n * ADA - laterFee).toString());
    expect(warnings).toEqual([]);
    await mcp.close();

    // A refill within the budget left but above what the vault holds is
    // refused by the client before it is built, with the error text it had.
    const low = new Vault(input, await planVault({ ...input, ownerWallet: owner.wallet }, { ...terms, name: "agent-mcp-low" }), ctx);
    await send(await low.create(owner.wallet, [{ unit: "lovelace", quantity: (10n * ADA).toString() }]));
    const lowBefore = (await low.read())!.utxo.input;
    const [lowClientSide, lowServerSide] = InMemoryTransport.createLinkedPair();
    await vaultServer("agent-mcp-low", async () => new AgentClient(low, agent.wallet), onChain, async () => [], () => chainTime(provider)).connect(
      lowServerSide,
    );
    const lowMcp = new Client({ name: "devnet-test-low", version: "0.0.0" });
    await lowMcp.connect(lowClientSide);
    const r = (await lowMcp.callTool({ name: "vault_refill", arguments: { amount: (15n * ADA).toString() } })) as { content: { text: string }[]; isError?: boolean };
    expect(r.isError).toBe(true);
    expect(JSON.parse(r.content[0]!.text)).toEqual({
      error: "Vault holds too little lovelace",
      refusal: { rule: "vault-balance", by: "client", why: "Vault holds too little lovelace", tryInstead: expect.any(String) },
    });
    expect((await low.read())!.utxo.input).toEqual(lowBefore);
    await lowMcp.close();
  }, 600_000);
});
