// Where the chain provider's settings come from, for the CLI, the demo
// processes, the MCP server and the console's dev server alike. Node-only.

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { parse as parseDotenv } from "dotenv";

/**
 * Provider keys kept outside every working copy (mode 600), read after the
 * project's own files. DEVEX_PROVIDER_ENV moves it.
 */
export function providerEnvFile(): string {
  return process.env.DEVEX_PROVIDER_ENV || join(homedir(), ".config", "devex-hackathon", "provider.env");
}

/** The settings in an env file, or none when it does not exist. */
export function readEnvFile(path: string): Record<string, string> {
  return existsSync(path) ? parseDotenv(readFileSync(path)) : {};
}

/**
 * The sources Vite reads for `mode` in `dir`, highest priority first, kept
 * apart so mergeEnvSources can keep a Blockfrost key with its own URL:
 * Vite's own loadEnv has already merged them field by field.
 */
export function viteEnvSources(dir: string, mode: string): Record<string, string | undefined>[] {
  return [
    { ...process.env },
    ...[`.env.${mode}.local`, `.env.${mode}`, ".env.local", ".env"].map((f) => readEnvFile(join(dir, f))),
  ];
}

// A Blockfrost key belongs to the endpoint saved beside it, so these three
// always come from the same source.
const BLOCKFROST_ENDPOINT = ["BLOCKFROST_URL", "BLOCKFROST_PROJECT_ID", "BLOCKFROST_NETWORK"];

/**
 * Settings from several sources, the first winning. A key takes the first
 * value that is not empty, so an empty line copied from an example file hides
 * nothing. The Blockfrost URL, key and network come together from the first
 * source that sets any of them: a project that sets only its own URL never
 * sends a key saved for another endpoint there.
 */
export function mergeEnvSources(sources: Record<string, string | undefined>[]): Record<string, string> {
  const merged: Record<string, string> = {};
  for (const source of sources) {
    for (const [k, v] of Object.entries(source)) {
      if (v === undefined || BLOCKFROST_ENDPOINT.includes(k)) continue;
      if ((merged[k] ?? "") === "") merged[k] = v;
    }
  }
  const endpoint = sources.find((s) => BLOCKFROST_ENDPOINT.some((k) => (s[k] ?? "").trim() !== ""));
  for (const k of BLOCKFROST_ENDPOINT) merged[k] = endpoint?.[k] ?? "";
  return merged;
}

/** How a process reaches the chain (node.ts's loadEnv chooses one). */
export type ProviderConfig =
  | { kind: "yaci"; url: string; adminUrl?: string }
  | { kind: "blockfrost"; url: string }
  | { kind: "blockfrost-url"; url: string; key: string }
  | { kind: "blockfrost-key"; projectId: string }
  | { kind: "koios"; network: "preview" | "preprod" | "mainnet"; token?: string };

export function describeProvider(config: ProviderConfig): string {
  switch (config.kind) {
    case "yaci":
      return `local devnet at ${config.url}`;
    case "blockfrost":
      return `Demeter (Blockfrost-compatible) ${endpointId(config)}`;
    case "blockfrost-key":
      return `Blockfrost ${endpointId(config)}`;
    case "blockfrost-url":
      return `Blockfrost-compatible API at BLOCKFROST_URL ${endpointId(config)}`;
    case "koios":
      return config.token ? `Koios (with key) ${endpointId(config)}` : "Koios public API";
  }
}

// Two keyed endpoints read alike by name; this short digest of the address
// and key tells them apart, so a pinned run (CARDANO_INIT_EXPECT_CONNECTION)
// refuses another endpoint, without printing either.
function endpointId(config: ProviderConfig): string {
  return `[endpoint ${createHash("sha256").update(JSON.stringify(config)).digest("hex").slice(0, 12)}]`;
}

