import { writeFileSync } from "node:fs";

import { core } from "@meshsdk/core";

import { contextOf } from "../deployment.js";
import { createProvider, deploymentName, demoEnvFiles, loadDeployment, loadEnv, resolveNetwork, walletFromMnemonic } from "../node.js";
import { allowedRecipients, Vault } from "../vault.js";

// Write an unsigned refill of a vault as transaction CBOR in hex, for the
// transaction check tool to judge: as built, or tampered. "cut-fee" halves its
// protocol fee output, which the vault's agent rule refuses; "redirect" sends
// its payout to an address outside the vault's allow-list, which the
// allow-list refuses. Nothing is signed or submitted.
//
//   just sample-tx <vault-name> <ada> <out file> [cut-fee] [redirect]

const [name, ada, out, ...flags] = process.argv.slice(2);
if (!name || !ada || !out) throw new Error("usage: sample-tx <vault-name> <ada> <out file> [cut-fee] [redirect]");
const unknown = flags.filter((f) => f !== "cut-fee" && f !== "redirect");
if (unknown.length > 0) throw new Error(`unknown flag ${unknown.join(", ")}: use cut-fee and/or redirect`);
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
if (flags.length > 0) {
  const tx = core.deserializeTx(cbor);
  const body = tx.body();
  const outputs = body.outputs();
  if (flags.includes("redirect")) {
    const amount = BigInt(Math.round(Number(ada) * 1e6));
    const at = outputs.findIndex((o) => o.address().toBech32() === deployment.float && o.amount().coin() === amount);
    if (at < 0) throw new Error("the refill has no payout to the float to redirect");
    // A key hash of repeated bytes, which no wallet holds; the vault's own
    // allow-list (whole addresses) is read so the sample really leaves it.
    const nobody = core.EnterpriseAddress.fromCredentials(0, { type: core.CredentialType.KeyHash, hash: "ab".repeat(28) as never }).toAddress();
    if (allowedRecipients(deployment).includes(nobody.toBech32())) throw new Error(`${nobody.toBech32()} is on ${name}'s allow-list, so redirecting to it would not test the allow-list`);
    outputs[at] = new core.TransactionOutput(nobody, outputs[at]!.amount());
  }
  if (flags.includes("cut-fee")) {
    const at = outputs.findIndex((o) => o.address().toBech32() === d.protocol.treasury && o.datum() !== undefined);
    if (at < 0) throw new Error("the refill has no tagged fee output to cut");
    const fee = outputs[at]!;
    // Half the fee, below what the rule asks. Only the scripts judge this copy;
    // it is never signed or sent.
    const cut = new core.TransactionOutput(fee.address(), new core.Value(fee.amount().coin() / 2n, fee.amount().multiasset()));
    cut.setDatum(fee.datum()!);
    outputs[at] = cut;
  }
  body.setOutputs(outputs);
  tx.setBody(body);
  cbor = tx.toCbor();
}
writeFileSync(out, `${cbor}\n`);
const changes = [flags.includes("cut-fee") ? "fee halved" : "", flags.includes("redirect") ? "payout redirected" : ""].filter(Boolean);
console.log(`Wrote an unsigned refill of ${ada} ADA from ${name} (protocol fee ${Number(quote.feeFromVault) / 1e6} ADA${changes.length ? `; in the file: ${changes.join(", ")}` : ""}) to ${out}`);
