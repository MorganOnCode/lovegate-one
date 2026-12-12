#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import type { DeploymentRecord } from "agentic-defi-off-chain";
import { createProvider, deploymentName, loadEnv, providerEnvFile, resolveNetwork } from "agentic-defi-off-chain/node";

import { fleetId, ownerJobs, parseFleetRecord, readFleet, recordSummary, toRecording, type BrokenEntry, type HistoryCache, type Recording } from "./chain.js";
import { Guardian, type Judgement, type Verdict } from "./guardian.js";
import { ClaudeJudge, type Judge } from "./judge.js";
import { VerdictLog } from "./log.js";
import { JudgeMeter, meterPath } from "./meter.js";
import type { FleetReading } from "./model.js";
import { describeFailure, Plain } from "./redact.js";
import { POLL_MS, replay } from "./replay.js";

// lg1-guardian watch   [--once] [--deployment <file>] [--log <file>]
// lg1-guardian replay  <recording.json> [--log <file>] [--judge-from <ISO time>]
// lg1-guardian record  --out <recording.json> [--deployment <file>]
//
// Run from guardian/ (the Justfile does). It reads the root .env, .env.local
// and the provider key file for its chain connection, and holds no wallet key:
// it only reads the chain and writes its log. ANTHROPIC_API_KEY, when set,
// turns the Claude judge on; without it the rules alone decide.

const [command, ...rest] = process.argv.slice(2);
const flag = (name: string) => {
  const i = rest.indexOf(`--${name}`);
  return i >= 0 ? rest[i + 1] : undefined;
};
const has = (name: string) => rest.includes(`--${name}`);
function judgeFromEnv(): { judge: Judge; meter: JudgeMeter } | undefined {
  const key = (process.env.ANTHROPIC_API_KEY ?? "").trim();
  return key ? { judge: new ClaudeJudge({ apiKey: key }), meter: new JudgeMeter(meterPath()) } : undefined;
}

/**
 * --judge-from as POSIX ms. Given without a time, or with one that is not a
 * time, it is refused: guessing would send a drill's earlier spends to the
 * paid judge, or none.
 */
function judgeFromArg(): number | undefined {
  if (!has("judge-from")) return undefined;
  const text = flag("judge-from");
  const at = text === undefined || text.startsWith("--") ? NaN : Date.parse(text);
  if (!Number.isFinite(at)) throw new Stop(`--judge-from needs a time such as 2026-12-13T00:00:00Z, not ${text === undefined ? "nothing" : JSON.stringify(text)}`);
  return at;
}

function jobsFromEnv(): Record<string, string> {
  const path = (process.env.GUARDIAN_JOBS ?? "").trim();
  if (!path || !existsSync(path)) return ownerJobs({});
  try {
    return ownerJobs(JSON.parse(readFileSync(path, "utf-8")));
  } catch {
    throw new Stop(`GUARDIAN_JOBS names ${path}, which is not a JSON object of vault names to job descriptions`);
  }
}

function print(v: Verdict | Judgement): void {
  const mark = v.action === "freeze" ? "FREEZE" : v.type === "judgement" ? "judge " : "watch ";
  console.log(`${v.at}  ${mark}  ${v.summary}`);
}

/**
 * Where the chain is read from, by kind only. The off-chain package's own
 * description names the endpoint, and a Demeter endpoint holds its key.
 */
function sourceOf(env: ReturnType<typeof loadEnv>): string {
  const kinds: Record<string, string> = {
    yaci: "a local devnet",
    blockfrost: "Demeter (Blockfrost-compatible)",
    "blockfrost-key": "Blockfrost",
    "blockfrost-url": "a Blockfrost-compatible API",
    koios: "Koios",
  };
  return `${deploymentName(env)} via ${kinds[env.provider.kind] ?? "a chain provider"}`;
}

/** The chain connection, refusing mainnet before any provider is made. */
function connect() {
  const env = loadEnv([resolve("../.env"), resolve("../.env.local"), providerEnvFile()]);
  if (env.network === "mainnet") throw new Stop("LG1 Guardian runs on test networks only; CARDANO_NETWORK is mainnet");
  const provider = createProvider(env.provider);
  return { env, provider, label: deploymentName(env) };
}

/** A problem no retry fixes, in the guardian's own words: the watch stops and says so. */
class Stop extends Plain {}

/**
 * The judge's turn beside the polls. A failed judge call is already the rules'
 * decision, logged as a judgement; what rejects here is a judgement or meter
 * line that could not be written. A one-shot watch then fails, so automation
 * never reads exit 0 for an unpublished freeze; a daemon reports it and keeps
 * the answer, writing that same line on a later turn without paying for a
 * new call.
 */
export function judgeBeside(guardian: Pick<Guardian, "judgeWaiting">, reading: FleetReading, once: boolean, show = print): Promise<void> {
  return guardian.judgeWaiting(reading).then(
    (j) => void (j && show(j)),
    (e) => {
      const message = describeFailure("publishing the judgement", e);
      if (once) throw new Stop(message);
      console.error(`${new Date().toISOString()}  ${message}`);
    },
  );
}

/**
 * One log-writing step of a watch. A failure stops a one-shot watch; a daemon
 * reports it and goes on. Nothing unwritten is lost by going on: a verdict's
 * spends stay undecided and are decided again on the next poll, a coverage or
 * meter notice is written when next due, and a judge's answer is kept for
 * keepDelivering.
 */
export function logStep(what: string, write: () => void, once: boolean): boolean {
  try {
    write();
    return true;
  } catch (e) {
    if (e instanceof Stop) throw e;
    const message = describeFailure(what, e);
    if (once) throw new Stop(message);
    console.error(`${new Date().toISOString()}  ${message}`);
    return false;
  }
}

/** How often a daemon tries again to write a judge's answer it holds. */
export const DELIVERY_MS = 5_000;

/**
 * Tries every `everyMs` to write a judge's answer whose line could not be
 * written, on its own timer: a fleet read that stalls on the provider never
 * holds back a freeze the judge has already given. Returns its stop.
 */
export function keepDelivering(guardian: Pick<Guardian, "republish">, everyMs = DELIVERY_MS, show = print): () => void {
  const timer = setInterval(() => logStep("publishing the judgement", () => {
    const again = guardian.republish();
    if (again) show(again);
  }, false), everyMs);
  timer.unref();
  return () => clearInterval(timer);
}

/**
 * One poll of a watch: read the fleet, then write what the reading shows and
 * start the judge beside it. Reading and writing fail apart, so a full disk is
 * not logged as a provider outage, nor an outage as a full disk. Returns the
 * judge's turn wrapped, since a returned promise would be awaited with the
 * poll, and the next poll does not wait for the judge.
 */
export async function poll(guardian: Pick<Guardian, "pass" | "readFailed" | "judgeWaiting">, readFleetNow: () => Promise<FleetReading>, once: boolean, show = print): Promise<{ judging: Promise<void> }> {
  let reading: FleetReading;
  try {
    reading = await readFleetNow();
  } catch (e) {
    if (e instanceof Stop) throw e;
    const message = describeFailure("reading the fleet", e);
    console.error(`${new Date().toISOString()}  reading failed: ${message}`);
    logStep("writing the coverage line", () => guardian.readFailed(message), once);
    if (once) throw new Stop(message);
    return { judging: Promise.resolve() };
  }
  const wrote = logStep("writing the poll's log lines", () => {
    const v = guardian.pass(reading);
    if (v) show(v);
  }, once);
  const failed = reading.vaults.filter((v) => v.error);
  for (const v of failed) console.error(`${new Date().toISOString()}  ${v.terms.name} could not be read: ${v.error}`);
  // No new judge work on a poll whose verdict was not written: the queue still
  // holds the spends' earlier revisions and rule hits, and the next poll's
  // verdict queues them as read now. keepDelivering still writes an answer
  // already given.
  if (!wrote) return { judging: Promise.resolve() };
  const judging = judgeBeside(guardian, reading, once, show);
  if (once && failed.length > 0) {
    await judging;
    throw new Stop(`${failed.length} of ${reading.vaults.length} vaults could not be read`);
  }
  return { judging };
}

/** The record at `file`, refused when it is for another network or, given one, another fleet. */
function loadRecord(file: string, network: string, fleet?: string): { d: DeploymentRecord; broken: BrokenEntry[] } {
  if (!existsSync(file)) throw new Stop(`No deployment record at ${file}: nothing to watch yet`);
  let d: DeploymentRecord;
  let broken: BrokenEntry[];
  try {
    ({ record: d, broken } = parseFleetRecord(readFileSync(file, "utf-8")));
  } catch {
    throw new Stop(`${file} could not be read as a deployment record`);
  }
  if (d.network !== network) throw new Stop(`${file} is a ${d.network} record, but the connection is ${network}`);
  if (fleet !== undefined && fleetId(d) !== fleet) throw new Stop(`${file} now names fleet ${fleetId(d)}, not ${fleet}; start a guardian for it`);
  return { d, broken };
}

async function watch(): Promise<void> {
  const { env, provider, label } = connect();
  // The fleet and its log come from the record alone, so a provider that
  // cannot be reached is a failed reading logged like any other, not a
  // stop before the log exists.
  let network: Awaited<ReturnType<typeof resolveNetwork>> | undefined;
  const file = flag("deployment") ?? resolve(`../deployments/${deploymentName(env)}.json`);
  const { d: first, broken: firstBroken } = loadRecord(file, label);
  const fleet = fleetId(first);
  const log = new VerdictLog(flag("log") ?? resolve(`verdicts/${label}-${fleet}.jsonl`));
  await log.claim();
  const judge = judgeFromEnv();
  const guardian = new Guardian({ log, network: label, fleet, source: sourceOf(env), judge: judge?.judge, meter: judge?.meter });
  const jobs = jobsFromEnv();
  const cache: HistoryCache = new Map();
  guardian.start([...first.vaults.map((v) => v.name), ...firstBroken.map((b) => b.name)]);
  console.log(`Watching fleet ${fleet} on ${sourceOf(env)}; judge ${guardian.judgeOn ? "on" : "off (no ANTHROPIC_API_KEY)"}; log ${log.path}`);
  let judging: Promise<void> = Promise.resolve();
  // A one-shot watch fails on an unwritten answer instead of holding it.
  if (!has("once")) keepDelivering(guardian);
  for (;;) {
    ({ judging } = await poll(guardian, async () => {
      // The record is read again each poll, so added vaults, new limits and
      // limits changes count from the next poll on.
      const { d, broken } = loadRecord(file, label, fleet);
      network ??= await resolveNetwork(env, provider);
      return readFleet({ provider, network }, d, jobs, cache, undefined, broken);
    }, has("once")));
    if (has("once")) {
      await judging;
      return;
    }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}

async function main(): Promise<void> {
  if (command === "watch") return watch();
  if (command === "replay") {
    const file = rest[0];
    if (!file || file.startsWith("--")) throw new Stop("usage: lg1-guardian replay <recording.json> [--log <file>]");
    const rec = JSON.parse(readFileSync(file, "utf-8")) as Recording;
    const log = new VerdictLog(flag("log") ?? resolve(`verdicts/replay-${Date.now()}.jsonl`));
    const { verdicts, judgements } = await replay(rec, log, judgeFromEnv(), judgeFromArg(), jobsFromEnv());
    [...verdicts, ...judgements].sort((a, b) => a.at.localeCompare(b.at)).forEach(print);
    const freezes = [...verdicts, ...judgements].filter((v) => v.action === "freeze").length;
    console.log(`${verdicts.length} verdict(s), ${judgements.length} judgement(s), ${freezes} freeze(s); log ${log.path}`);
    return;
  }
  if (command === "record") {
    const out = flag("out");
    if (!out) throw new Stop("usage: lg1-guardian record --out <recording.json> [--deployment <file>]");
    const { env, provider, label } = connect();
    const network = await resolveNetwork(env, provider);
    const { d, broken } = loadRecord(flag("deployment") ?? resolve(`../deployments/${label}.json`), label);
    console.log(`Reading ${sourceOf(env)}`);
    const reading = await readFleet({ provider, network }, d, {}, undefined, undefined, broken);
    const recording = toRecording(reading, label, "a deployment record");
    writeFileSync(out, `${JSON.stringify(recording, null, 2)}\n`);
    console.log(recordSummary(recording, reading, out));
    return;
  }
  throw new Stop("usage: lg1-guardian watch|replay|record (see guardian/README.md)");
}

/** Runs the command line; cli.ts, the package's executable, calls it. */
export function run(): void {
  main().catch((e) => {
    // Only the guardian's own words reach the screen; anything else could echo a provider key.
    console.error(e instanceof Plain ? e.message : describeFailure("lg1-guardian", e));
    process.exit(1);
  });
}
