import { execFile, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { describe, expect, it } from "vitest";

import { VerdictLog } from "../src/log.js";

// Intent: review of the guardian: the judge meter and a fleet's log hold
// across separate processes, and the CLI refuses mainnet, a record for
// another network and a judge start time that is not a time before it
// reaches any provider or the judge. These run the built CLI
// and modules in dist/ (just test builds first).

const run = promisify(execFile);
const dist = new URL("../dist/", import.meta.url).pathname;
const tmp = () => mkdtempSync(join(tmpdir(), "guardian-proc-"));
/** The guardian's environment with no provider key: nothing private can be chosen. */
const keyless = { PATH: process.env.PATH ?? "", HOME: tmp(), DEVEX_PROVIDER_ENV: "/dev/null" };

describe("separate processes", () => {
  // Evidence across real processes; the in-process meter test owns the race itself.
  it("grant one judge call when four processes reserve within moments of each other", async () => {
    const file = join(tmp(), "meter.jsonl");
    const one = () =>
      run(process.execPath, ["--input-type=module", "-e", `import { JudgeMeter } from ${JSON.stringify(dist + "meter.js")};
        process.stdout.write(JSON.stringify(new JudgeMeter(${JSON.stringify(file)}).reserve(0.01)));`]).then((r) => JSON.parse(r.stdout) as { ok: boolean; kind?: string });
    const answers = await Promise.all([one(), one(), one(), one()]);
    // Within 30 s of each other, the ledger's order lets exactly one through.
    expect(answers.filter((a) => a.ok)).toHaveLength(1);
    expect(answers.filter((a) => !a.ok).map((a) => a.kind)).toEqual(["gap", "gap", "gap"]);
  }, 20_000);

  it("refuse a second writer of one log while the first runs, and allow one after it is killed", async () => {
    const path = join(tmp(), "fleet.jsonl");
    const holder = spawn(process.execPath, ["--input-type=module", "-e", `import { VerdictLog } from ${JSON.stringify(dist + "log.js")};
      await new VerdictLog(${JSON.stringify(path)}).claim(); process.stdout.write("held"); setInterval(() => {}, 60_000);`]);
    await new Promise<void>((done) => holder.stdout.once("data", () => done()));
    await expect(new VerdictLog(path).claim()).rejects.toThrow(/another running guardian/);
    // Killed outright, with no chance to clean up: the system frees the lock.
    holder.kill("SIGKILL");
    await new Promise((done) => holder.once("exit", done));
    const next = new VerdictLog(path);
    await expect(next.claim()).resolves.toBeUndefined();
    next.release();
  });
});

// Each CLI run loads the off-chain package and the Claude SDK: over a second
// each even on an idle machine, so these get a process-sized time limit.
describe("the CLI's network boundary", { timeout: 30_000 }, () => {
  it("refuses mainnet before making a provider", async () => {
    for (const cmd of [["watch", "--once"], ["record", "--out", join(tmp(), "x.json")]]) {
      const r = await run(process.execPath, [dist + "main.js", ...cmd], { cwd: tmp(), env: { ...keyless, CARDANO_NETWORK: "mainnet" } }).catch((e) => e);
      expect(r.code).toBe(1);
      expect(r.stderr).toContain("test networks only");
    }
  });

  it("refuses a deployment record for another network", async () => {
    const record = join(tmp(), "preprod.json");
    writeFileSync(record, readFileSync(new URL("../../deployments/preprod.json", import.meta.url), "utf-8"));
    const r = await run(process.execPath, [dist + "main.js", "watch", "--once", "--deployment", record], { cwd: tmp(), env: { ...keyless, CARDANO_NETWORK: "preview" } }).catch((e) => e);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("is a preprod record, but the connection is preview");
  });

  it("refuses replay with a judge start time that is not a time", async () => {
    const fixture = new URL("./fixtures/preprod-live.json", import.meta.url).pathname;
    for (const bad of [[], ["yesterday"]]) {
      const r = await run(process.execPath, [dist + "main.js", "replay", fixture, "--log", join(tmp(), "v.jsonl"), "--judge-from", ...bad], { cwd: tmp(), env: keyless }).catch((e) => e);
      expect(r.code).toBe(1);
      expect(r.stderr).toContain("--judge-from needs a time");
    }
  });
});
