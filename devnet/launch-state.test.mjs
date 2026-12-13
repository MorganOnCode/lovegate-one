// A test launch must not touch the yaci-cli state the developer already has:
// a devnet test once deleted ~/.yaci-cli/pids/*.pid and replaced
// ~/.yaci-cli/local-clusters/default before its start failed on a taken node
// port. This runs scripts/devnet-launch.sh the way scripts/devnet-test.sh
// does, under a scratch HOME holding such state, with a yaci-devkit on PATH
// that finds yaci-cli's home, cluster folder and node folder as yaci-cli
// 0.12.0 does (environment first, then devkit.properties, resolving
// ${user.home}, the account's home, which the scratch HOME stands for, and
// ${yaci.cli.home}) and acts on them as it does: it force-kills every process
// its pids/*.pid name and deletes those files, and `up` deletes and recreates
// the cluster folder. Then it fails, as that start did. Needs no devnet;
// Linux or macOS.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Physical, as the stand-in's paths are; .devnet-home below it need not
// exist until the launch makes it.
const devnetDir = realpathSync(dirname(fileURLToPath(import.meta.url)));

// The stand-in changes only the yaci-cli home this test seeded
// ($FAKE_SEEDED), and only kills the processes this test started
// ($FAKE_PIDS); anywhere else it only looks. A launcher that regressed to
// the developer's own ~/.yaci-cli fails the assertions without harming it.
// It also writes Yaci Store's and Yano's generated config/application.properties
// into their component folders, as yaci-cli does when it starts them, to
// wherever that file physically is once links are followed, if that is in
// the seeded home or this launch's own home ($FAKE_PRIVATE).
const FAKE_DEVKIT = `#!/bin/sh
prop() {
  sed -n -e "s/^[[:space:]]*$1[[:space:]]*[=:][[:space:]]*//p" "$HOME/.yaci-cli/devkit.properties" 2>/dev/null |
    tail -n 1 | sed -e "s|\\\${user.home}|$FAKE_USER_HOME|g" -e "s|\\\${yaci.cli.home}|$home|g"
}
home=""
home="\${YACI_CLI_HOME:-$(prop 'yaci\\.cli\\.home')}"
home="\${home:-$HOME/.yaci-cli}"
clusters="\${LOCAL_CLUSTER_HOME:-$(prop 'local\\.cluster\\.home')}"
clusters="\${clusters:-$home/local-clusters}"
node="\${CARDANO_NODE_FOLDER:-$(prop 'cardano\\.node\\.folder')}"
node="\${node:-$home/cardano-node}"
store="\${YACI_STORE_FOLDER:-$(prop 'yaci\\.store\\.folder')}"
store="\${store:-$home/components/store}"
yano="\${YANO_FOLDER:-$(prop 'yano\\.folder')}"
yano="\${yano:-$home/components/yano}"
found() { if [ -e "$1" ]; then echo yes; else echo no; fi; }
printf 'home=%s\\nclusters=%s\\nnode=%s\\nstore=%s\\nyano=%s\\nstoreBinary=%s\\nyanoBinary=%s\\nyanoBundled=%s\\n' \\
  "$home" "$clusters" "$node" "$store" "$yano" \\
  "$(found "$store/yaci-store-n2c")" "$(found "$yano/yano")" "$(found "$yano/config/application.yml")" > "$FAKE_DEVKIT_SAW"
ours() { case "$1" in "$FAKE_SEEDED" | "$FAKE_SEEDED"/*) return 0 ;; esac; return 1; }
if ours "$home"; then
  for f in "$home"/pids/*.pid; do
    [ -f "$f" ] || continue
    pid="$(cat "$f")"
    case " $FAKE_PIDS " in *" $pid "*) kill -KILL "$pid" 2>/dev/null ;; esac
    rm -f "$f"
  done
fi
if ours "$clusters"; then
  rm -rf "$clusters/default"
  mkdir -p "$clusters/default"
fi
# The file $1 physically is, every link on its way followed, at most 8 on
# the file itself; nothing when that cannot be told.
physical_file() {
  f=$1 n=0
  while :; do
    d="$(cd -P "$(dirname "$f")" 2>/dev/null && pwd -P)" || return 1
    f="$d/$(basename "$f")"
    [ -L "$f" ] || { printf '%s\n' "$f"; return 0; }
    n=$((n + 1))
    [ "$n" -le 8 ] || return 1
    to="$(readlink "$f")"
    case "$to" in /*) f=$to ;; *) f="$d/$to" ;; esac
  done
}
# Where yaci-cli writes component folder $1's config/application.properties:
# it makes a missing config folder, and cannot make one through a dangling link.
config_target() {
  if [ -e "$1/config" ]; then physical_file "$1/config/application.properties"
  elif [ -L "$1/config" ]; then return 1
  else d="$(cd -P "$1" 2>/dev/null && pwd -P)" && printf '%s\n' "$d/config/application.properties"
  fi
}
inside() { case "$1" in "$2"/*) return 0 ;; esac; return 1; }
for c in store yano; do
  if [ "$c" = store ]; then folder=$store; else folder=$yano; fi
  file="$(config_target "$folder")" || file=""
  echo "\${c}Config=\${file:-unresolved}" >> "$FAKE_DEVKIT_SAW"
  [ -n "$file" ] || continue
  if inside "$file" "$FAKE_SEEDED_PHYSICAL" || inside "$file" "$FAKE_PRIVATE"; then
    mkdir -p "$(dirname "$file")"
    echo "store.cardano.n2c-node-socket-path=$clusters/default/node/node.sock" > "$file"
  fi
done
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

// A yaci-cli home with a default cluster, the four PID files a running
// devnet leaves, each naming a live process, and the downloaded Yaci Store
// and Yano with the config yaci-cli generated for that cluster.
function seedYaciHome(yaciHome, { downloaded = true } = {}) {
  const cluster = join(yaciHome, "local-clusters", "default");
  mkdirSync(join(cluster, "node"), { recursive: true });
  writeFileSync(join(cluster, "node", "configuration.yaml"), "existing cluster\n");
  const hostConfig = `store.cardano.n2c-node-socket-path=${join(cluster, "node", "node.sock")}\n`;
  const store = join(yaciHome, "components", "store");
  if (!downloaded) mkdirSync(store, { recursive: true });
  else seedDownloads(store, hostConfig);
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

// Yaci Store and Yano as yaci-cli downloads them, beside the config it
// generated for the existing cluster when it last started them.
function seedDownloads(store, hostConfig) {
  mkdirSync(join(store, "config"), { recursive: true });
  writeFileSync(join(store, "yaci-store-n2c"), "downloaded executable\n");
  writeFileSync(join(store, "config", "application.properties"), hostConfig);
  const yano = join(dirname(store), "yano");
  mkdirSync(join(yano, "config"), { recursive: true });
  writeFileSync(join(yano, "yano"), "downloaded executable\n");
  writeFileSync(join(yano, "config", "application.yml"), "bundled config\n");
  writeFileSync(join(yano, "config", "application.properties"), hostConfig);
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
// The launch sees only this environment, never the developer's own yaci-cli
// or Spring settings.
async function launchAndStop({ root, bin, home }, seeded, running, env = {}) {
  const id = randomBytes(16).toString("hex");
  const saw = join(root, "saw");
  const child = spawn("sh", ["scripts/devnet-launch.sh", id], {
    cwd: devnetDir,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      HOME: home,
      PATH: `${bin}:${process.env.PATH}`,
      FAKE_DEVKIT_SAW: saw,
      // yaci-cli's user.home comes from the account, not HOME, which the
      // launch changes for the wrapper.
      FAKE_USER_HOME: home,
      FAKE_SEEDED: seeded,
      FAKE_SEEDED_PHYSICAL: realpathSync(seeded),
      FAKE_PRIVATE: join(devnetDir, ".devnet-home", id),
      FAKE_PIDS: Object.values(running).join(" "),
      ...env,
    },
  });
  let output = "";
  child.stdout.on("data", (d) => (output += d));
  child.stderr.on("data", (d) => (output += d));
  const code = await new Promise((done) => child.on("close", done));
  const clusterWhileRecorded = existsSync(`/tmp/yaci-devnet-${id}`);
  const stop = spawnSync("sh", ["scripts/devnet-stop.sh", id], { cwd: devnetDir, encoding: "utf8" });
  // As devnet-test.sh's teardown does once a launch is stopped or refused.
  rmSync(join(devnetDir, ".devnet-launches", `${id}.refused`), { force: true });
  const sawText = existsSync(saw) ? readFileSync(saw, "utf8") : "";
  return {
    id,
    code,
    output,
    clusterWhileRecorded,
    stop,
    ownHome: join(devnetDir, ".devnet-home", id, ".yaci-cli"),
    saw: Object.fromEntries(sawText.trim().split("\n").filter(Boolean).map((l) => l.split(/=(.*)/s).slice(0, 2))),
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

function assertLeftNothing(r) {
  assert.equal(r.stop.status, 0, r.stop.stdout + r.stop.stderr);
  assert.ok(!existsSync(`/tmp/yaci-devnet-${r.id}`), "the launch's cluster folder is left behind");
  assert.ok(!existsSync(join(devnetDir, ".devnet-home", r.id)), "the launch's yaci-cli home is left behind");
  assert.ok(!existsSync(join(devnetDir, ".devnet-launches", r.id)), "the launch's record is left behind");
}

// Yaci Store and Yano run from folders of the launch's own, which still
// reach the user's downloads.
// and write their generated config there; with downloads, they still reach
// the user's executables and Yano's bundled config.
function assertOwnComponents(r, { downloaded = true } = {}) {
  assert.equal(r.saw.store, join(r.ownHome, "components", "store"));
  assert.equal(r.saw.yano, join(r.ownHome, "components", "yano"));
  for (const c of ["store", "yano"]) {
    assert.equal(r.saw[`${c}Config`], join(r.ownHome, "components", c, "config", "application.properties"));
  }
  const reached = downloaded ? "yes" : "no";
  assert.equal(r.saw.storeBinary, reached);
  assert.equal(r.saw.yanoBinary, reached);
  assert.equal(r.saw.yanoBundled, reached);
}

function setUp(t, yaciHomeOf, seeding) {
  const s = scratch();
  const yaciHome = yaciHomeOf(s);
  const running = seedYaciHome(yaciHome, seeding);
  t.after(() => {
    for (const pid of Object.values(running)) if (alive(pid)) process.kill(pid, "SIGKILL");
    rmSync(s.root, { recursive: true, force: true });
  });
  return { s, yaciHome, running, before: snapshot(yaciHome) };
}

function assertUntouched({ yaciHome, running, before }) {
  assert.deepEqual(snapshot(yaciHome), before);
  for (const [name, pid] of Object.entries(running)) assert.ok(alive(pid), `${name} (${pid}) was killed`);
}

test("a test launch whose start fails leaves the user's cluster, PID files and their processes alone", async (t) => {
  const f = setUp(t, (s) => join(s.home, ".yaci-cli"));

  const r = await launchAndStop(f.s, f.yaciHome, f.running);

  assert.equal(r.code, 1, r.output);
  assert.match(r.output, /Node Port 3001 is not available/);
  assertUntouched(f);
  assert.equal(r.saw.home, r.ownHome);
  assert.equal(r.saw.clusters, `/tmp/yaci-devnet-${r.id}`);
  assert.equal(r.saw.node, join(f.yaciHome, "cardano-node"));
  assertOwnComponents(r);
  assert.ok(r.clusterWhileRecorded, "the launch made no cluster folder of its own");
  assertLeftNothing(r);
});

test("a yaci-cli home and cluster folder named in devkit.properties, escapes and placeholders included, are left alone too, and still give the downloads", async (t) => {
  // The folder name has a space and a character outside the BMP, written as
  // Java's escapes; the node folder comes from an environment variable whose
  // default holds a placeholder of its own.
  const f = setUp(t, (s) => join(s.home, "yaci elsewhere \u{1F600}"));
  mkdirSync(join(f.s.home, ".yaci-cli"), { recursive: true });
  writeFileSync(
    join(f.s.home, ".yaci-cli", "devkit.properties"),
    "yaci.cli.home=${user.home}/yaci\\ elsewhere\\ \\ud83d\\ude00\n" +
      "local.cluster.home : ${yaci.cli.home}/local-clusters\n" +
      "cardano.node.folder=${NODE_CACHE:${yaci.cli.home}/unused}\n",
  );

  const r = await launchAndStop(f.s, f.yaciHome, f.running, { NODE_CACHE: join(f.yaciHome, "cardano-node") });

  assert.equal(r.code, 1, r.output);
  assertUntouched(f);
  assert.equal(r.saw.home, r.ownHome);
  assert.equal(r.saw.clusters, `/tmp/yaci-devnet-${r.id}`);
  assert.equal(r.saw.node, join(f.yaciHome, "cardano-node"));
  assertOwnComponents(r);
  assertLeftNothing(r);
});

test("a test launch refuses before yaci-cli starts when SPRING_APPLICATION_JSON could point it at the user's state", async (t) => {
  const f = setUp(t, (s) => join(s.home, ".yaci-cli"));
  const json = JSON.stringify({ "local.cluster.home": join(f.yaciHome, "local-clusters"), "yaci.cli.home": f.yaciHome });

  const r = await launchAndStop(f.s, f.yaciHome, f.running, { SPRING_APPLICATION_JSON: json });

  assert.equal(r.code, 1, r.output);
  assert.match(r.output, /SPRING_APPLICATION_JSON is set/);
  assert.deepEqual(r.saw, {}, "yaci-devkit ran");
  assertUntouched(f);
  assertLeftNothing(r);
});

test("a test launch refuses before yaci-cli starts when YACI_NODE_PORT is more than a port number", async (t) => {
  const f = setUp(t, (s) => join(s.home, ".yaci-cli"));

  const r = await launchAndStop(f.s, f.yaciHome, f.running, { YACI_NODE_PORT: `3002 --yaci.cli.home=${f.yaciHome}` });

  assert.equal(r.code, 1, r.output);
  assert.match(r.output, /YACI_NODE_PORT must be a port number/);
  assert.deepEqual(r.saw, {}, "yaci-devkit ran");
  assertUntouched(f);
  assertLeftNothing(r);
});

test("with nothing downloaded yet, Yaci Store's and Yano's generated config stays out of the user's folder", async (t) => {
  const f = setUp(t, (s) => join(s.home, ".yaci-cli"), { downloaded: false });

  const r = await launchAndStop(f.s, f.yaciHome, f.running);

  assert.equal(r.code, 1, r.output);
  assertUntouched(f);
  assertOwnComponents(r, { downloaded: false });
  assert.deepEqual(readdirSync(join(f.yaciHome, "components")), ["store"]);
  assert.deepEqual(readdirSync(join(f.yaciHome, "components", "store")), []);
  assertLeftNothing(r);
});
