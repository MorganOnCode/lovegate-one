import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { FLEET_CHANGED_EXIT } from "./agent.js";

// The owner signer runs the CLI with the fleet it checked a press for
// (CARDANO_INIT_EXPECT_FLEET). The CLI itself, as the signer starts it, must
// stop at its first read of the deployment record when the record names
// another fleet, before it reads a key or reaches the chain.

describe("the CLI run for a fleet the deployment record no longer names", () => {
  it("stops before signing, with the exit code that tells the signer nothing was sent", () => {
    const run = spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", "freeze"], {
      cwd: join(import.meta.dirname, ".."),
      encoding: "utf8",
      timeout: 60_000,
      // A disposable environment: Koios's public API, no provider file, no key.
      env: {
        PATH: process.env.PATH,
        HOME: mkdtempSync(join(tmpdir(), "cli-home-")),
        DEVEX_PROVIDER_ENV: join(mkdtempSync(join(tmpdir(), "cli-provider-")), "provider.env"),
        CARDANO_NETWORK: "preprod",
        INDEXER_URL: "",
        CARDANO_INIT_EXPECT_FLEET: "preprod:4d1e2c3b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f00f#0",
      },
    });
    expect(run.stderr).toContain("This command was checked for fleet preprod:4d1e2c3b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f00f#0, but the deployment record now names preprod:");
    expect(run.status).toBe(FLEET_CHANGED_EXIT);
  });
});
