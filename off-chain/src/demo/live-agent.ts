import { rmSync } from "node:fs";

import { ScriptEvaluationError, type ScriptFailure } from "@meshsdk/core";

import { AgentClient } from "../agent.js";
import { contextOf } from "../deployment.js";
import {
  createProvider,
  deploymentName,
  loadDeployment,
  loadEnv,
  providerEnvFile,
  pendingPath,
  queueWriter,
  readPendingQueue,
  resolveNetwork,
  waitForRefill,
  waitForTx,
  walletFromMnemonic,
} from "../node.js";
import { chainTime, Vault } from "../vault.js";
import { unknownSubmitHash } from "../providers.js";
import { requirePublicPreprod } from "./live-boundary.js";
import { chainSlot, paymentSeen, refillSeen, sendCallPayment } from "./live-call.js";
import {
  ADA,
  adaText as ada,
  adoptLegacyJournal,
  finishCall,
  FLOAT_FEE_RESERVE,
  journalLine,
  liveRound,
  reconcileQueue,
  redeemCall,
  redeemOwed,
  Receipts,
  RefillHold,
  reserveRefill,
} from "./live-round.js";

// The live demo's agent: the demo agent (agent.ts) on a loop that does not
// end, so a console shows a vault at work. Each round it does one thing:
// - while the fleet is frozen, it buys nothing and checks, without
//   submitting, that the vault refuses a withdrawal. The freeze binds the
//   vault; the float is the agent's own wallet, so the demo pauses its
//   purchases rather than spending what it already holds;
// - while one of its refills waits for the owner, it spends nothing, so the
//   float and vault inputs that refill spends are still there to co-sign;
//   an expired request of its own is removed from the queue;
// - when a call payment whose answer was lost is found on chain, it asks the
//   seller for that call's receipt by the payment's hash, and pays nothing;
// - when the float could not pay a call and keep a refill's fee in reserve,
//   it asks for a refill, which waits for the owner's co-sign;
// - in round 2 and every few rounds after, it asks for a refill just above
//   the co-sign amount, which waits in the queue for the owner;
// - otherwise it buys one call from the demo seller, paying from its float,
//   and only when the built payment's fee leaves the float its reserve.
// A refusal is logged and the loop goes on; the vault's rules decide.
//
// Its standard output is the console's Live agent panel, so it prints only
// lines it composed: counts, amounts, transaction hashes and a fixed word
// for a failure. Standard error, the service journal, gets only an error's
// stage, known name, known code and HTTP status (journalLine).
//
//   AGENT_MNEMONIC     this agent's key, and no other (see the live-agent recipe)
//   SELLER_ADDRESS     the only address it pays
//   LIVE_ROUND_S       seconds between rounds, default 30
//   LIVE_COSIGN_EVERY  rounds between co-sign requests, default 6

const [name, sellerUrl = "http://localhost:4402/quote"] = process.argv.slice(2);
if (!name) throw new Error("usage: live-agent <vault-name> [seller-url]");

const env = loadEnv(["../.env", providerEnvFile()]);
await requirePublicPreprod(env, "The live agent");
const mnemonic = (process.env.AGENT_MNEMONIC ?? "").trim();
delete process.env.AGENT_MNEMONIC;
if (!mnemonic) throw new Error(`AGENT_MNEMONIC is not set: start it with just live-agent ${name}`);
const seller = (process.env.SELLER_ADDRESS ?? "").trim();
if (!seller) throw new Error("SELLER_ADDRESS is not set: the agent pays only the seller it is told to");
const roundMs = Number(process.env.LIVE_ROUND_S ?? "30") * 1000;
const cosignEvery = Number(process.env.LIVE_COSIGN_EVERY ?? "6");

const provider = createProvider(env.provider);
// Every transaction this agent submits, payment or refill, is recorded with
// what it was for just before it goes to the provider (live-round.ts): a
// submit can fail after the provider took it, and only the record keeps the
// next round, or a restart, from spending the same outputs again before its
// outcome is settled.
const JOURNAL = ".live-unsettled.json";
/** What the submit now under way is for; the refill's protocol fee is read from its treasury output. */
let meaning: { kind: "payment" | "refill"; amount: bigint; treasury?: string } | null = null;
/** The protocol's treasury, from this round's deployment record. */
let treasury = "";
/** The transaction this round handed to the provider, from the moment it was journaled. */
let dispatched: string | null = null;
journalSubmits(
  provider,
  JOURNAL,
  (outputs) =>
    meaning && {
      kind: meaning.kind,
      amount: meaning.amount,
      fee: outputs.filter((o) => o.address === meaning!.treasury).reduce((sum, o) => sum + BigInt(o.lovelace), 0n),
    },
  (txHash) => (dispatched = txHash),
);
const network = await resolveNetwork(env, provider);
const record = deploymentName(env);
const wallet = await walletFromMnemonic(provider, env.networkId, mnemonic);
// The price this demo agrees to pay per call; an invoice for any other amount is not paid.
const CALL_PRICE = ADA;
const log = (text: string) => console.log(`${new Date().toISOString().slice(0, 19)}Z ${text}`);

/**
 * The scripts that ran and failed, as the CLI's `try` reads them: an
 * evaluation error with no script failures (a malformed or missing evaluator
 * result) means no rule was checked.
 */
function scriptFailures(err: unknown): ScriptFailure[] {
  const e = err as { code?: string; details?: { failures?: ScriptFailure[] } };
  return ScriptEvaluationError.is(err) ? err.failures : e.code === "EVALUATION_FAILED" ? (e.details?.failures ?? []) : [];
}

/** A failure in fixed words for the panel; the journal gets its stage, code and status only. */
function failure(err: unknown): string {
  console.error(journalLine("round failed", err));
  const e = err as Error & { code?: string };
  if (scriptFailures(err).length > 0) return "refused by the vault's on-chain rules when checked before sending; nothing was sent";
  // A submit the provider answered 429 and the chain does not show yet (see
  // providers.ts): sent once, outcome unknown, never sent again.
  const unknown = unknownSubmitHash(err);
  if (unknown) return `the provider answered 429 to a submit and could not confirm transaction ${unknown}: outcome unknown`;
  // AgentClient.pay stops before sending when a refill with its fee would
  // exceed the budget left or what the vault holds: no rule ran on chain.
  const limits = /exceeds the budget left this period \((-?\d+)\) or what the vault can pay \((-?\d+)\)/.exec(e.message ?? "");
  // The smaller of the two is the one the refill and its fee did not fit.
  if (limits && BigInt(limits[1]!) > BigInt(limits[2]!)) return "not sent: the vault holds too little for a refill with its fee";
  if (/budget left/.test(e.message ?? "")) return "not sent: a refill with its fee would exceed the budget left this period";
  if (/closed or not created/.test(e.message ?? "")) return "the vault is closed";
  return "failed before any rule was checked; the details are in the service journal";
}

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
  return { d, agent: new AgentClient(new Vault({ provider: refillHold.watch(provider), network }, v, contextOf(d)), wallet, { onCosign: queueWriter(d) }) };
}

/**
 * This vault's request still waiting for the owner, after retiring the
 * expired ones the chain has settled (reconcileQueue says which).
 */
async function waitingRequest(d: ReturnType<typeof client>["d"], vault: Vault): Promise<string | undefined> {
  const q = await reconcileQueue(readPendingQueue(d), name, await chainTime(provider), async (h) => {
    // Scripts that failed on chain moved no refill: for the queue it did not land.
    const seen = await refillSeen(provider, h, vault);
    return seen === "failed" ? false : seen;
  });
  for (const { id, landed } of q.retire) {
    rmSync(pendingPath(d, id), { force: true });
    log(landed ? `my co-sign request ${id} was co-signed and landed` : `removed my expired co-sign request ${id}`);
  }
  for (const { id, why } of q.unresolved) {
    log(why === "unreadable" ? `co-sign queue file ${id} cannot be read; spending nothing until it is checked` : `my expired co-sign request ${id} cannot be checked on chain yet; spending nothing until it can`);
  }
  return q.waiting;
}

async function buyOne(float: string): Promise<void> {
  const ask = await fetch(sellerUrl);
  if (ask.status !== 402) return log(`seller answered ${ask.status}; no purchase this round`);
  const invoice = (await ask.json()) as { price: string; unit?: string; payTo: string; network?: string };
  if (invoice.payTo !== seller || (invoice.unit ?? "lovelace") !== "lovelace" || invoice.network !== env.network) {
    return log("the seller's invoice names another address, asset or network; not paying");
  }
  if (!/^\d{1,15}$/.test(invoice.price) || BigInt(invoice.price) !== CALL_PRICE) {
    return log(`the seller asks for a price other than ${ada(CALL_PRICE)}; not paying`);
  }
  // The round gate let this call through on a bound for its fee; the payment
  // built from one read of the float, and its own fee, decide before signing.
  // It is sent through the payment hold, which keeps its hash and validity
  // end, on disk, from the moment it is sent.
  log(`building a ${ada(CALL_PRICE)} payment for a call`);
  const sent = await sendCallPayment(paymentHold, { network, provider }, wallet, seller, CALL_PRICE, await chainSlot(provider), (h) => log(`signed the payment: ${h}`));
  if ("refused" in sent) {
    return log(`this call (fee ${ada(sent.refused.fee)}) would take the float (${ada(sent.refused.held)}) under its ${ada(FLOAT_FEE_RESERVE)} reserve; not paying`);
  }
  if (sent.status === "unknown") {
    return log(`a ${ada(CALL_PRICE)} payment for a call was sent as ${sent.txHash}, outcome unknown; nothing more is spent until the chain shows it or its validity ends`);
  }
  log(`submitted a ${ada(CALL_PRICE)} payment for a call: ${sent.txHash}`);
  // The payment is already sent: a failed read leaves it unverified, never
  // reported as a failure before any rule ran, and never paid again.
  await finishCall(paymentHold, sent.txHash, { confirm: (h) => waitForTx(provider, h, float), serve, receipts, log });
}

// A refill or call payment sent but not seen landing: while either is held
// the agent spends nothing, so it never builds a second one for the same
// need. Each hold is kept in a file beside the log, so a restart does not
// forget it.
const holdFiles = { refill: `live-agent-held-${name}.json`, payment: `live-agent-held-payment-${name}.json` };
const adopted = adoptLegacyJournal(".live-unsettled.json", holdFiles);
if (adopted) log(`took over transaction ${adopted} from the previous buyer's journal; nothing is sent until the chain settles it`);
const refillHold = new RefillHold(() => chainSlot(provider), holdFiles.refill);
const paymentHold = new RefillHold(() => chainSlot(provider), holdFiles.payment);
// Paid calls whose seller receipt is owed: asked for again each round, never paid again.
const receipts = new Receipts(`live-agent-receipts-${name}.json`);
receipts.list();
const serve = async (h: string) => {
  receipts.add(h);
  await redeemOwed(receipts, h, (x) => redeemCall(sellerUrl, x), log);
};
// While this file exists the agent hands its float to another task: it
// spends nothing, once nothing of its own is held or waits for the owner.
const pauseFile = `live-agent-pause-${name}`;

/** Send a refill through the hold and follow it: its hash reaches the panel before any wait. */
async function sendRefill(agent: AgentClient, amount: bigint, what: string): Promise<void> {
  log(`building a refill of ${ada(amount)} from the vault`);
  const r = await refillHold.send(() => agent.requestRefill(amount), { amount: amount.toString() });
  if (r.status === "unknown") return log(`${what}: sent as ${r.txHash}, outcome unknown; nothing more is sent until the chain shows it or its validity ends`);
  if (r.status === "needs-cosign") return log(`asked the owner to co-sign ${what}: ${r.pending.id}`);
  // The console's status feed (live-status.ts) reads the amount and the
  // protocol fee from this line and moves the money once the refill lands.
  refillHold.note(r.txHash, { amount: r.amount.toString(), fee: r.fee.toString() });
  log(`refilling the float with ${ada(r.amount)} from the vault, fee ${ada(r.fee)}: ${r.txHash}`);
  try {
    await waitForRefill(provider, r.txHash, agent.vault);
    // Said before the hold goes, so a restart in between says it again; the
    // panel counts a refill once by its hash.
    log(`refill ${r.txHash} landed: ${ada(r.amount)}, fee ${ada(r.fee)}`);
    refillHold.landed();
  } catch (err) {
    console.error(journalLine("refill follow-up", err));
    log(`refill ${r.txHash} was sent but not seen landing in time; outcome unknown, not sent again`);
  }
}

async function askForCosign(agent: AgentClient): Promise<void> {
  const amount = agent.vault.deployment.cosignAbove + ADA;
  await sendRefill(agent, amount, `a refill of ${ada(amount)}`);
}

/**
 * Ask for a refill when the float is near its reserve: the co-sign amount, or
 * what one call needs when that is more, within the budget left. With the ADA
 * vault's protocol fee a co-sign-sized refill is above the co-sign amount, so
 * it waits for the owner like the scheduled request; the float keeps its fee
 * reserve to build it, and a request that expires unanswered is replaced in a
 * later round.
 */
async function refillReserve(agent: AgentClient, float: bigint, budgetLeft: bigint): Promise<void> {
  const amount = await reserveRefill(
    { cosignAbove: agent.vault.deployment.cosignAbove, price: CALL_PRICE, budgetLeft },
    async (a) => (await agent.refillCost(a)).outflow,
  );
  if (amount === null) return log(`the float (${ada(float)}) is near its fee reserve, and no refill of at least a call, its fee and the reserve fits the budget left this period (${ada(budgetLeft)})`);
  await sendRefill(agent, amount, `a refill of ${ada(amount)} (the float, ${ada(float)}, is near its fee reserve)`);
}

/** While frozen: build, never submit, a 1 ADA withdrawal and say whether the vault refuses it. */
async function probeFrozenVault(agent: AgentClient): Promise<void> {
  try {
    await agent.vault.spend(wallet, ADA);
    log("fleet frozen, yet the vault would accept a 1 ADA withdrawal (not submitted)");
  } catch (err) {
    const refused = scriptFailures(err).length > 0;
    log(`fleet frozen: purchases paused; a 1 ADA withdrawal from the vault ${refused ? "is refused by its on-chain rules" : `could not be checked (${failure(err)})`}`);
  }
}

log(`live agent for ${name} on ${env.network}: a round every ${roundMs / 1000} s, a co-sign request every ${cosignEvery} rounds`);
for (let round = 1; ; round++) {
  try {
    const { d, agent } = client();
    // Receipts owed from earlier rounds first: only the seller is asked, nothing is paid.
    for (const h of receipts.list()) await redeemOwed(receipts, h, (x) => redeemCall(sellerUrl, x), log);
    await liveRound(round, {
      refills: { hold: refillHold, seen: (h) => refillSeen(provider, h, agent.vault) },
      payments: { hold: paymentHold, seen: (h) => paymentSeen(provider, h, agent.vault.deployment.float) },
      serve,
      waiting: () => waitingRequest(d, agent.vault),
      status: () => agent.status(),
      act: (step, s) =>
        step === "probe-frozen"
          ? probeFrozenVault(agent)
          : step === "refill-reserve"
            ? refillReserve(agent, s.float, s.budgetLeft)
            : step === "ask-cosign"
              ? askForCosign(agent)
              : buyOne(agent.vault.deployment.float),
      pauseFile,
      cosignEvery,
      price: CALL_PRICE,
      log,
      identity: `${name}, a round every ${roundMs / 1000} s`,
    });
  } catch (err) {
    // A transaction already handed to the provider has an outcome the chain
    // decides; only one that never reached it gets the before-sending words.
    // The rules refusing a spend is part of the demo, not the end of it.
    if (dispatched) {
      console.error(`after sending ${dispatched}: ${quietFailure(err)}`);
      log(`transaction ${dispatched} was sent, but its answer was lost; it will be checked on chain before anything else is spent`);
    } else log(failure(err));
  }
  await new Promise((r) => setTimeout(r, roundMs));
}
