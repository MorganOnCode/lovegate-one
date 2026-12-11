import { afterEach, describe, expect, it } from "vitest";

import { loadEnv } from "../node.js";
import { requirePublicPreprod } from "./live-boundary.js";

// The live demo signs on public preprod only (the brief: preprod only). A Yaci
// devnet keeps the "preprod" label and a Blockfrost project ID picks its own
// network, so the label alone must not pass.

const keys = ["CARDANO_NETWORK", "INDEXER_URL", "YACI_ADMIN_URL", "DEMETER_API_KEY", "BLOCKFROST_PROJECT_ID", "KOIOS_API_KEY", "CARDANO_INIT_EXPECT_CONNECTION"];
const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
afterEach(() => {
  for (const k of keys) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

function connect(vars: Record<string, string>) {
  for (const k of keys) delete process.env[k];
  Object.assign(process.env, vars);
  return loadEnv([]);
}

describe("the live demo's network gate", () => {
  it("lets public preprod through", () => {
    expect(() => requirePublicPreprod(connect({ CARDANO_NETWORK: "preprod" }), "The signer")).not.toThrow();
  });

  it("stops a devnet that carries the preprod label", () => {
    const env = connect({ CARDANO_NETWORK: "preprod", INDEXER_URL: "http://localhost:8080/api/v1/" });
    expect(() => requirePublicPreprod(env, "The signer")).toThrow("The signer runs on preprod through Koios only; this connection is preprod via yaci");
  });

  it("stops a Blockfrost project under the preprod label", () => {
    const env = connect({ CARDANO_NETWORK: "preprod", BLOCKFROST_PROJECT_ID: "mainnetAbCdEf0123456789" });
    expect(() => requirePublicPreprod(env, "The signer")).toThrow("this connection is preprod via blockfrost-key");
  });

  it("stops preview", () => {
    expect(() => requirePublicPreprod(connect({ CARDANO_NETWORK: "preview" }), "The signer")).toThrow("this connection is preview via koios");
  });
});
