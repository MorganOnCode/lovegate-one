import { readFileSync } from "node:fs";

import { AgentClient } from "../agent.js";
import { contextOf } from "../deployment.js";
import {
  createProvider,
  deploymentName,
  failAndExit,
  loadDeployment,
  demoEnvFiles,
  loadEnv,
  queueWriter,
  resolveNetwork,
  waitForRefill,
  waitForTx,
  walletFromMnemonic,
} from "../node.js";
import { listTools, rentTool, TOOL_NAMES, type ToolInput, type ToolName } from "../tools.js";
import { Vault } from "../vault.js";

// Rent one call of a tool from the tool gateway, paid from a vault agent's
// float (refilling it first when short), from the terminal:
//
//   just rent <vault-name> list
//   just rent <vault-name> trail <address> [limit]
//   just rent <vault-name> read <address>
//   just rent <vault-name> tx-check <file holding the transaction CBOR in hex>
//   just rent <vault-name> <tool> <input...> --paid <tx hash>   (claim a payment already made)
//
// Like the demo agent it holds this agent's key and nothing more (AGENT_MNEMONIC,
// filled by the recipe), and pays only GATEWAY_ADDRESS.

const args = process.argv.slice(2);
const paidAt = args.indexOf("--paid");
const paymentTx = paidAt >= 0 ? (args.splice(paidAt, 2)[1] ?? "") : undefined;
// A request to claim a payment already made must never start a new one.
if (paymentTx !== undefined && !/^[0-9a-f]{64}$/.test(paymentTx)) throw new Error("--paid needs the payment's transaction hash; nothing was paid");
const [name, tool, arg, limitArg] = args;
if (!name || !tool) throw new Error("usage: rent <vault-name> list | trail <address> [limit] | read <address> | tx-check <cbor file>");
const gatewayUrl = (process.env.GATEWAY_URL ?? "http://127.0.0.1:4403").trim();

if (tool === "list") {
  console.log(JSON.stringify(await listTools(gatewayUrl), null, 2));
  process.exit(0);
}
if (!(TOOL_NAMES as readonly string[]).includes(tool)) throw new Error(`no tool ${tool}; tools: ${TOOL_NAMES.join(", ")}`);
if (!arg) throw new Error(`${tool} needs its input`);
const input: ToolInput =
  tool === "tx-check" ? { tx: readFileSync(arg, "utf-8").trim() } : tool === "trail" ? { address: arg, limit: limitArg ? Number(limitArg) : undefined } : { address: arg };

const env = loadEnv(demoEnvFiles());
const mnemonic = (process.env.AGENT_MNEMONIC ?? "").trim();
delete process.env.AGENT_MNEMONIC;
if (!mnemonic) throw new Error(`AGENT_MNEMONIC is not set: start the renter with just rent ${name} ...`);
const payTo = (process.env.GATEWAY_ADDRESS ?? "").trim();
if (!payTo) throw new Error("GATEWAY_ADDRESS is not set: the agent pays only the gateway it is told to");
const provider = createProvider(env.provider);
const network = await resolveNetwork(env, provider);
const d = loadDeployment(deploymentName(env));
const deployment = d?.vaults.find((v) => v.name === name);
if (!d || !deployment) throw new Error(`No vault ${name} in deployments/${deploymentName(env)}.json`);
const client = new AgentClient(new Vault({ provider, network }, deployment, contextOf(d)), await walletFromMnemonic(provider, env.networkId, mnemonic), {
  onCosign: queueWriter(d),
});

const result = await rentTool(
  client,
  {
    gatewayUrl,
    payTo,
    network: env.network,
    maxPrice: BigInt(Math.round(Number(process.env.TOOL_MAX_PRICE_ADA ?? "2") * 1e6)),
    wait: (h) => waitForRefill(provider, h, client.vault),
    confirmed: (h) => waitForTx(provider, h, undefined, 180_000),
  },
  tool as ToolName,
  input,
  paymentTx,
).catch(failAndExit);
console.log(JSON.stringify(result, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2));
if (result.status !== "rented") process.exitCode = 2;
