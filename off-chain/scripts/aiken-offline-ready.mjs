// aiken-offline-ready <on-chain dir>: refuse (exit 2) before an offline Aiken
// build that would need the network. Aiken resolves again when aiken.toml's
// dependencies differ from aiken.lock's requirements, and fetches any locked
// package build/packages does not hold at its version. Entries are compared
// by their parsed name, version and source, so spelling and comments do not
// matter. The root verify-deployment recipe runs this, then the build itself
// behind a proxy that refuses every connection.
import { readFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";

const dir = resolve(process.argv[2] ?? "../on-chain");

function refuse(why) {
  console.error(`verify-deployment runs offline and installs nothing: ${why}; run \`just build\` once first`);
  process.exit(2);
}

let parse;
try {
  ({ parse } = await import("smol-toml"));
} catch {
  refuse("the off-chain dependencies are missing");
}

function read(file) {
  const path = join(dir, file);
  try {
    return parse(readFileSync(path, "utf8"));
  } catch (e) {
    refuse(`cannot read on-chain/${file} (${e instanceof Error ? e.message.split("\n")[0] : String(e)})`);
  }
}

/** The sorted name, version and source of each entry of a table array. */
function entries(doc, key) {
  const list = doc[key] ?? [];
  if (!Array.isArray(list)) refuse(`"${key}" is not a list of entries`);
  return list.map((e) => JSON.stringify([e.name, e.version, e.source])).sort();
}

const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

const manifest = read("aiken.toml");
const lock = read("aiken.lock");
if (!same(entries(manifest, "dependencies"), entries(lock, "requirements"))) {
  refuse("aiken.toml's dependencies differ from aiken.lock");
}
if (!existsSync(join(dir, "build", "packages", "packages.toml"))) refuse("the Aiken packages are not fetched");
const cache = read(join("build", "packages", "packages.toml"));
if (!same(entries(lock, "packages"), entries(cache, "packages"))) {
  refuse("the fetched Aiken packages differ from aiken.lock");
}
for (const p of lock.packages ?? []) {
  const folder = String(p.name).replaceAll("/", "-");
  if (!existsSync(join(dir, "build", "packages", folder, "aiken.toml"))) refuse(`the Aiken package ${p.name} is missing`);
}
