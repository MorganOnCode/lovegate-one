import { AgentClient } from "../agent.js";
import { contextOf } from "../deployment.js";
import {
  createProvider,
  deploymentName,
  loadDeployment,
  loadEnv,
  queueWriter,
  readPendingQueue,
  resolveNetwork,
  waitForRefill,
  waitForTx,
  walletFromMnemonic,
} from "../node.js";
import { chainTime, Vault } from "../vault.js";

// The live demo's agent: the demo agent (agent.ts) on a loop that does not
// end, so a console shows a vault at work. Every round it buys one call from
// the demo seller, paying from its float and refilling the float from the
// vault when it runs low. In round 2 and every few rounds after, when none of its requests is
// waiting, it asks for a refill just above the co-sign amount, which waits in
// the queue for the owner. A refusal (a frozen fleet, a spent budget) is
// logged and the loop goes on; the vault's rules, not this loop, decide.
//
//   AGENT_MNEMONIC     this agent's key, and no other (see the live-agent recipe)
//   SELLER_ADDRESS     the only address it pays
//   LIVE_ROUND_S       seconds between rounds, default 120
//   LIVE_COSIGN_EVERY  rounds between co-sign requests, default 6

const [name, sellerUrl = "http://localhost:4402/quote"] = process.argv.slice(2);
if (!name) throw new Error("usage: live-agent <vault-name> [seller-url]");

const env = loadEnv(["../.env"]);
const mnemonic = (process.env.AGENT_MNEMONIC ?? "").trim();
delete process.env.AGENT_MNEMONIC;
if (!mnemonic) throw new Error(`AGENT_MNEMONIC is not set: start it with just live-agent ${name}`);
const seller = (process.env.SELLER_ADDRESS ?? "").trim();
if (!seller) throw new Error("SELLER_ADDRESS is not set: the agent pays only the seller it is told to");
const roundMs = Number(process.env.LIVE_ROUND_S ?? "120") * 1000;
const cosignEvery = Number(process.env.LIVE_COSIGN_EVERY ?? "6");

const provider = createProvider(env.provider);
const network = await resolveNetwork(env, provider);
const record = deploymentName(env);
const wallet = await walletFromMnemonic(provider, env.networkId, mnemonic);
const ADA = 1_000_000n;
const ada = (q: bigint) => `${(Number(q) / 1e6).toFixed(2)} ADA`;
const log = (text: string) => console.log(`${new Date().toISOString().slice(0, 19)}Z ${text}`);

/**
 * The client for this round. The record is read again each round: a limits
 * change gives the vault a new rule, and a client built on the old one would
 * build spends that rule no longer accepts.
 */
function client() {
  const d = loadDeployment(record);
  const v = d?.vaults.find((x) => x.name === name);
  if (!d || !v) throw new Error(`No vault ${name} in deployments/${record}.json`);
  if (v.budget.policyId !== "") throw new Error(`${name} budgets a token; the live agent pays ADA`);
  return { d, agent: new AgentClient(new Vault({ provider, network }, v, contextOf(d)), wallet, { floatTarget: 8n * ADA, onCosign: queueWriter(d) }) };
}

async function buyOne(agent: AgentClient): Promise<void> {
  const ask = await fetch(sellerUrl);
  if (ask.status !== 402) return log(`seller answered ${ask.status}; no purchase this round`);
  const invoice = (await ask.json()) as { price: string; unit?: string; payTo: string; network?: string };
  if (invoice.payTo !== seller || (invoice.unit ?? "lovelace") !== "lovelace" || invoice.network !== env.network) {
    return log(`the seller's invoice names another address, asset or network; not paying`);
  }
  const payment = await agent.pay(seller, BigInt(invoice.price), (h) => waitForRefill(provider, h, agent.vault));
  if (payment.status === "needs-cosign") return log(`the float's refill needs the owner: queued ${payment.pending.id}`);
  if (payment.refill?.status === "submitted") log(`refilled the float from the vault: ${payment.refill.txHash}`);
  await waitForTx(provider, payment.txHash);
  const answer = await fetch(sellerUrl, { headers: { "x-payment-tx": payment.txHash } });
  log(`paid ${ada(BigInt(invoice.price))} for a call: ${payment.txHash}; seller ${answer.status}`);
}

async function askForCosign(d: ReturnType<typeof client>["d"], agent: AgentClient): Promise<void> {
  const now = await chainTime(provider);
  const waiting = readPendingQueue(d).some((r) => r.request?.vault === name && r.request.validUntil > now);
  if (waiting) return log("a co-sign request is already waiting; not asking again");
  const amount = agent.vault.deployment.cosignAbove + ADA;
  const r = await agent.requestRefill(amount);
  if (r.status === "needs-cosign") return log(`asked the owner to co-sign a refill of ${ada(amount)}: ${r.pending.id}`);
  await waitForRefill(provider, r.txHash, agent.vault);
  log(`refill of ${ada(amount)} went through without a co-sign: ${r.txHash}`);
}

log(`live agent for ${name} on ${env.network}: a round every ${roundMs / 1000} s, a co-sign request every ${cosignEvery} rounds`);
for (let round = 1; ; round++) {
  try {
    const { d, agent } = client();
    const s = await agent.status();
    log(`round ${round}: budget left ${ada(s.budgetLeft)}, float ${ada(s.float)}, in the vault ${ada(s.vaultBalance)}${s.frozen ? ", fleet FROZEN" : ""}`);
    if ((round - 2) % cosignEvery === 0) await askForCosign(d, agent);
    else await buyOne(agent);
  } catch (err) {
    // The rules refusing a spend is part of the demo, not the end of it.
    log(`refused or failed: ${(err as Error).message.split("\n")[0]}`);
  }
  await new Promise((r) => setTimeout(r, roundMs));
}
