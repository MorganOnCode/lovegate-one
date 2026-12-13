import { createHash } from "node:crypto";

import { createProvider, demoEnvFiles, loadEnv, type ChainProvider, type NodeEnv } from "agentic-defi-off-chain/node";

// Chain writes run against a local devnet, or against a public test network
// through a Blockfrost-compatible URL whose key stays on this server: the
// browser reaches it only through the same-origin relay (server.ts). The
// operator's preprod deployment file is never read or written here, and
// mainnet is never written.

export type AppConfig = {
  env: NodeEnv;
  provider: ChainProvider | null;
  chainWrites: boolean;
  reason: string;
  indexerUrl: string | null;
  // Server-only: the key is added by the relay and never sent to a browser.
  relay?: { url: string; key: string } | null;
  // On a public network only this address may launch the shared fee settings,
  // whose treasury receives every vault's protocol fee (APP_OPERATOR_ADDRESS).
  operatorAddress?: string | null;
  // A wallet whose records anyone may view without signing in (APP_DEMO_ADDRESS); null turns demo access off.
  demoAddress?: string | null;
};

// The preprod wallet the hosted demo shows when APP_DEMO_ADDRESS is not set.
const PREPROD_DEMO_ADDRESS = "addr_test1qqds7nlrq0x2yturce4073dm8s77xzde9zgsezxw2wyudu9d0g5yyqtlwkuh3ml86287jxk9e97r0yjhk2vyahk5yc8qtgqjpn";

export function loadConfig(): AppConfig {
  // The root connection files and the provider file, never off-chain/.env.local.
  const env = loadEnv(demoEnvFiles());
  const operatorAddress = (process.env.APP_OPERATOR_ADDRESS ?? "").trim() || null;
  const demoSetting = (process.env.APP_DEMO_ADDRESS ?? "").trim() || null;
  const yaci = env.provider.kind === "yaci" ? env.provider : null;
  if (yaci) {
    if (!isLoopback(yaci.url)) return off(env, "INDEXER_URL is not on this machine. Chain writes stay off.");
    return { env, provider: createProvider(env.provider), chainWrites: true, reason: "Local devnet.", indexerUrl: yaci.url, relay: null, operatorAddress, demoAddress: demoSetting };
  }
  if (env.network === "mainnet") return off(env, "LG1 runs on test networks only. Chain writes stay off on mainnet.");
  if (env.provider.kind === "blockfrost-url") {
    return {
      env,
      provider: createProvider(env.provider),
      chainWrites: true,
      reason: `Live on ${env.network}.`,
      indexerUrl: null,
      relay: { url: env.provider.url, key: env.provider.key },
      operatorAddress,
      demoAddress: demoSetting ?? (env.network === "preprod" ? PREPROD_DEMO_ADDRESS : null),
    };
  }
  return off(env, "Chain writes need a local devnet (INDEXER_URL) or a Blockfrost URL and key on this server (BLOCKFROST_URL, BLOCKFROST_PROJECT_ID).");
}

function off(env: NodeEnv, reason: string): AppConfig {
  return { env, provider: null, chainWrites: false, reason, indexerUrl: null, relay: null };
}

function isLoopback(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return host === "127.0.0.1" || host === "localhost" || host === "::1";
  } catch {
    return false;
  }
}

export function tokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export const PRODUCT = "LG1";
