import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { createServer, type UserConfig } from "vite";
import { describe, expect, it } from "vitest";

// Review findings use-koios-api-across-package-boundary and
// prove-production-koios-resolution: the console's own Vite configuration
// (vite.config.ts, as `vite build` and the dev server load it) resolves the
// linked off-chain package's Mesh imports to the console's install, so the
// Koios provider the page makes is the class that package checks for.

const frontend = resolve(import.meta.dirname, "..");
// No provider file: the configuration reads none of the captain's keys.
process.env.DEVEX_PROVIDER_ENV = join(mkdtempSync(join(tmpdir(), "console-provider-")), "provider.env");
const { default: consoleConfig } = await import("../vite.config");

describe("the console's Vite configuration", () => {
  it("resolves Mesh, as the linked off-chain package imports it, from the console's own install", async () => {
    const config = (await (consoleConfig as (env: { command: "build"; mode: string; isPreview: boolean }) => UserConfig | Promise<UserConfig>)({
      command: "build",
      mode: "production",
      isPreview: false,
    })) as UserConfig;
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
