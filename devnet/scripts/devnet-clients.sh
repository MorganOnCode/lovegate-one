# The clients of scripts/devnet-test.sh: its request proxy, readiness probe,
# smoke test and component suites, run against the launch it recorded.
#
#   sh scripts/devnet-clients.sh LAUNCH_ID LAUNCH_PGID LAUNCH_STARTED TEST_PID
#
# devnet-test.sh, process TEST_PID, starts this as its own child leading a
# process group of its own, so the group holds this test's clients and whatever they
# start, and nothing of the caller's (such as a `tee` reading the test's
# output); the request proxy's lifetime follows this group (see below).
# devnet-test.sh tears the devnet down after this exits, and signals this
# group if it is interrupted first.
set -eu

. scripts/proc-start.sh
[ "$#" -eq 4 ] || { echo "✗ usage: devnet-clients.sh LAUNCH_ID LAUNCH_PGID LAUNCH_STARTED TEST_PID"; exit 1; }
LAUNCH_ID=$1
LAUNCH_PGID=$2
LAUNCH_STARTED=$3
# Checked by devnet-test.sh before the launch.
READY_TIMEOUT="${DEVNET_READY_TIMEOUT:-150}"
own="$(group_start $$)"
[ "${own%% *}" = "$$" ] && [ "$PPID" = "$4" ] ||
  { echo "✗ The devnet test's clients did not get a process group of their own."; exit 1; }
# devnet-test.sh, if interrupted before this group exists, cannot signal it
# and leaves this marker instead (see teardown there).
[ ! -e ".devnet-home/$LAUNCH_ID/devnet-clients-cancel" ] ||
  { echo "The devnet test was interrupted before its clients started."; exit 1; }

# Every request of the readiness probe, the smoke test and the suites goes
# through devnet-owner.mjs --proxy, which forwards a connection only after
# naming this launch as the server of its upstream connection, so no request
# reaches another server, even briefly. This script holds the write end of
# the CLIENTS FIFO on descriptor 8, which every process it starts inherits;
# the proxy, and a keeper of its two ports, run while any process holding it,
# or any other process in this script's process group, remains (see remain in
# devnet-owner.mjs), even if the proxy stops forwarding or is killed, so the
# ports stay this test's while any client may still use them. The proxy
# itself does not hold it. Once both ports are reserved, it replaces
# PROXY_STATE whole with "forwarding API ADMIN", read here once.
# Both files are in the launch's own folder, which devnet-stop.sh removes
# before the launch's record, so a clean interrupted in between keeps the
# record and the next one removes them; once the folder is gone, a proxy
# still running cannot write its state file again.
PROXY_STATE=".devnet-home/$LAUNCH_ID/devnet-proxy"
CLIENTS=".devnet-home/$LAUNCH_ID/devnet-clients"
mkfifo "$CLIENTS" || { echo "✗ Could not create the devnet request proxy's FIFO."; exit 1; }
exec 8<> "$CLIENTS"
node scripts/devnet-owner.mjs --proxy "$LAUNCH_PGID" "$LAUNCH_STARTED" "$PROXY_STATE" "$CLIENTS" 8>&- &
PROXY_PID=$!
PROXY_STARTED="$(start_of "$PROXY_PID")"
[ -n "$PROXY_STARTED" ] || { echo "✗ The devnet request proxy did not start."; exit 1; }
waited=0
until [ -s "$PROXY_STATE" ]; do
  [ "$waited" -lt 100 ] || { echo "✗ The devnet request proxy did not start within 10s."; exit 1; }
  sleep 0.1
  waited=$((waited + 1))
done
read -r PROXY_SAYS PROXY_API PROXY_ADMIN < "$PROXY_STATE" || PROXY_SAYS=""
[ "$PROXY_SAYS" = forwarding ] && [ "$PROXY_API" != "$PROXY_ADMIN" ] ||
  { echo "✗ The devnet request proxy reported no valid ports."; exit 1; }
for port in "$PROXY_API" "$PROXY_ADMIN"; do
  case "$port" in
    '' | 0* | *[!0-9]*) echo "✗ The devnet request proxy reported no valid ports."; exit 1 ;;
  esac
  [ "${#port}" -le 5 ] && [ "$port" -le 65535 ] || { echo "✗ The devnet request proxy reported no valid ports."; exit 1; }
done
API_URL="http://127.0.0.1:$PROXY_API/api/v1/"
ADMIN_URL="http://127.0.0.1:$PROXY_ADMIN"

# The proxy still runs, listening on the ports above and forwarding to them
# in that order, and this launch, and only it, serves the devnet's ports on
# 127.0.0.1 (exit 0); 3 while it does not yet; 1 with the reason otherwise.
# A proxy that has exited, or a state file that does not read exactly as
# forwarding to these ports, fails it.
owner_check() { node scripts/devnet-owner.mjs "$LAUNCH_PGID" "$LAUNCH_STARTED" --via "$PROXY_STATE" "$PROXY_API" "$PROXY_ADMIN" "$PROXY_PID" "$PROXY_STARTED"; }

echo "Waiting for the devnet node, indexer and faucet (up to ${READY_TIMEOUT}s) ..."
# Nothing is sent until scripts/devnet-owner.mjs finds this launch serving
# both ports; it is asked again before every request round. The URLs, the
# wait in seconds and owner_check's arguments are passed as data, not code.
# Exit 75 means the node forged blocks while the indexer stalled: it kept
# answering the same height, short of the node's first tip, for 15 s (see
# STALL_MS). Yaci Store can wedge at start-up, its first local query
# unanswered until the node's 97 s keep-alive timeout, and its block sync then
# stays at height -1 or barely past it. devnet-test.sh then starts a fresh
# devnet (see STALLED below). An indexer that is slow but still moving fails
# as before.
ready=0
node -e "
const { spawnSync } = require('node:child_process');
const [apiUrl, adminBase, readySeconds, ...ownerArgs] = process.argv.slice(1);
let waitingFor = 'no check yet';
const owned = () => {
  // Bounded by the readiness deadline: a check still running then fails it.
  const r = spawnSync('node', ['scripts/devnet-owner.mjs', ...ownerArgs], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
    timeout: Math.max(1000, deadline - Date.now()),
    killSignal: 'SIGKILL',
  });
  if (r.error?.code === 'ETIMEDOUT') {
    timedOut('timed out checking which processes serve the devnet ports (last ownership check: ' + waitingFor + ')');
  }
  if (r.status === 0) return true;
  if (r.status === 3) {
    waitingFor = r.stdout.trim();
    // A port no longer served voids the stall evidence: that is a different
    // failure, which keeps its own message.
    indexerHeight = undefined;
    return false;
  }
  process.exit(1); // devnet-owner.mjs printed why
};
const url = apiUrl + 'blocks/latest';
const adminUrl = adminBase + '/local-cluster/api/admin/devnet/tip';
const faucetUrl = adminBase + '/local-cluster/api/addresses/topup';
// An enterprise address with an all-zero key hash. Nobody can spend from it,
// so the probe's ADA never shows up in a test wallet.
const probeAddress = 'addr_test1vqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqd9tg5t';
const deadline = Date.now() + Number(readySeconds) * 1000;
let firstHeight;
let chainReady = false;
let lastFaucet = 'no response';
// The node's tip, read even while the indexer does not answer, so a timeout
// can tell a node that never forged from an indexer that stalled.
let nodeFirst;
let nodeLast;
// The indexer's block height from the latest read, undefined unless that read
// answered with one (a stalled Yaci Store answers -1); the read that first
// saw that height, and the latest read that saw it again. Only time between
// actual readings counts as unchanged: a check that runs into the deadline
// shows nothing about the indexer.
let indexerHeight;
let indexerSince;
let indexerSeen;
// A healthy indexer's height moves on nearly every read while the node forges
// (about a block a second); one unchanged this long has stopped. Shorter than
// the 27 s a wedged Yaci Store sat at block 1 before the wait ended in the
// failure this classifies.
const STALL_MS = 15000;
// At the deadline, whichever check it cut short: a node that forged while the
// indexer, still answering, stayed short of the node's first tip and read the
// same height over STALL_MS is a stall (exit 75); anything else, a slow but
// moving indexer or one that does not answer included, fails with the given
// reason.
function timedOut(reason) {
  if (!chainReady && nodeLast > nodeFirst && indexerHeight < nodeFirst &&
      indexerSeen - indexerSince >= STALL_MS) {
    console.error('timed out waiting for the devnet indexer: the node forged blocks ' + nodeFirst +
      ' to ' + nodeLast + ', but the indexer stalled at block height ' + indexerHeight);
    process.exit(75);
  }
  console.error(reason);
  process.exit(1);
}
// A read that fails or answers non-2xx counts as no answer.
const read = (from) => fetch(from, { signal: AbortSignal.timeout(5000) })
  .then((res) => (res.ok ? res.json() : undefined))
  .catch(() => undefined);
const probe = async () => {
  try {
    // Ownership is checked before each request: once before the two reads,
    // and again right before the top-up, since the reads take time.
    if (!chainReady && owned()) {
      const [block, admin] = await Promise.all([read(url), read(adminUrl)]);
      const tip = admin?.tips?.find((value) => value.nodeName === 'node-1');
      const nodeHeight = Number.isInteger(tip?.blockNumber) && tip.blockNumber >= 0
        ? tip.blockNumber : undefined;
      if (nodeHeight !== undefined) {
        nodeFirst ??= nodeHeight;
        nodeLast = nodeHeight;
      }
      const height = Number.isInteger(block?.height) ? block.height : undefined;
      indexerSeen = Date.now();
      if (height !== indexerHeight) indexerSince = indexerSeen;
      indexerHeight = height;
      if (nodeHeight !== undefined && Number.isInteger(block?.height) && block.height >= 0) {
        firstHeight ??= nodeHeight;
        // HTTP 200 (including a genesis/bootstrapped tip) is not readiness:
        // wait for the live node to forge and the indexer to catch up.
        chainReady = nodeHeight > firstHeight && block.height >= firstHeight;
      }
    }
    // A moving chain doesn't mean the faucet can submit yet: on slow machines
    // its first top-ups fail with HTTP 500. Wait for one to succeed (it returns
    // once the transaction is in a block).
    if (chainReady && owned()) {
      const res = await fetch(faucetUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ address: probeAddress, adaAmount: 2 }),
        signal: AbortSignal.timeout(20000),
      });
      if (res.ok) process.exit(0);
      lastFaucet = 'HTTP ' + res.status + ' ' + (await res.text());
    }
  } catch (err) {
    if (chainReady) lastFaucet = String(err);
  }
  if (Date.now() > deadline) {
    timedOut(chainReady
      ? 'timed out waiting for the devnet faucet (last response: ' + lastFaucet + ')'
      : 'timed out waiting for the devnet node and indexer (last ownership check: ' + waitingFor + ')');
  }
  setTimeout(probe, 3000);
};
probe();
" "$API_URL" "$ADMIN_URL" "$READY_TIMEOUT" "$LAUNCH_PGID" "$LAUNCH_STARTED" --via "$PROXY_STATE" "$PROXY_API" "$PROXY_ADMIN" "$PROXY_PID" "$PROXY_STARTED" ||
  ready=$?
# The marker, in the launch's own folder, tells devnet-test.sh that this
# devnet's indexer stalled; nothing else writes it, so no other failure is
# mistaken for one.
STALLED=".devnet-home/$LAUNCH_ID/devnet-indexer-stalled"
if [ "$ready" -eq 75 ]; then
  : > "$STALLED" || true
  echo "✗ The devnet's indexer stalled while its node forged blocks."
  exit 1
fi
[ "$ready" -eq 0 ] || { echo "✗ Devnet did not become ready."; exit 1; }

# Before and after each suite, this launch must still be the one serving the
# ports; a suite that ran while they changed hands does not count as a pass.
still_ours() {
  owner_check >/dev/null || {
    echo "✗ This test's devnet no longer serves ports 8080 and 10000; not running $1 against them."
    exit 1
  }
}
was_ours() {
  owner_check >/dev/null || {
    echo "✗ This test's devnet stopped serving ports 8080 and 10000 while $1 ran (no request reached another server); its result does not count."
    exit 1
  }
}

# Devnet is up. Point the test at it explicitly (overrides ../.env) and run the
# standalone smoke test.
still_ours "the smoke test"
INDEXER_URL="$API_URL" node integration.test.mjs
was_ours "the smoke test"

# Run any off-chain or fullstack component's suite against this devnet too. Its
# integration tests pick up INDEXER_URL and self-skip when no devnet is set.
for component in off-chain protocol mcp; do
  if [ -f "../$component/Justfile" ]; then
    still_ours "the $component suite"
    echo "Running $component integration tests against the devnet ..."
    INDEXER_URL="$API_URL" YACI_ADMIN_URL="$ADMIN_URL" \
      just -f "../$component/Justfile" test
    was_ours "the $component suite"
  fi
done
