import { spawn } from "node:child_process";
import { existsSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

import { createProvider, deploymentName, describeConnection, loadDeployment, loadEnv, pendingPath, providerEnvFile, readPendingQueue, resolveNetwork } from "../node.js";
import { fleetIdentity, requirePublicPreprod, vaultIdentity } from "./live-boundary.js";
import { chainReads } from "./live-round.js";
import { createOwnerSigner, readUnreconciled, UNRECONCILED_FILE } from "./owner-signer.js";

// Starts the live demo's owner signer (see owner-signer.ts) on 127.0.0.1.
//
//   OWNER_SIGNER_PORT     default 4403
//   OWNER_SIGNER_ORIGINS  comma-separated origins of the console page
//   OWNER_DEPOSIT_VAULT   the one vault "Add 50 test ADA" funds (the live
//                         agent's); unset, the signer makes no deposits
//
// It reads only the root connection file and the chain provider's file, never
// a file holding a wallet key, and starts only on public preprod. Each CLI it runs is pinned to the
// connection checked here, so a child that would reach another chain stops
// before it loads the owner's wallet.

const env = loadEnv(["../.env", providerEnvFile()]);
await requirePublicPreprod(env, "The owner signer");
const provider = createProvider(env.provider);
await resolveNetwork(env, provider);
const connection = describeConnection(env);
const reads = chainReads(provider);
const record = deploymentName(env);
const port = Number(process.env.OWNER_SIGNER_PORT ?? "4403");
const origins = (process.env.OWNER_SIGNER_ORIGINS ?? "").split(",").map((o) => o.trim()).filter(Boolean);
if (origins.length === 0) throw new Error("OWNER_SIGNER_ORIGINS is not set: name the console's origin");

const childEnv: NodeJS.ProcessEnv = { ...process.env, CARDANO_INIT_EXPECT_CONNECTION: connection };
for (const k of ["OWNER_MNEMONIC", "PROTOCOL_MNEMONIC", "SELLER_MNEMONIC", "AGENT_MNEMONIC"]) delete childEnv[k];

const server = createOwnerSigner({
  connection,
  origins,
  fleet: () => fleetIdentity(loadDeployment(record)),
  vaults: () => (loadDeployment(record)?.vaults ?? []).map((v) => ({ name: v.name, ada: v.budget.policyId === "", id: vaultIdentity(v) })),
  depositVault: (process.env.OWNER_DEPOSIT_VAULT ?? "").trim() || null,
  waiting: (vault) => {
    const d = loadDeployment(record);
    return d ? readPendingQueue(d).some((row) => row.request?.vault === vault && row.request.validUntil > Date.now()) : false;
  },
  queued: (id) => {
    const d = loadDeployment(record);
    return d ? existsSync(pendingPath(d, id)) : false;
  },
  recorded: (txHash) => (loadDeployment(record)?.txs ?? []).some((t) => t.txHash === txHash),
  unreconciled: {
    get: () => readUnreconciled(UNRECONCILED_FILE),
    set: (u) => {
      if (!u) return rmSync(UNRECONCILED_FILE, { force: true });
      writeFileSync(`${UNRECONCILED_FILE}.tmp`, JSON.stringify(u));
      renameSync(`${UNRECONCILED_FILE}.tmp`, UNRECONCILED_FILE);
    },
  },
  decline: (id, how) => {
    const d = loadDeployment(record);
    if (!d) return false;
    const path = pendingPath(d, id);
    if (!existsSync(path)) return false;
    rmSync(path);
    console.log(how === "cleared" ? `cleared ${id}: its co-sign was already on chain` : `declined ${id}`);
    return true;
  },
  onChain: async (txHash) => {
    const shown = await reads.tx(txHash);
    return shown === null ? "absent" : shown.valid ? "landed" : "failed";
  },
  run: (argv, line, target) =>
    new Promise((resolve, reject) => {
      // The arguments are checked words, passed as a list: no shell reads them.
      const env = { ...childEnv, CARDANO_INIT_EXPECT_FLEET: target.fleet, CARDANO_INIT_EXPECT_VAULT: target.vault ?? "" };
      const child = spawn(process.execPath, ["--import", "tsx", "src/cli.ts", ...argv], { env, stdio: ["ignore", "pipe", "pipe"] });
      createInterface({ input: child.stdout }).on("line", line);
      createInterface({ input: child.stderr }).on("line", line);
      child.on("error", reject);
      child.on("close", (code) => {
        console.log(`${argv[0]} exited ${code}`);
        resolve(code ?? 1);
      });
    }),
});
server.listen(port, "127.0.0.1", () => {
  console.log(`Owner signer on http://127.0.0.1:${port}/owner, ${connection}, accepting ${origins.join(", ")}`);
});
