import { appendFileSync, existsSync } from "node:fs";

import { output, TxBuilder } from "@meshsdk/core";

import { createProvider, loadDeployment, loadEnv, providerEnvFile, resolveNetwork, waitForTx, walletFromMnemonic } from "../node.js";
import { readEnvFile } from "../provider-env.js";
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
//   OWNER_MNEMONIC                  the owner's test key, read from .env.local only
//                                   once the chain is shown to be public preprod
//
// After those checks, output holds only fixed stage words and the hash: a
// provider's error carries its response body and headers.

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

// The connection only: the owner's key file is not read here.
const env = loadEnv(["../.env", providerEnvFile()]);
await requirePublicPreprod(env, "The float top-up");
const float = loadDeployment("preprod")?.vaults.find((v) => v.name === vault)?.float;
if (float !== floatAddress) throw new Error(`${vault}'s float in deployments/preprod.json is not the address given; not sending`);

/** Runs one stage; a failure ends the run with the stage's fixed words. */
async function stage<T>(words: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch {
    console.log(`top-up stopped: ${words}`);
    process.exit(1);
  }
}

const provider = createProvider(env.provider);
const network = await stage("the chain could not be read", () => resolveNetwork(env, provider));
const mnemonic = (readEnvFile(".env.local").OWNER_MNEMONIC ?? "").trim();
if (!mnemonic) throw new Error("OWNER_MNEMONIC is not in .env.local");
const owner = await stage("the owner's wallet could not be loaded", () => walletFromMnemonic(provider, env.networkId, mnemonic));
const built = await stage("the payment could not be built from the owner's wallet", () =>
  new TxBuilder({ network, provider }).build([output({ address: float, value: [{ unit: "lovelace", quantity: lovelace.toString() }] })], { payer: owner }),
);
if (BigInt(built.fee) > MAX_FEE) {
  console.log(`top-up stopped: the fee, ${built.fee} lovelace, is over the ${MAX_FEE} bound; nothing was signed`);
  process.exit(1);
}
await stage("the payment could not be signed", () => built.sign());
appendFileSync(receipt, `${built.txHash} signed, sending once\n`, { flag: "wx" });
try {
  await built.submit();
} catch {
  appendFileSync(receipt, `${built.txHash} outcome unknown\n`);
  console.log(`top-up ${built.txHash}: the submit failed or went unanswered; its outcome is unknown. Look the hash up; do not run again.`);
  process.exit(1);
}
await stage(`${built.txHash} was sent; its confirmation could not be read. Look the hash up; do not run again.`, () => waitForTx(provider, built.txHash, float));
appendFileSync(receipt, `${built.txHash} confirmed\n`);
console.log(`${Number(lovelace) / 1e6} test ADA to ${vault}'s float: ${built.txHash}`);
