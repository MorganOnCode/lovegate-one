import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FLEET_CHANGED_EXIT } from "./agent.js";
import { fleetIdentity } from "./demo/live-boundary.js";
import { loadEnv } from "./node.js";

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
  // The signer checks the fleet, then its CLI child reads the deployment
  // record again before it signs and when it logs a confirmed step; a
  // redeploy in between must not move the command to another fleet, and a
  // refusal after a step may have gone on chain must not read as nothing sent.
  const other = "preprod:4d1e2c3b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f00f#0";
  // The commands read ../deployments/ from where they run: here a disposable
  // copy of the committed preprod record, so no read or update reaches it.
  const committed = join(import.meta.dirname, "..", "..", "deployments", "preprod.json");
  const home = process.cwd();
  let record = "";
  beforeEach(() => {
    const root = mkdtempSync(join(tmpdir(), "fleet-record-"));
    mkdirSync(join(root, "deployments"));
    mkdirSync(join(root, "off-chain"));
    record = join(root, "deployments", "preprod.json");
    copyFileSync(committed, record);
    process.chdir(join(root, "off-chain"));
  });
  afterEach(() => process.chdir(home));
  /** node.ts as a new process loads it: no record read yet. */
  const freshProcess = async () => {
    vi.resetModules();
    return await import("./node.js");
  };
  const thrown = (read: () => unknown): unknown => {
    try {
      read();
    } catch (err) {
      return err;
    }
    return undefined;
  };

  it("refuses another fleet at the command's first read of the record, with the code that says nothing was signed", async () => {
    const node = await freshProcess();
    process.env.CARDANO_INIT_EXPECT_FLEET = other;
    const refused = thrown(() => node.loadDeployment("preprod"));
    expect(refused).toBeInstanceOf(node.FleetChanged);
    expect((refused as InstanceType<typeof node.FleetChanged>).exitCode).toBe(FLEET_CHANGED_EXIT);
  });

  it("refuses another fleet at a later read, as the update logging a confirmed step makes, as a failure that may follow a submit", async () => {
    const node = await freshProcess();
    delete process.env.CARDANO_INIT_EXPECT_FLEET;
    const preprod = node.loadDeployment("preprod");
    expect(fleetIdentity(preprod)).not.toBeNull();
    process.env.CARDANO_INIT_EXPECT_FLEET = fleetIdentity(preprod)!;
    expect(node.loadDeployment("preprod")).toEqual(preprod);
    process.env.CARDANO_INIT_EXPECT_FLEET = other;
    const before = readFileSync(record, "utf8");
    const refused = thrown(() => node.updateDeployment("preprod", (d) => d!));
    expect(refused).toBeInstanceOf(node.FleetChanged);
    expect((refused as InstanceType<typeof node.FleetChanged>).exitCode).toBe(1);
    expect(readFileSync(record, "utf8")).toBe(before);
    expect(existsSync(join(record, "..", ".lock"))).toBe(false);
  });
});
