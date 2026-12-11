import { writeFileSync } from "node:fs";

import { core } from "@meshsdk/core";

import { contextOf } from "../deployment.js";
import { createProvider, deploymentName, demoEnvFiles, loadDeployment, loadEnv, resolveNetwork, walletFromMnemonic } from "../node.js";
import { Vault } from "../vault.js";

// Write an unsigned refill of a vault as transaction CBOR in hex, for the
// transaction check tool to judge: as built, or with its protocol fee output
// cut ("cut-fee"), which the vault's agent rule refuses. Nothing is signed or
// submitted.
//
//   just sample-tx <vault-name> <ada> <out file> [cut-fee]

const [name, ada, out, flag] = process.argv.slice(2);
if (!name || !ada || !out) throw new Error("usage: sample-tx <vault-name> <ada> <out file> [cut-fee]");
const env = loadEnv(demoEnvFiles());
const mnemonic = (process.env.AGENT_MNEMONIC ?? "").trim();
delete process.env.AGENT_MNEMONIC;
if (!mnemonic) throw new Error(`AGENT_MNEMONIC is not set: run just sample-tx ${name} ...`);
const provider = createProvider(env.provider);
const network = await resolveNetwork(env, provider);
const d = loadDeployment(deploymentName(env));
const deployment = d?.vaults.find((v) => v.name === name);
if (!d || !deployment) throw new Error(`No vault ${name} in deployments/${deploymentName(env)}.json`);
const vault = new Vault({ provider, network }, deployment, contextOf(d));
const { built, quote } = await vault.prepareSpend(await walletFromMnemonic(provider, env.networkId, mnemonic), BigInt(Math.round(Number(ada) * 1e6)));
let cbor = built.tx;
if (flag === "cut-fee") {
  const tx = core.deserializeTx(cbor);
  const body = tx.body();
  const treasury = d.protocol.treasury;
  const outputs = body.outputs();
  const at = outputs.findIndex((o) => o.address().toBech32() === treasury && o.datum() !== undefined);
  if (at < 0) throw new Error("the refill has no tagged fee output to cut");
  const fee = outputs[at]!;
  // Half the fee, below what the rule asks. Only the scripts judge this copy;
  // it is never signed or sent.
  const cut = new core.TransactionOutput(fee.address(), new core.Value(fee.amount().coin() / 2n, fee.amount().multiasset()));
  cut.setDatum(fee.datum()!);
  outputs[at] = cut;
  body.setOutputs(outputs);
  tx.setBody(body);
  cbor = tx.toCbor();
}
writeFileSync(out, `${cbor}\n`);
console.log(`Wrote an unsigned refill of ${ada} ADA from ${name} (protocol fee ${Number(quote.feeFromVault) / 1e6} ADA${flag === "cut-fee" ? ", cut to half in the file" : ""}) to ${out}`);
