#!/usr/bin/env node
import { chainTime, type DeploymentRecord, type PendingCosign } from "agentic-defi-off-chain";
import {
  createProvider,
  deploymentName,
  loadDeployment,
  loadEnv,
  providerEnvFile,
  readPendingQueue,
  queueWriter,
  resolveNetwork,
  waitForRefill,
  waitForTx,
  walletFromMnemonic,
} from "agentic-defi-off-chain/node";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { approvalPosterFromEnv, loadConnectedRecord } from "./approvals.js";
import { latestClient, latestVault, type VaultRecord } from "./latest.js";
import { vaultServer } from "./server.js";
import { spendWindow } from "./window.js";

// Started from the off-chain directory (see the Justfile), so the deployment
// record and the co-sign queue are the ones the operator commands use. The
// process holds this agent's key and nothing more: it reads only the root
// connection files and the provider key file (never off-chain/.env.local,
// which holds the owner's and the protocol's keys) and takes the one key from AGENT_MNEMONIC, never the
// agent key file. Stdout carries the protocol: say nothing on it.

// A record read again during a tool call gives up after this long and the
// call goes on with the last record, well inside an MCP client's call timeout.
const REFRESH_TIMEOUT_MS = 5_000;

const name = process.argv[2] ?? process.env.VAULT_NAME;
if (!name) {
  console.error("usage: agent-vault-mcp <vault name> (or VAULT_NAME)");
  process.exit(1);
}
const env = loadEnv(["../.env", "../.env.local", providerEnvFile()]);
const provider = createProvider(env.provider);
const network = await resolveNetwork(env, provider);
const approvalsUrl = process.env.APP_APPROVALS_URL?.trim();
const agentToken = process.env.APP_AGENT_TOKEN?.trim();
const connected = approvalsUrl && agentToken ? { approvalsUrl, agentToken } : null;
const load = async (timeoutMs?: number): Promise<DeploymentRecord | null> =>
  connected
    ? await loadConnectedRecord(connected.approvalsUrl, connected.agentToken, fetch, timeoutMs)
    : loadDeployment(deploymentName(env));
const d = await load().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
const v = d?.vaults.find((x) => x.name === name);
if (!d || !v) {
  console.error(connected ? `The app has no funded vault named ${name}` : `No vault named ${name} in the ${deploymentName(env)} deployment record`);
  process.exit(1);
}
const mnemonic = (process.env.AGENT_MNEMONIC ?? "").trim();
delete process.env.AGENT_MNEMONIC;
if (!mnemonic) {
  console.error(`AGENT_MNEMONIC is not set: start the server with just -f mcp/Justfile serve ${name}`);
  process.exit(1);
}
let current: () => Promise<VaultRecord>;
try {
  current = latestVault(() => load(REFRESH_TIMEOUT_MS), name, { record: d, vault: v }, (message) => console.error(message));
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
const input = { provider, network, ...spendWindow(env.provider.kind) };
const wallet = await walletFromMnemonic(provider, env.networkId, mnemonic);
const fileQueue = queueWriter(d);
const remote = approvalPosterFromEnv();
const onCosign = async (p: PendingCosign) => {
  await fileQueue(p);
  if (remote) await remote(p);
};
const client = latestClient(current, input, wallet, { onCosign });
// The tool gateway's tools are offered only with its address set: the agent
// pays tool invoices at that address and no other.
const gatewayAddress = (process.env.GATEWAY_ADDRESS ?? "").trim();
const tools = gatewayAddress
  ? {
      gatewayUrl: (process.env.GATEWAY_URL ?? "http://127.0.0.1:4403").trim(),
      payTo: gatewayAddress,
      network: env.network,
      maxPrice: BigInt(Math.round(Number(process.env.TOOL_MAX_PRICE_ADA ?? "2") * 1e6)),
      confirmed: (h: string) => waitForTx(provider, h, undefined, 180_000),
    }
  : undefined;
await vaultServer(
  name,
  client,
  (h, vault) => waitForRefill(provider, h, vault),
  async () => readPendingQueue(d),
  () => chainTime(provider),
  tools,
).connect(new StdioServerTransport());
