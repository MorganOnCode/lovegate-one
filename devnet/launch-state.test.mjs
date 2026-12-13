// A test launch must not touch the yaci-cli state the developer already has:
// a devnet test once deleted ~/.yaci-cli/pids/*.pid and replaced
// ~/.yaci-cli/local-clusters/default before its start failed on a taken node
// port. This runs scripts/devnet-launch.sh the way scripts/devnet-test.sh
// does, under a scratch HOME holding such state, with a yaci-devkit on PATH
// that acts on yaci-cli's home as yaci-cli 0.12.0 does (it force-kills every
// process its pids/*.pid name and deletes those files; `up` deletes and
// recreates the cluster folder) and then fails, as that start did.
// Needs no devnet; Linux or macOS.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const devnetDir = dirname(fileURLToPath(import.meta.url));

// What yaci-cli 0.12.0 does to its home before it notices a taken node port
// (ProcessUtil.killRunningProcesses and deletePidFile, ClusterService's
// create-node --overwrite), with every path from the properties it reads.
const FAKE_DEVKIT = `#!/bin/sh
home="\${YACI_CLI_HOME:-$HOME/.yaci-cli}"
clusters="\${LOCAL_CLUSTER_HOME:-$home/local-clusters}"
printf 'YACI_CLI_HOME=%s\\nLOCAL_CLUSTER_HOME=%s\\nCARDANO_NODE_FOLDER=%s\\nYACI_STORE_FOLDER=%s\\n' \\
  "$YACI_CLI_HOME" "$LOCAL_CLUSTER_HOME" "$CARDANO_NODE_FOLDER" "$YACI_STORE_FOLDER" > "$FAKE_DEVKIT_SAW"
for f in "$home"/pids/*.pid; do
  [ -f "$f" ] || continue
  kill -KILL "$(cat "$f")" 2>/dev/null
  rm -f "$f"
done
rm -rf "$clusters/default"
mkdir -p "$clusters/default"
echo "Node Port 3001 is not available."
exit 1
`;

function scratch() {
  const root = mkdtempSync(join(tmpdir(), "launch-state-"));
  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "yaci-devkit"), FAKE_DEVKIT);
  chmodSync(join(bin, "yaci-devkit"), 0o755);
  return { root, bin, home: join(root, "home") };
}

// A yaci-cli home with a default cluster and the four PID files a running
// devnet leaves, each naming a live process.
function seedYaciHome(yaciHome) {
  const cluster = join(yaciHome, "local-clusters", "default");
  mkdirSync(join(cluster, "node"), { recursive: true });
  writeFileSync(join(cluster, "node", "configuration.yaml"), "existing cluster\n");
  mkdirSync(join(yaciHome, "pids"));
  const running = {};
  for (const name of ["node", "submit-api", "ogmios", "yaci-store"]) {
    const child = spawn("sleep", ["600"], { stdio: "ignore", detached: true });
    child.unref();
    running[name] = child.pid;
    writeFileSync(join(yaciHome, "pids", `${name}.pid`), String(child.pid));
  }
  return running;
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// Runs a test launch to its end, as devnet-test.sh does: leading a process
// group of its own, under an id it chose; then stops it as teardown does.
async function launchAndStop({ root, bin, home }, env = {}) {
  const id = randomBytes(16).toString("hex");
  const saw = join(root, "saw");
  const child = spawn("sh", ["scripts/devnet-launch.sh", id], {
    cwd: devnetDir,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}`, FAKE_DEVKIT_SAW: saw, ...env },
  });
  let output = "";
  child.stdout.on("data", (d) => (output += d));
  child.stderr.on("data", (d) => (output += d));
  const code = await new Promise((done) => child.on("close", done));
  const clusterWhileRecorded = existsSync(`/tmp/yaci-devnet-${id}`);
  const stop = spawnSync("sh", ["scripts/devnet-stop.sh", id], { cwd: devnetDir, encoding: "utf8" });
  return {
    id,
    code,
    output,
    clusterWhileRecorded,
    stop,
    saw: Object.fromEntries(readFileSync(saw, "utf8").trim().split("\n").map((l) => l.split(/=(.*)/s).slice(0, 2))),
  };
}

function snapshot(yaciHome) {
  const files = {};
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else files[path.slice(yaciHome.length + 1)] = readFileSync(path, "utf8");
    }
  };
  walk(yaciHome);
  return files;
}

test("a test launch whose start fails leaves the user's cluster, PID files and their processes alone", async (t) => {
  const s = scratch();
  const yaciHome = join(s.home, ".yaci-cli");
  const running = seedYaciHome(yaciHome);
  t.after(() => {
    for (const pid of Object.values(running)) if (alive(pid)) process.kill(pid, "SIGKILL");
    rmSync(s.root, { recursive: true, force: true });
  });
  const before = snapshot(yaciHome);

  const r = await launchAndStop(s);

  assert.equal(r.code, 1, r.output);
  assert.match(r.output, /Node Port 3001 is not available/);
  assert.deepEqual(snapshot(yaciHome), before);
  for (const [name, pid] of Object.entries(running)) assert.ok(alive(pid), `${name} (${pid}) was killed`);
  assert.equal(r.saw.YACI_CLI_HOME, join(devnetDir, ".devnet-home", r.id, ".yaci-cli"));
  assert.equal(r.saw.LOCAL_CLUSTER_HOME, `/tmp/yaci-devnet-${r.id}`);
  assert.equal(r.saw.CARDANO_NODE_FOLDER, join(yaciHome, "cardano-node"));
  assert.ok(r.clusterWhileRecorded, "the launch made no cluster folder of its own");
  assert.equal(r.stop.status, 0, r.stop.stdout + r.stop.stderr);
  assert.ok(!existsSync(`/tmp/yaci-devnet-${r.id}`), "the launch's cluster folder is left behind");
  assert.ok(!existsSync(join(devnetDir, ".devnet-home", r.id)), "the launch's yaci-cli home is left behind");
  assert.ok(!existsSync(join(devnetDir, ".devnet-launches", r.id)), "the launch's record is left behind");
});

test("a yaci-cli home and cluster folder named in devkit.properties are left alone too, and still give the downloads", async (t) => {
  const s = scratch();
  const elsewhere = join(s.root, "yaci-elsewhere");
  const running = seedYaciHome(elsewhere);
  mkdirSync(join(s.home, ".yaci-cli"), { recursive: true });
  writeFileSync(
    join(s.home, ".yaci-cli", "devkit.properties"),
    `yaci.cli.home=${elsewhere}\nlocal.cluster.home : ${join(elsewhere, "local-clusters")}\n`,
  );
  t.after(() => {
    for (const pid of Object.values(running)) if (alive(pid)) process.kill(pid, "SIGKILL");
    rmSync(s.root, { recursive: true, force: true });
  });
  const before = snapshot(elsewhere);

  const r = await launchAndStop(s, { YACI_STORE_FOLDER: join(s.root, "store") });

  assert.equal(r.code, 1, r.output);
  assert.deepEqual(snapshot(elsewhere), before);
  for (const [name, pid] of Object.entries(running)) assert.ok(alive(pid), `${name} (${pid}) was killed`);
  assert.equal(r.saw.LOCAL_CLUSTER_HOME, `/tmp/yaci-devnet-${r.id}`);
  assert.equal(r.saw.CARDANO_NODE_FOLDER, join(elsewhere, "cardano-node"));
  assert.equal(r.saw.YACI_STORE_FOLDER, join(s.root, "store"), "the caller's own folder was replaced");
  assert.equal(r.stop.status, 0, r.stop.stdout + r.stop.stderr);
  assert.ok(!existsSync(`/tmp/yaci-devnet-${r.id}`));
});
