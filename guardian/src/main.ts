#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { parseDeployment, type DeploymentRecord } from "agentic-defi-off-chain";
import { createProvider, deploymentName, describeConnection, loadEnv, providerEnvFile, resolveNetwork } from "agentic-defi-off-chain/node";

import { fleetId, readFleet, toRecording, type HistoryCache, type Recording } from "./chain.js";
import { Guardian, type Judgement, type Verdict } from "./guardian.js";
import { ClaudeJudge, type Judge } from "./judge.js";
import { VerdictLog } from "./log.js";
import { JudgeMeter } from "./meter.js";
import { POLL_MS, replay } from "./replay.js";

// lg1-guardian watch   [--once] [--deployment <file>] [--log <file>]
// lg1-guardian replay  <recording.json> [--log <file>]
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
/** Every guardian process on this computer shares one meter of paid judge calls. */
const METER = resolve(new URL("../verdicts/judge-meter.jsonl", import.meta.url).pathname);

function judgeFromEnv(): { judge: Judge; meter: JudgeMeter } | undefined {
  const key = (process.env.ANTHROPIC_API_KEY ?? "").trim();
  return key ? { judge: new ClaudeJudge({ apiKey: key }), meter: new JudgeMeter(METER) } : undefined;
}

function jobsFromEnv(): Record<string, string> {
  const path = (process.env.GUARDIAN_JOBS ?? "").trim();
  return path && existsSync(path) ? (JSON.parse(readFileSync(path, "utf-8")) as Record<string, string>) : {};
}

function print(v: Verdict | Judgement): void {
  const mark = v.action === "freeze" ? "FREEZE" : v.type === "judgement" ? "judge " : "watch ";
  console.log(`${v.at}  ${mark}  ${v.summary}`);
}

/** The chain connection, refusing mainnet before any provider is made. */
function connect() {
  const env = loadEnv([resolve("../.env"), resolve("../.env.local"), providerEnvFile()]);
  if (env.network === "mainnet") throw new Error("LG1 Guardian runs on test networks only; CARDANO_NETWORK is mainnet");
  const provider = createProvider(env.provider);
  return { env, provider, label: deploymentName(env) };
}

function loadRecord(file: string): DeploymentRecord {
  if (!existsSync(file)) throw new Error(`No deployment record at ${file}: nothing to watch yet`);
  return parseDeployment(readFileSync(file, "utf-8"));
}

async function watch(): Promise<void> {
  const { env, provider, label } = connect();
  const network = await resolveNetwork(env, provider);
  const file = flag("deployment") ?? resolve(`../deployments/${deploymentName(env)}.json`);
  const first = loadRecord(file);
  const fleet = fleetId(first);
  const log = new VerdictLog(flag("log") ?? resolve(`verdicts/${label}-${fleet}.jsonl`));
  const judge = judgeFromEnv();
  const guardian = new Guardian({ log, network: label, fleet, judge: judge?.judge, meter: judge?.meter });
  const jobs = jobsFromEnv();
  const cache: HistoryCache = new Map();
  guardian.start(first.vaults.map((v) => v.name));
  console.log(`Watching fleet ${fleet} on ${describeConnection(env)}; judge ${guardian.judgeOn ? "on" : "off (no ANTHROPIC_API_KEY)"}; log ${log.path}`);
  let judging: Promise<unknown> = Promise.resolve();
  for (;;) {
    try {
      // The record is read again each poll, so added vaults, new limits and
      // limits changes count from the next poll on.
      const d = loadRecord(file);
      if (fleetId(d) !== fleet) throw new Error(`${file} now names fleet ${fleetId(d)}, not ${fleet}; start a guardian for it`);
      const reading = await readFleet({ provider, network }, d, jobs, cache);
      const v = guardian.pass(reading);
      if (v) print(v);
      // The judge runs beside the polls; the next poll does not wait for it.
      judging = guardian.judgeWaiting(reading).then((j) => j && print(j), (e) => console.error(`judge: ${e instanceof Error ? e.message : String(e)}`));
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      guardian.readFailed(message);
      console.error(`${new Date().toISOString()}  reading failed: ${message}`);
      if (has("once")) throw e;
    }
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
    if (!file || file.startsWith("--")) throw new Error("usage: lg1-guardian replay <recording.json> [--log <file>]");
    const rec = JSON.parse(readFileSync(file, "utf-8")) as Recording;
    const log = new VerdictLog(flag("log") ?? resolve(`verdicts/replay-${Date.now()}.jsonl`));
    const { verdicts, judgements } = await replay(rec, log, judgeFromEnv());
    [...verdicts, ...judgements].sort((a, b) => a.at.localeCompare(b.at)).forEach(print);
    const freezes = [...verdicts, ...judgements].filter((v) => v.action === "freeze").length;
    console.log(`${verdicts.length} verdict(s), ${judgements.length} judgement(s), ${freezes} freeze(s); log ${log.path}`);
    return;
  }
  if (command === "record") {
    const out = flag("out");
    if (!out) throw new Error("usage: lg1-guardian record --out <recording.json> [--deployment <file>]");
    const { env, provider, label } = connect();
    const network = await resolveNetwork(env, provider);
    const d = loadRecord(flag("deployment") ?? resolve(`../deployments/${label}.json`));
    console.log(`Reading ${describeConnection(env)}`);
    const reading = await readFleet({ provider, network }, d, jobsFromEnv());
    writeFileSync(out, `${JSON.stringify(toRecording(reading, label, "a deployment record"), null, 2)}\n`);
    console.log(`Recorded ${reading.vaults.map((v) => `${v.terms.name}: ${v.spends.length} spends${v.complete ? "" : " (incomplete)"}`).join(", ")} to ${out}`);
    return;
  }
  throw new Error("usage: lg1-guardian watch|replay|record (see guardian/README.md)");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  });
}
