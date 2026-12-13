# Devnet — Yaci DevKit

[Yaci DevKit](https://devkit.yaci.xyz) runs a private Cardano **devnet** on your
machine: a local node plus the **Yaci Store** indexer, which exposes a
**Blockfrost-compatible API** (`http://localhost:8080/api/v1/`). You deploy and
exercise your contracts against it end-to-end — no public testnet, no real
funds. A built-in faucet tops up test wallets on demand.

It is a development/testing tool, never deployed, which is why it fills the
**devnet** role rather than infrastructure.

## Tasks

| Command | What it does |
|---|---|
| `just test` | **Self-contained.** Spins up a throwaway devnet, runs the integration test against it, then tears it down — one command, no `just dev` first. It fails without starting one if something already listens on the devnet's ports (8080 or 10000), such as a devnet from `just dev` (stop that first), or if it cannot check them. Every request it and its suites send goes through a local proxy that forwards a connection only once `lsof` names its own devnet as the server and keeps its ports reserved while the test or anything it started is still running (the test runs its clients in a process group of their own, so a program that only reads the test's output, such as `tee`, does not hold them), so no request reaches another server, and the test fails if the ports change hands or the proxy stops. If `yaci-devkit` isn't installed, it skips and passes (so CI without it stays green). |
| `just dev` | Start a **persistent** devnet (for iterating on transactions with the off-chain `create`/`redeem`) and write its connection details into `../.env`. Long-running — Ctrl-C to stop. Running it again stops this checkout's running devnet first; two starts at once run in turn, the later one waiting for the earlier to start, then replacing it. |
| `just clean` | Stop any devnet this checkout's `just dev` or `just test` started and left running and clear the connection details from `../.env`. If it cannot confirm a running devnet is one of these, it leaves it alone and fails. It recognises a devnet by its process group and the start time of its first process, to the clock tick (typically a hundredth of a second) on Linux but only to the second on macOS, where a new program given the same group number within the same second would look the same. It checks a devnet again before every signal, but cannot make the check and the signal one step: in the rare case that the devnet ends and the system hands its process group number to a new program in between, that program could receive the signal. |
| `just build` | No-op (a devnet has nothing to build). |

`just test` drives the devnet lifecycle in `scripts/devnet-test.sh` (start →
wait until the chain is advancing and the faucet can fund an address → run
`integration.test.mjs` → always tear down); the waiting and the tests run in
`scripts/devnet-clients.sh`. Yaci Store can occasionally stall at start-up and
never index the new chain (the devkit then prints `Yaci Store syncing to chain
tip: 0% (height -1 / …)`). When the wait ends with the node forging blocks
while the indexer has stalled, answering the same height short of the node's
first tip for at least 15 seconds, `just test` tears that devnet down and
starts one fresh devnet, which gets the whole wait again. An indexer that is
slow but still moving, any other start failure, or a second stall fails the
run. `just dev` is only for interactive
work where you want a devnet to stay up.

The project's CI workflow (`.github/workflows/ci.yml`) runs the root `just test`
with `CARDANO_INIT_REQUIRE_DEVNET=1`, so a missing or unready devnet fails the
run instead of skipping, and sets `DEVNET_READY_TIMEOUT=600` (seconds; the
default is 150, and a fresh devnet after a stall waits as long again) because a
fresh runner first downloads the devnet components.

## How off-chain connects to it

`just dev` writes the standard connection keys into the shared `../.env`:

```
INDEXER_URL=http://localhost:8080/api/v1/
INDEXER_PORT=8080
YACI_ADMIN_URL=http://localhost:10000
```

Off-chain components read `INDEXER_URL` and, when it is set, talk to this local
devnet (MeshJS uses its `YaciProvider`); when it is absent they fall back to a
public provider (Demeter's Blockfrost-compatible API). Nothing about the off-chain code is
Yaci-specific — it just reacts to the presence of `INDEXER_URL`. This is the
interface contract's connection seam, owned by whichever component provisions a
local endpoint.

## Installing Yaci DevKit

`just dev` uses the npm-distributed CLI:

```bash
npm install -g @bloxbean/yaci-devkit
```

Each devnet launch keeps its own process ID file, in
`devnet/.devnet-home/<launch>/.yaci-cli/`, so starting or stopping one devnet, in this checkout or another,
does not act on another's through that file. Your `~/.yaci-cli/devkit.properties` still applies,
and downloaded components stay in `~/.yaci-cli` (or the `yaci.cli.home` that file names).

`just dev` runs the devnet in your own `~/.yaci-cli`, as `yaci-devkit up` does: it replaces the
`default` cluster there and stops the processes yaci-cli recorded there. `just test` never touches
that state:

- Its yaci-cli home is `devnet/.devnet-home/<launch>/.yaci-cli/`, so its process ID files and
  generated keys stay there, and its cluster lives in `/tmp/yaci-devnet-<launch>/`, a short path
  because the node's socket sits inside it.
- It shares only the downloaded components with you: cardano-node, Ogmios, Kupo and the Java
  runtime in place, and Yaci Store and Yano through folders of its own that link to your downloads,
  so the config and logs yaci-cli writes beside them stay in the test's home too. If Yaci Store or
  Yano is not downloaded yet, the test downloads it into its own folder, and it goes with the
  test; a `just dev` downloads them into your own folder, where every later test reuses them.
  Folder settings in `devkit.properties`, `${user.home}` and other placeholders included, keep
  naming the same downloads.
- It refuses to start while `SPRING_APPLICATION_JSON` is set, since that setting could still point
  yaci-cli at your own cluster, and while `YACI_NODE_PORT` is anything but a port number.
- It removes its folders when it ends, whether it passed or its devnet failed to start. If the test
  is killed, `just clean` removes them once the launch is recorded; a test killed in the moment
  between creating them and recording the launch leaves them for you to delete.

An existing `default` cluster, its process ID files and the devnet they name keep running untouched.

`just test` also needs `lsof`, which macOS includes; on Debian or Ubuntu,
`sudo apt-get install lsof`. Without it, the test stops before starting a
devnet and says so. `just dev` uses `perl`, which macOS and most Linux
distributions include, to let two starts take turns.

Prefer the Docker distribution? It runs the devnet in containers, which
`just dev` does not start and `just clean` cannot stop. From `devnet/`, publish
the connection details with `node scripts/set-env.mjs`, start the devnet with
the devkit directory's `./bin/devkit.sh start` and stop it with its
`./bin/devkit.sh stop`; `just clean` still clears `../.env`. See the
[DevKit docs](https://devkit.yaci.xyz/introduction) for both paths.

## Funding test wallets

Inside the running devnet shell you can top up any address:

```
devnet:default> topup addr_test1... 1000
```

or fund programmatically from off-chain via the admin API at `YACI_ADMIN_URL`
(MeshJS: `await provider.addressTopup(address, lovelace)`).

## Extending the test

`integration.test.mjs` is dependency-free (Node's built-in `fetch`). It checks
that the devnet serves protocol parameters and that the on-chain blueprint (if
built) loads. Grow it into real deploy/spend round-trips as your protocol takes
shape — add a `package.json` and a richer test runner if you outgrow plain Node.
