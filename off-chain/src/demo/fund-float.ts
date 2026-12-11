import { appendFileSync, existsSync } from "node:fs";

import { output, TxBuilder } from "@meshsdk/core";

import { createProvider, loadDeployment, loadEnv, providerEnvFile, resolveNetwork, secret, waitForTx, walletFromMnemonic } from "../node.js";
import { requirePublicPreprod } from "./live-boundary.js";

// A one-off top-up of a live demo vault's float from the owner's test wallet,
// for a float whose own funds no longer cover a refill's network fee. It sends
// once: the transaction's hash goes to the receipt file before it is
// submitted, and a receipt file that already exists stops the run, so an
// unclear outcome is reconciled by that hash and never sent again.
//
//   fund-float <vault> <float-address> <lovelace>
//   CARDANO_INIT_EXPECT_CONNECTION  the connection the demo's units pin (required)
//   FUND_RECEIPT                    a file that must not exist yet
//   OWNER_MNEMONIC                  the owner's test key (.env.local), used only after
//                                   the chain is shown to be public preprod

/** The most one top-up may send: 50 test ADA. */
const MAX_LOVELACE = 50_000_000n;
/** A plain payment costs about 0.17 test ADA; near this bound it is not that payment. */
const MAX_FEE = 500_000n;

const [vault, floatAddress, lovelaceArg] = process.argv.slice(2);
if (!vault || !floatAddress || !lovelaceArg) throw new Error("usage: fund-float <vault> <float-address> <lovelace>");
if (!/^\d{1,15}$/.test(lovelaceArg) || BigInt(lovelaceArg) <= 0n || BigInt(lovelaceArg) > MAX_LOVELACE) {
  throw new Error(`the amount must be 1 to ${MAX_LOVELACE} lovelace`);
}
const lovelace = BigInt(lovelaceArg);
const receipt = (process.env.FUND_RECEIPT ?? "").trim();
if (!receipt) throw new Error("FUND_RECEIPT is not set: name a file for the transaction's hash");
if (existsSync(receipt)) throw new Error("the receipt file already exists: an earlier run may have sent this top-up; reconcile its hash, do not run again");
if (!(process.env.CARDANO_INIT_EXPECT_CONNECTION ?? "").trim()) {
  throw new Error("CARDANO_INIT_EXPECT_CONNECTION is not set: run with the connection the demo's units pin");
}

const env = loadEnv(["../.env", ".env.local", providerEnvFile()]);
await requirePublicPreprod(env, "The float top-up");
const float = loadDeployment("preprod")?.vaults.find((v) => v.name === vault)?.float;
if (float !== floatAddress) throw new Error(`${vault}'s float in deployments/preprod.json is not the address given; not sending`);

const provider = createProvider(env.provider);
const network = await resolveNetwork(env, provider);
const owner = await walletFromMnemonic(provider, env.networkId, secret("OWNER_MNEMONIC"));
const built = await new TxBuilder({ network, provider }).build([output({ address: float, value: [{ unit: "lovelace", quantity: lovelace.toString() }] })], {
  payer: owner,
});
if (BigInt(built.fee) > MAX_FEE) throw new Error(`the fee, ${built.fee} lovelace, is over the ${MAX_FEE} bound; not signing`);
await built.sign();
appendFileSync(receipt, `${built.txHash} signed, sending once\n`, { flag: "wx" });
try {
  await built.submit();
} catch (err) {
  console.error(err);
  appendFileSync(receipt, `${built.txHash} outcome unknown\n`);
  console.log(`top-up ${built.txHash}: the submit failed or went unanswered; its outcome is unknown. Look the hash up; do not run again.`);
  process.exit(1);
}
await waitForTx(provider, built.txHash, float);
appendFileSync(receipt, `${built.txHash} confirmed\n`);
console.log(`${Number(lovelace) / 1e6} test ADA to ${vault}'s float: ${built.txHash}`);
