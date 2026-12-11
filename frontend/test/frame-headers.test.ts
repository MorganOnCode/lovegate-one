import { resolve } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type ViteDevServer } from "vite";

// A security finding on the hosted console: a page that frames it could steer
// a click onto freeze or co-sign. The console's own server must forbid
// framing on what it serves, the page and its scripts alike.

let server: ViteDevServer;
let base = "";

beforeAll(async () => {
  server = await createServer({
    configFile: resolve(import.meta.dirname, "../vite.config.ts"),
    server: { port: 0, host: "127.0.0.1", strictPort: false },
    logLevel: "silent",
  });
  await server.listen();
  base = server.resolvedUrls!.local[0]!.replace(/\/$/, "");
}, 60_000);

afterAll(async () => {
  await server?.close();
});

describe("the console's server", () => {
  it("forbids framing and type sniffing on the page and its scripts", async () => {
    for (const path of ["/", "/src/entry.ts"]) {
      const res = await fetch(`${base}${path}`);
      expect(res.status, path).toBe(200);
      expect(res.headers.get("x-frame-options"), path).toBe("DENY");
      expect(res.headers.get("content-security-policy"), path).toBe("frame-ancestors 'none'");
      expect(res.headers.get("x-content-type-options"), path).toBe("nosniff");
    }
  }, 60_000);
});
