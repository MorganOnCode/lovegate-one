import { execFile, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { describe, expect, it } from "vitest";

import { VerdictLog } from "../src/log.js";
import { JudgeMeter } from "../src/meter.js";

// Intent: review of the guardian: the judge meter's lock and a fleet's log hold
// across separate processes, and the CLI refuses mainnet and a record for
// another network before it reaches any provider. These run the built CLI
// and modules in dist/ (just test builds first).

const run = promisify(execFile);
const dist = new URL("../dist/", import.meta.url).pathname;
const tmp = () => mkdtempSync(join(tmpdir(), "guardian-proc-"));
/** The guardian's environment with no provider key: nothing private can be chosen. */
const keyless = { PATH: process.env.PATH ?? "", HOME: tmp(), DEVEX_PROVIDER_ENV: "/dev/null" };

describe("separate processes", () => {
  it("make a judge call wait while another live process holds the meter, and go on once it is gone", async () => {
    const file = join(tmp(), "meter.jsonl");
    const holder = spawn(process.execPath, ["--input-type=module", "-e", `import { OwnedLock } from ${JSON.stringify(dist + "lock.js")};
      new OwnedLock(${JSON.stringify(file + ".lock")}).tryTake(); process.stdout.write("held"); setTimeout(() => {}, 60_000);`]);
    await new Promise<void>((done) => holder.stdout.once("data", () => done()));
    const meter = new JudgeMeter(file, () => Date.parse("2026-12-13T10:00:00Z"));
    expect(() => meter.reserve(0.01)).toThrow(/stayed locked/);
    expect(existsSync(file)).toBe(false);
    holder.kill();
    await new Promise((done) => holder.once("exit", done));
    expect(meter.reserve(0.01).ok).toBe(true);
  }, 20_000);

  it("refuse a second writer of one log while the first runs, and allow one after it ends", async () => {
    const path = join(tmp(), "fleet.jsonl");
    const holder = spawn(process.execPath, ["--input-type=module", "-e", `import { VerdictLog } from ${JSON.stringify(dist + "log.js")};
      new VerdictLog(${JSON.stringify(path)}).claim(); process.stdout.write("held"); setTimeout(() => {}, 60_000);`]);
    await new Promise<void>((done) => holder.stdout.once("data", () => done()));
    expect(() => new VerdictLog(path).claim()).toThrow(/another running guardian/);
    holder.kill();
    await new Promise((done) => holder.once("exit", done));
    expect(() => new VerdictLog(path).claim()).not.toThrow();
  });
});

describe("the CLI's network boundary", () => {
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
});
