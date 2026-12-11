import { rmSync } from "node:fs";

import { ScriptEvaluationError, type ScriptFailure, TxBuilder } from "@meshsdk/core";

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
import { chainTime, SPEND_TTL_MS, Vault } from "../vault.js";
import { unknownSubmitHash } from "../providers.js";
import { requirePublicPreprod } from "./live-boundary.js";
import { ADA, FLOAT_FEE_RESERVE, reserveRefill, roundStep, signCallKeepingReserve, unresolvedRefill } from "./live-round.js";

// The live demo's agent: the demo agent (agent.ts) on a loop that does not
// end, so a console shows a vault at work. Each round it does one thing:
// - while the fleet is frozen, it buys nothing and checks, without
//   submitting, that the vault refuses a withdrawal. The freeze binds the
//   vault; the float is the agent's own wallet, so the demo pauses its
//   purchases rather than spending what it already holds;
// - while one of its refills waits for the owner, it spends nothing, so the
//   float and vault inputs that refill spends are still there to co-sign;
//   an expired request of its own is removed from the queue;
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
// for a failure. Standard error gets only a failure's HTTP status or its known
// kind and code (quietFailure), never its own text.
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
// The float the agent keeps topped up to between rounds.
const FLOAT_TARGET = 8n * ADA;
const ada = (q: bigint) => `${(Number(q) / 1e6).toFixed(2)} ADA`;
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

/** A failure in fixed words for the panel; its status or category goes to standard error. */
function failure(err: unknown): string {
  console.error(`round failed: ${quietFailure(err)}`);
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
  return { d, agent: new AgentClient(new Vault({ provider, network }, v, contextOf(d)), wallet, { onCosign: queueWriter(d) }) };
}

/**
 * This vault's request still waiting for the owner, after removing its
 * expired ones. A request the owner signer keeps as co-signed on chain is not
 * waiting, whatever the queue still lists: the signer clears its file.
 */
function waitingRequest(d: ReturnType<typeof client>["d"], now: number): string | undefined {
  let waiting: string | undefined;
  const kept = readUnreconciled(UNRECONCILED_FILE);
  // A co-sign only sent may still not land: its request waits, and is
  // removed once it expires by the chain's time, when it no longer can.
  const cosigned = kept?.kind === "cosign" && kept.confirmed ? kept.hash : undefined;
  for (const row of readPendingQueue(d)) {
    const p = row.request;
    if (p?.vault !== name || row.id === cosigned) continue;
    if (p.validUntil > now) waiting ??= p.id;
    else {
      rmSync(pendingPath(d, row.id), { force: true });
      log(`removed my expired co-sign request ${row.id}`);
    }
  }
  return waiting;
}

async function buyOne(): Promise<void> {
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
  const builder = new TxBuilder({ network, provider });
  const payer = await builder.readPayer(wallet);
  const call = await signCallKeepingReserve(
    payer,
    CALL_PRICE,
    () => builder.build([output({ address: seller, value: [{ unit: "lovelace", quantity: invoice.price }] })], { payer }),
    (built) => built.sign({ signers: wallet }),
  );
  if ("refused" in call) {
    return log(`this call (fee ${ada(call.refused.fee)}) would take the float (${ada(call.refused.held)}) under its ${ada(FLOAT_FEE_RESERVE)} reserve; not paying`);
  }
  const payment = call.signed;
  log(`signed the payment: ${payment.txHash}`);
  meaning = { kind: "payment", amount: CALL_PRICE };
  await payment.submit();
  log(`submitted a ${ada(CALL_PRICE)} payment for a call: ${payment.txHash}`);
  // The payment is already sent: a failed read below leaves it unverified,
  // never reported as a failure before any rule ran, and never paid again.
  // Confirmation and the seller's receipt are separate facts: a payment on
  // chain counts whether or not the seller answers.
  try {
    await waitForTx(provider, payment.txHash);
  } catch (err) {
    console.error(`checking payment ${payment.txHash}: ${quietFailure(err)}`);
    return log(`payment ${payment.txHash} submitted; its confirmation could not be checked`);
  }
  await confirmed(payment.txHash);
}

/**
 * Log a payment as confirmed, then ask for its seller receipt, then mark it
 * reported: an interruption before the mark confirms it again after a
 * restart (the status feed counts each hash once) and asks for the receipt
 * again, so neither the payment nor its receipt is lost.
 */
async function confirmed(txHash: string): Promise<void> {
  log(`payment ${txHash} confirmed`);
  await redeem(txHash);
  markReported(JOURNAL, txHash);
}

/**
 * Ask the seller to serve the call a confirmed payment paid for, and log its
 * answer. It pays nothing: the seller looks the payment up by its hash.
 */
async function redeem(txHash: string): Promise<void> {
  let receipt: string;
  try {
    const answer = await fetch(sellerUrl, { headers: { "x-payment-tx": txHash } });
    receipt = answer.status === 200 ? "served" : `refused (${answer.status})`;
  } catch (err) {
    console.error(`asking the seller about payment ${txHash}: ${quietFailure(err)}`);
    receipt = "unavailable";
  }
  log(`seller receipt for payment ${txHash}: ${receipt}`);
}

// A refill sent but not seen landing. Until the chain shows it, or its
// validity has ended unseen, the agent spends nothing, so it never builds a
// second refill for the same need. The validity ends at most SPEND_TTL_MS
// after its build (vault.ts); `until` counts from after the submit, with a
// minute for slot rounding, so it is never earlier.
let unresolved: { txHash: string; until: number } | undefined;

/**
 * A refill the agent sent: its hash goes to the panel before the wait, and a
 * landing not seen in time is an unknown outcome, kept until it is resolved.
 */
async function followRefill(agent: AgentClient, txHash: string, what: string): Promise<void> {
  const until = (await chainTime(provider)) + SPEND_TTL_MS + 60_000;
  log(`sent ${what} without a co-sign: ${txHash}; waiting for it to land`);
  try {
    await waitForRefill(provider, txHash, agent.vault);
    log(`refill ${txHash} landed`);
  } catch (err) {
    console.error(err);
    unresolved = { txHash, until };
    log(`refill ${txHash} was sent but not seen landing in time; outcome unknown, not sent again`);
  }
}

/** True while an earlier refill may still land; reads only. */
async function refillStillOpen(): Promise<boolean> {
  if (!unresolved) return false;
  const { txHash, until } = unresolved;
  const seen = await provider.fetchUTxOs(txHash).then(
    (u) => u.length > 0,
    () => false,
  );
  const state = unresolvedRefill(seen, await chainTime(provider), until);
  if (state === "pending") {
    log(`refill ${txHash} is not on chain yet; spending nothing until it lands or its validity ends`);
    return true;
  }
  unresolved = undefined;
  log(state === "landed" ? `refill ${txHash} landed` : `refill ${txHash} did not land before its validity ended; it can no longer land`);
  return false;
}

async function askForCosign(agent: AgentClient): Promise<void> {
  const amount = agent.vault.deployment.cosignAbove + ADA;
  log(`building a refill of ${ada(amount)} from the vault`);
  meaning = { kind: "refill", amount, treasury };
  const r = await agent.requestRefill(amount);
  if (r.status === "needs-cosign") return log(`asked the owner to co-sign a refill of ${ada(amount)}: ${r.pending.id}`);
  if (await landRefill(log, (h) => waitForRefill(provider, h, agent.vault), r, ada)) markReported(JOURNAL, r.txHash);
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
  if (amount === null) return log(`not sent: the float (${ada(float)}) is near its fee reserve, and no refill of at least a call, its fee and the reserve fits the budget left this period (${ada(budgetLeft)})`);
  log(`building a refill of ${ada(amount)} from the vault: the float (${ada(float)}) is near its fee reserve`);
  meaning = { kind: "refill", amount, treasury };
  const r = await agent.requestRefill(amount);
  if (r.status === "needs-cosign") return log(`the float (${ada(float)}) is near its fee reserve; its ${ada(amount)} refill needs the owner: ${r.pending.id}`);
  if (await landRefill(log, (h) => waitForRefill(provider, h, agent.vault), r, ada)) markReported(JOURNAL, r.txHash);
}

const reads = chainReads(provider);

/** Log what a transaction that landed after its round gave up on did, once, as its round would have. */
async function lateLanded(u: Unsettled): Promise<void> {
  if (u.kind === "payment") return confirmed(u.txHash);
  log(`refilling the float with ${ada(BigInt(u.amount))} from the vault, fee ${ada(BigInt(u.fee))}: ${u.txHash}`);
  log(`refilled the float from the vault: ${u.txHash}`);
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
    meaning = null;
    dispatched = null;
    const { d, agent } = client();
    treasury = d.protocol.treasury;
    // Before any balance is read: a transaction still unsettled would make
    // this round's balances and choices wrong.
    const watched = [agent.vault.deployment.float, agent.vault.address];
    if (await holdForJournal(JOURNAL, reads, watched, log, lateLanded)) {
      await new Promise((r) => setTimeout(r, roundMs));
      continue;
    }
    const s = await agent.status();
    // Each round line names the vault and the pace, so a reader of the log's
    // latest lines alone (the console's status feed) still knows both.
    log(`round ${round}: budget left ${ada(s.budgetLeft)}, float ${ada(s.float)}, in the vault ${ada(s.vaultBalance)}${s.frozen ? ", fleet FROZEN" : ""}; ${name}, a round every ${roundMs / 1000} s`);
    const waiting = waitingRequest(d, await chainTime(provider));
    if (await refillStillOpen()) {
      await new Promise((r) => setTimeout(r, roundMs));
      continue;
    }
    const step = roundStep({ frozen: s.frozen, waiting: waiting !== undefined, round, cosignEvery, float: s.float, price: CALL_PRICE });
    if (step === "probe-frozen") await probeFrozenVault(agent);
    else if (step === "wait-for-owner") log(`waiting for the owner to co-sign ${waiting}; spending nothing until then`);
    else if (step === "refill-reserve") await refillReserve(agent, s.float, s.budgetLeft);
    else if (step === "ask-cosign") await askForCosign(agent);
    else await buyOne();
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
