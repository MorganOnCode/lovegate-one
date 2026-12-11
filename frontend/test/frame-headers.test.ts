import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { blockfrostRelay } from "agentic-defi-off-chain/blockfrost-relay";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Plugin, type ViteDevServer } from "vite";

import { FRAME_HEADERS, framePolicy } from "../frame-policy";

// A security finding on the hosted console: a page that frames it could steer
// a click onto freeze or co-sign. Every answer the console's server gives a
// browser must forbid framing: its page and scripts, its own API, the
// provider relay (whose sandbox stays) and the proxied owner signer. The
// server here runs from a throwaway folder with stand-ins for the signer and
// the provider; no project setting, key or deployment is read.

const stubs: Server[] = [];
const listen = (handler: Parameters<typeof createHttpServer>[1]) =>
  new Promise<string>((done) => {
    const s = createHttpServer(handler).listen(0, "127.0.0.1", () => done(`http://127.0.0.1:${(s.address() as AddressInfo).port}`));
    stubs.push(s);
  });

let server: ViteDevServer;
let base = "";
let root = "";

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "frame-policy-"));
  writeFileSync(join(root, "index.html"), '<!doctype html><script type="module" src="/main.js"></script>');
  writeFileSync(join(root, "main.js"), "export {};\n");
  const signer = await listen((_req, res) => {
    res.setHeader("content-type", "application/json");
    res.end('{"fleet":null}');
  });
  const provider = await listen((_req, res) => {
    res.setHeader("content-type", "application/json");
    res.end('{"height":1}');
  });
  // As the console's API answers: its own JSON, written by a middleware.
  const api: Plugin = {
    name: "stand-in-api",
    configureServer(s) {
      const relay = blockfrostRelay(provider, "stand-in-key", 1);
      s.middlewares.use((req, res, next) => {
        if (req.url === "/api/live-agent/status") {
          res.setHeader("content-type", "application/json");
          return res.end("{}");
        }
        relay(req, res, next);
      });
    },
  };
  server = await createServer({
    configFile: false,
    root,
    logLevel: "silent",
    plugins: [framePolicy(), api],
    server: { port: 0, host: "127.0.0.1", proxy: { "/api/owner": { target: signer, rewrite: (p) => p.replace(/^\/api\/owner/, "/owner") } } },
  });
  await server.listen();
  base = server.resolvedUrls!.local[0]!.replace(/\/$/, "");
}, 60_000);

afterAll(async () => {
  await server?.close();
  for (const s of stubs) s.close();
  if (root) rmSync(root, { recursive: true, force: true });
});

describe("the console's server", () => {
  it("forbids framing and type sniffing on the page, its scripts, its API and the proxied signer", async () => {
    for (const path of ["/", "/main.js", "/api/live-agent/status", "/api/owner/info"]) {
      const res = await fetch(`${base}${path}`);
      expect(res.status, path).toBe(200);
      expect(res.headers.get("x-frame-options"), path).toBe(FRAME_HEADERS["x-frame-options"]);
      expect(res.headers.get("content-security-policy"), path).toBe("frame-ancestors 'none'");
      expect(res.headers.get("x-content-type-options"), path).toBe("nosniff");
    }
  }, 60_000);

  it("keeps the provider relay's sandbox and forbids framing there too", async () => {
    const res = await fetch(`${base}/blockfrost/blocks/latest`);
    expect(res.status).toBe(200);
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("sandbox");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
  }, 60_000);
});
