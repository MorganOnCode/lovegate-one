import { existsSync, renameSync, rmSync, writeFileSync } from "node:fs";

import { txOutcome } from "../chain-wait.js";
import { createProvider, deploymentName, describeConnection, loadDeployment, loadEnv, pendingPath, providerEnvFile, readPendingQueue, resolveNetwork } from "../node.js";
import { fleetIdentity, requirePublicPreprod, vaultIdentity } from "./live-boundary.js";
import { createOwnerSigner, readUnreconciled, UNRECONCILED_FILE } from "./owner-signer.js";
import { ownerChildEnv, ownerCliRunner } from "./owner-signer-child.js";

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
const record = deploymentName(env);
const port = Number(process.env.OWNER_SIGNER_PORT ?? "4403");
const origins = (process.env.OWNER_SIGNER_ORIGINS ?? "").split(",").map((o) => o.trim()).filter(Boolean);
if (origins.length === 0) throw new Error("OWNER_SIGNER_ORIGINS is not set: name the console's origin");

const runCli = ownerCliRunner(ownerChildEnv(connection));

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
  decline: (id, how, fleet) => {
    // Read once: the queue it removes from is the record it checked.
    const d = loadDeployment(record);
    if (!d) return false;
    if (fleetIdentity(d) !== fleet) return "other-fleet";
    const path = pendingPath(d, id);
    if (!existsSync(path)) return false;
    rmSync(path);
    console.log(how === "cleared" ? `cleared ${id}: its co-sign was already on chain` : `declined ${id}`);
    return true;
  },
  onChain: (txHash) => txOutcome(provider, txHash),
  run: async (argv, line, target) => {
    const code = await runCli(argv, line, target);
    console.log(`${argv[0]} exited ${code}`);
    return code;
  },
});
server.listen(port, "127.0.0.1", () => {
  console.log(`Owner signer on http://127.0.0.1:${port}/owner, ${connection}, accepting ${origins.join(", ")}`);
});
