import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { createServer } from "vite";
import { describe, expect, it } from "vitest";

import { consoleConfig } from "../vite.config";

// The console's own Vite configuration (vite.config.ts, the one `vite build`
// and the dev server load) resolves the linked off-chain package's Mesh
// imports to the console's install, so the Koios provider the page makes is
// the class that package checks for; with two copies, a spent refill would be
// read with Blockfrost's paths and never seen.

const frontend = resolve(import.meta.dirname, "..");

describe("the console's Vite configuration", () => {
  it("resolves Mesh, as the linked off-chain package imports it, from the console's own install", async () => {
    // A build's configuration from no settings at all: no project .env file, provider file or key.
    const config = consoleConfig({ command: "build", mode: "production", isPreview: false }, {});
    // Only resolution is read: no dependency is pre-bundled, and nothing is cached in the project.
    const vite = await createServer({
      configFile: false,
      root: frontend,
      logLevel: "silent",
      resolve: config.resolve,
      cacheDir: mkdtempSync(join(tmpdir(), "console-vite-cache-")),
      optimizeDeps: { noDiscovery: true, include: [] },
      server: { middlewareMode: true },
    });
    try {
      // The file the console imports the package from, as the package's own code sits on disk.
      const importer = realpathSync(join(frontend, "node_modules", "agentic-defi-off-chain", "dist", "chain-wait.js"));
      const resolved = await vite.environments.client.pluginContainer.resolveId("@meshsdk/core", importer);
      expect(realpathSync(resolved!.id.split("?")[0]!)).toContain(join(frontend, "node_modules", "@meshsdk", "core") + "/");
    } finally {
      await vite.close();
    }
  });
});
