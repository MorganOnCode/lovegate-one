import { execFile, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { describe, expect, it, onTestFinished } from "vitest";

import { VerdictLog } from "../src/log.js";

// Intent: review of the guardian: the judge meter and a fleet's log hold
// across separate processes, and the CLI refuses mainnet, a record for
// another network and a judge start time that is not a time before it
// reaches any provider or the judge. These run the built CLI
// and modules in dist/ (just test builds first).

const run = promisify(execFile);
/** The built modules: a URL for ESM imports, a file path for running and linking. */
const distUrl = new URL("../dist/", import.meta.url);
const moduleHref = (name: string) => JSON.stringify(new URL(name, distUrl).href);
/** The package's declared executable, as package.json's bin names it. */
const bin = fileURLToPath(new URL(JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf-8")).bin["lg1-guardian"], new URL("../", import.meta.url)));
const tmp = () => mkdtempSync(join(tmpdir(), "guardian-proc-"));
/** The guardian's environment with no provider key: nothing private can be chosen. */
const keyless = { PATH: process.env.PATH ?? "", HOME: tmp(), DEVEX_PROVIDER_ENV: "/dev/null" };

describe("separate processes", () => {
  // Evidence across real processes; the in-process meter test owns the race itself.
  it("grant one judge call when four processes reserve within moments of each other", async () => {
    const file = join(tmp(), "meter.jsonl");
    const one = () =>
      run(process.execPath, ["--input-type=module", "-e", `import { JudgeMeter } from ${moduleHref("meter.js")};
        process.stdout.write(JSON.stringify(new JudgeMeter(${JSON.stringify(file)}).reserve(0.01)));`]).then((r) => JSON.parse(r.stdout) as { ok: boolean; kind?: string });
    const answers = await Promise.all([one(), one(), one(), one()]);
    // Within 30 s of each other, the ledger's order lets exactly one through.
    expect(answers.filter((a) => a.ok)).toHaveLength(1);
    expect(answers.filter((a) => !a.ok).map((a) => a.kind)).toEqual(["gap", "gap", "gap"]);
  }, 20_000);

  /**
   * A separate node process that claims the log, says "waiting" if it finds
   * the log held, then "held", and holds it until killed; told "write" it
   * appends a line, told "release" it releases.
   */
  const holderOf = (path: string, cwd?: string) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", `import { VerdictLog } from ${moduleHref("log.js")};
      const log = new VerdictLog(${JSON.stringify(path)});
      try { await log.claim(() => process.stdout.write("waiting\\n")); process.stdout.write("held\\n"); } catch (e) { process.stdout.write("refused\\n"); process.exit(0); }
      process.stdin.on("data", (d) => {
        if (String(d).includes("write")) { log.append({ type: "baseline", at: "2026-12-13T00:00:00.000Z", summary: "written by the holder", spends: [] }); process.stdout.write("wrote\\n"); }
        else { log.release(); process.stdout.write("released\\n"); }
      });
      setInterval(() => {}, 60_000);`], { cwd });
    // Killed whatever the test's outcome, so a failing check leaves no process behind.
    onTestFinished(() => void child.kill("SIGKILL"));
    const said = (word: string) =>
      new Promise<void>((done, fail) => {
        let text = "";
        child.stdout.on("data", (d: Buffer) => (text += d.toString()).includes(word) && done());
        child.once("exit", (code) => fail(new Error(`the holder exited with ${code} before saying ${word}: ${text}`)));
      });
    /** The holder's answer to its claim: held or refused, past any "waiting". */
    const first = new Promise<string>((done) => {
      let text = "";
      child.stdout.on("data", (d: Buffer) => {
        text += d.toString();
        const answer = text.split("\n").find((l) => l === "held" || l === "refused");
        if (answer) done(answer);
      });
    });
    return { child, said, first };
  };

  it("refuse a second writer of one log, by any path to it, while the first runs, and allow one after it is killed", async () => {
    const dir = tmp();
    const path = join(dir, "fleet.jsonl");
    const holder = holderOf(path);
    await holder.said("held");
    await expect(new VerdictLog(path).claim()).rejects.toThrow(/another running guardian/);
    // Another spelling of the same file meets the same lock.
    symlinkSync(path, join(dir, "alias.jsonl"));
    await expect(new VerdictLog(join(dir, "sub", "..", "alias.jsonl")).claim()).rejects.toThrow(/another running guardian/);
    // Killed outright, with no chance to clean up: the system drops its lock and
    // the next guardian starts at once, with nothing for a person to remove.
    holder.child.kill("SIGKILL");
    await new Promise((done) => holder.child.once("exit", done));
    const next = new VerdictLog(path);
    await expect(next.claim()).resolves.toBeUndefined();
    next.release();
  }, 30_000);

  // The lock lives on the guardian's own descriptor: the helper that took it has exited by
  // the time "held" is read, and a path replaced afterwards does not move the lock or the writes.
  it("keep the log locked after the helper exits, and keep writing to the locked file when its path is replaced", async () => {
    const dir = tmp();
    const path = join(dir, "fleet.jsonl");
    const holder = holderOf(path);
    await holder.said("held");
    renameSync(path, join(dir, "moved.jsonl"));
    writeFileSync(path, "");
    holder.child.stdin.write("write\n");
    await holder.said("wrote");
    expect(readFileSync(join(dir, "moved.jsonl"), "utf-8")).toContain("written by the holder");
    expect(readFileSync(path, "utf-8")).toBe("");
    await expect(new VerdictLog(join(dir, "moved.jsonl")).claim()).rejects.toThrow(/another running guardian/);
  }, 30_000);

  it("lock a log whose name starts with a dash like any other", async () => {
    const dir = tmp();
    const holder = holderOf("-e.jsonl", dir);
    await holder.said("held");
    await expect(new VerdictLog(join(dir, "-e.jsonl")).claim()).rejects.toThrow(/another running guardian/);
  }, 30_000);

  it("give the log to exactly one of four guardians starting at once, and hand it to a waiting one on release", async () => {
    const path = join(tmp(), "fleet.jsonl");
    const four = [holderOf(path), holderOf(path), holderOf(path), holderOf(path)];
    const answers = await Promise.all(four.map((h) => h.first));
    expect(answers.filter((a) => a === "held")).toHaveLength(1);
    expect(answers.filter((a) => a === "refused")).toHaveLength(3);
    // A contender that finds the log held waits; once the holder releases, it gets the lock.
    const owner = four[answers.indexOf("held")];
    const contender = holderOf(path);
    await contender.said("waiting");
    owner.child.stdin.write("release\n");
    await owner.said("released");
    expect(await contender.first).toBe("held");
  }, 30_000);
});

// Each CLI run loads the off-chain package and the Claude SDK: over a second
// each even on an idle machine, so these get a process-sized time limit.
describe("the CLI's network boundary", { timeout: 30_000 }, () => {
  // Intent: review of the guardian: the command runs when started the way an
  // installed package starts it, through its bin link, from a folder whose
  // name has spaces, never exiting 0 having done nothing.
  it("runs the command through a bin link in a folder with spaces", async () => {
    const dir = join(tmp(), "node modules with spaces", ".bin");
    mkdirSync(dir, { recursive: true });
    symlinkSync(bin, join(dir, "lg1-guardian"));
    const r = await run(process.execPath, [join(dir, "lg1-guardian"), "watch", "--once"], { cwd: tmp(), env: { ...keyless, CARDANO_NETWORK: "mainnet" } }).catch((e) => e);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("test networks only");
  });

  it("refuses mainnet before making a provider", async () => {
    for (const cmd of [["watch", "--once"], ["record", "--out", join(tmp(), "x.json")]]) {
      const r = await run(process.execPath, [bin, ...cmd], { cwd: tmp(), env: { ...keyless, CARDANO_NETWORK: "mainnet" } }).catch((e) => e);
      expect(r.code).toBe(1);
      expect(r.stderr).toContain("test networks only");
    }
  });

  it("refuses a deployment record for another network", async () => {
    const record = join(tmp(), "preprod.json");
    writeFileSync(record, readFileSync(new URL("../../deployments/preprod.json", import.meta.url), "utf-8"));
    const r = await run(process.execPath, [bin, "watch", "--once", "--deployment", record], { cwd: tmp(), env: { ...keyless, CARDANO_NETWORK: "preview" } }).catch((e) => e);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("is a preprod record, but the connection is preview");
  });

  // Intent: review of the guardian: a provider that cannot be reached is a
  // failed reading in the log, and its address never reaches the screen or log.
  it("logs an unreachable provider as a failed reading and exits 1", async () => {
    const dir = tmp();
    const record = join(dir, "devnet.json");
    const d = JSON.parse(readFileSync(new URL("../../deployments/preprod.json", import.meta.url), "utf-8"));
    writeFileSync(record, JSON.stringify({ ...d, network: "devnet" }));
    const log = join(dir, "v.jsonl");
    // Port 9 on the loopback interface: nothing listens, so the connection is refused.
    const r = await run(process.execPath, [bin, "watch", "--once", "--deployment", record, "--log", log], { cwd: dir, env: { ...keyless, INDEXER_URL: "http://127.0.0.1:9" } }).catch((e) => e);
    expect(r.code).toBe(1);
    const lines = readFileSync(log, "utf-8").trim().split("\n").map((l) => JSON.parse(l));
    expect(lines.map((l) => l.type)).toEqual(["start", "coverage"]);
    expect(lines[1].error).toMatch(/^reading the fleet failed \(/);
    expect(lines[0].source).toBe("devnet via a local devnet");
    expect(`${r.stdout}${r.stderr}${readFileSync(log, "utf-8")}`).not.toContain("127.0.0.1");
  });

  // Intent: review of the guardian: a malformed vault entry in the record
  // does not stop the watch from starting, and a one-shot watch reports failure.
  it("starts on a record with a null vault entry and exits 1 when it cannot read the fleet", async () => {
    const dir = tmp();
    const record = join(dir, "devnet.json");
    const d = JSON.parse(readFileSync(new URL("../../deployments/preprod.json", import.meta.url), "utf-8"));
    writeFileSync(record, JSON.stringify({ ...d, network: "devnet", vaults: [null, ...d.vaults] }));
    const log = join(dir, "v.jsonl");
    const r = await run(process.execPath, [bin, "watch", "--once", "--deployment", record, "--log", log], { cwd: dir, env: { ...keyless, INDEXER_URL: "http://127.0.0.1:9" } }).catch((e) => e);
    expect(r.code).toBe(1);
    const start = JSON.parse(readFileSync(log, "utf-8").split("\n")[0]);
    expect(start.vaults).toEqual(["agent-1", "agent-2", "entry 1"]);
  });

  it("refuses replay with a judge start time that is not a time", async () => {
    const fixture = fileURLToPath(new URL("./fixtures/preprod-live.json", import.meta.url));
    for (const bad of [[], ["yesterday"]]) {
      const r = await run(process.execPath, [bin, "replay", fixture, "--log", join(tmp(), "v.jsonl"), "--judge-from", ...bad], { cwd: tmp(), env: keyless }).catch((e) => e);
      expect(r.code).toBe(1);
      expect(r.stderr).toContain("--judge-from needs a time");
    }
  });
});
