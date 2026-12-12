#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { parseDeployment, type DeploymentRecord } from "agentic-defi-off-chain";
import { createProvider, deploymentName, loadEnv, providerEnvFile, resolveNetwork } from "agentic-defi-off-chain/node";

import { readFleet, toRecording, type Recording } from "./chain.js";
import { Guardian, type Verdict } from "./guardian.js";
import { ClaudeJudge, type Judge } from "./judge.js";
import { VerdictLog } from "./log.js";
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

function judgeFromEnv(): Judge | undefined {
  const key = (process.env.ANTHROPIC_API_KEY ?? "").trim();
  return key ? new ClaudeJudge({ apiKey: key }) : undefined;
}

function jobsFromEnv(): Record<string, string> {
  const path = (process.env.GUARDIAN_JOBS ?? "").trim();
  return path && existsSync(path) ? (JSON.parse(readFileSync(path, "utf-8")) as Record<string, string>) : {};
}

function print(v: Verdict): void {
  const mark = v.action === "freeze" ? "FREEZE" : "watch ";
  console.log(`${v.at}  ${mark}  ${v.summary}`);
  if (v.judge.status === "error") console.log(`${" ".repeat(26)}judge failed, the rules decided: ${v.judge.error}`);
  if (v.judge.status === "skipped") console.log(`${" ".repeat(26)}judge skipped: ${v.judge.note}`);
}

async function chain(): Promise<{ input: Parameters<typeof readFleet>[0]; d: DeploymentRecord; network: string }> {
  const env = loadEnv([resolve("../.env"), resolve("../.env.local"), providerEnvFile()]);
  const provider = createProvider(env.provider);
  const network = await resolveNetwork(env, provider);
  const file = flag("deployment") ?? resolve(`../deployments/${deploymentName(env)}.json`);
  if (!existsSync(file)) throw new Error(`No deployment record at ${file}: nothing to watch yet`);
  return { input: { provider, network }, d: parseDeployment(readFileSync(file, "utf-8")), network: env.network };
}

async function watch(): Promise<void> {
  const { input, d, network } = await chain();
  const log = new VerdictLog(flag("log") ?? resolve(`verdicts/${network}.jsonl`));
  const guardian = new Guardian({ log, judge: judgeFromEnv() });
  const jobs = jobsFromEnv();
  guardian.start(d.vaults.map((v) => v.name));
  console.log(`Watching ${d.vaults.length} vault(s) on ${network}; judge ${guardian.judgeOn ? "on" : "off (no ANTHROPIC_API_KEY)"}; log ${log.path}`);
  for (;;) {
    try {
      const v = await guardian.pass(await readFleet(input, d, jobs));
      if (v) print(v);
    } catch (e) {
      // A failed reading judges nothing; the next poll reads again.
      console.error(`${new Date().toISOString()}  reading failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (has("once")) return;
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
    const verdicts = await replay(rec, log, judgeFromEnv());
    verdicts.forEach(print);
    const freezes = verdicts.filter((v) => v.action === "freeze").length;
    console.log(`${verdicts.length} verdict(s), ${freezes} freeze(s); log ${log.path}`);
    return;
  }
  if (command === "record") {
    const out = flag("out");
    if (!out) throw new Error("usage: lg1-guardian record --out <recording.json> [--deployment <file>]");
    const { input, d, network } = await chain();
    const reading = await readFleet(input, d, jobsFromEnv());
    writeFileSync(out, `${JSON.stringify(toRecording(reading, network, flag("deployment") ?? "deployments record"), null, 2)}\n`);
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
