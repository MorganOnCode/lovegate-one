import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { bundledBlueprint } from "./blueprint.js";
import { parseDeployment } from "./deployment.js";
import { verifyDeployment } from "./verify.js";

// verify-cli [record]: check a deployment record (default
// ../deployments/preprod.json) against the blueprint bundled from
// ../blueprint/plutus.json. Run through `just verify-deployment`, which
// rebuilds the blueprint first. It reads two files and nothing else: no
// .env, no provider, no key. Exit 0 when every value matches, 1 on any
// mismatch, 2 when it cannot check at all.

const path = resolve(process.argv[2] ?? "../deployments/preprod.json");

function stop(message: string): never {
  console.error(message);
  process.exit(2);
}

if (bundledBlueprint === null) stop("No blueprint bundled: build the on-chain component first (just build-on-chain).");
let json: string;
try {
  json = readFileSync(path, "utf8");
} catch {
  stop(`Cannot read ${path}`);
}
let result: ReturnType<typeof verifyDeployment>;
try {
  result = verifyDeployment(parseDeployment(json));
} catch (e) {
  stop(`Cannot check ${path}: ${e instanceof Error ? e.message : String(e)}`);
}

const preamble = bundledBlueprint.preamble as { title?: string; version?: string; compiler?: { version?: string } } | undefined;
console.log(`Record:    ${path}`);
console.log(`Blueprint: ${preamble?.title ?? "?"} ${preamble?.version ?? ""} (${bundledBlueprint.validators.length} validators, aiken ${preamble?.compiler?.version ?? "?"})`);
let subject = "";
for (const c of result.checks) {
  if (c.subject !== subject) console.log(`\n${(subject = c.subject)}`);
  if (c.ok) console.log(`  ok    ${c.field.padEnd(36)} ${c.derived}`);
  else {
    console.log(`  FAIL  ${c.field}`);
    console.log(`          recorded ${c.recorded ?? "(not recorded)"}`);
    console.log(`          derived  ${c.derived}`);
  }
}
for (const n of result.notes) console.log(`\nnot checked: ${n}`);
const failed = result.checks.filter((c) => !c.ok).length;
console.log(`\n${result.checks.length - failed} of ${result.checks.length} values match the blueprint.`);
if (failed > 0) {
  console.log(`${failed} do not: the record and the blueprint disagree.`);
  process.exit(1);
}
