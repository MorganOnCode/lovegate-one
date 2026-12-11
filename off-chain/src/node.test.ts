import { afterEach, describe, expect, it } from "vitest";

import { FLEET_CHANGED_EXIT } from "./agent.js";
import { fleetIdentity } from "./demo/live-boundary.js";
import { FleetChanged, loadDeployment, loadEnv } from "./node.js";

// The demo script checks its connection once, then pins it so a later process
// (a freeze, an unfreeze, a close) cannot act on another chain after the .env
// changes mid-run, such as a stopped devnet clearing INDEXER_URL.

const keys = ["CARDANO_NETWORK", "INDEXER_URL", "YACI_ADMIN_URL", "DEMETER_API_KEY", "BLOCKFROST_PROJECT_ID", "KOIOS_API_KEY", "CARDANO_INIT_EXPECT_CONNECTION", "CARDANO_INIT_EXPECT_FLEET"];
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

describe("a pinned connection", () => {
  const devnet = "preprod via local devnet at http://localhost:8080/api/v1/";

  it("lets a process on the checked connection go on", () => {
    const env = connect({ CARDANO_NETWORK: "preprod", INDEXER_URL: "http://localhost:8080/api/v1/", CARDANO_INIT_EXPECT_CONNECTION: devnet });
    expect(env.provider).toEqual({ kind: "yaci", url: "http://localhost:8080/api/v1/", adminUrl: undefined });
  });

  it("stops a process whose devnet endpoint was cleared, before it reaches the public network", () => {
    expect(() => connect({ CARDANO_NETWORK: "preprod", INDEXER_URL: "", CARDANO_INIT_EXPECT_CONNECTION: devnet })).toThrow(
      "This run was checked on preprod via local devnet at http://localhost:8080/api/v1/, but the connection is now preprod via Koios public API; stopping",
    );
  });

  it("stops a process whose network name changed", () => {
    expect(() => connect({ CARDANO_NETWORK: "mainnet", CARDANO_INIT_EXPECT_CONNECTION: "preprod via Koios public API" })).toThrow(/now mainnet via Koios public API/);
  });
});

describe("a command the owner signer checked for one fleet", () => {
  // Review finding bind-owner-press-through-cli: the signer checks the fleet,
  // then its CLI child reads the deployment record again before it signs and
  // when it logs; a redeploy in between must not move the command to another fleet.
  it("reads the deployment record only while it names that fleet", () => {
    delete process.env.CARDANO_INIT_EXPECT_FLEET;
    const preprod = loadDeployment("preprod");
    expect(fleetIdentity(preprod)).not.toBeNull();
    process.env.CARDANO_INIT_EXPECT_FLEET = fleetIdentity(preprod)!;
    expect(loadDeployment("preprod")).toEqual(preprod);
    process.env.CARDANO_INIT_EXPECT_FLEET = "preprod:4d1e2c3b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f00f#0";
    let refused: unknown;
    try {
      loadDeployment("preprod");
    } catch (err) {
      refused = err;
    }
    expect(refused).toBeInstanceOf(FleetChanged);
    expect((refused as FleetChanged).exitCode).toBe(FLEET_CHANGED_EXIT);
  });
});
