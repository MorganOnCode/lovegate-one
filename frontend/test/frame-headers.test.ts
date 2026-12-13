import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { describeProvider } from "agentic-defi-off-chain/provider-env";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type ViteDevServer } from "vite";

// The hosted console must not be framed: a page that frames it could steer
// a click onto freeze or co-sign. It serves two pages: the replay at / and
// the signing console at /live, each with its own entry script. Every answer the console's server gives a
// browser must forbid framing: its page and scripts, its own API, the
// provider relay (whose sandbox stays) and the proxied owner signer.
//
// The server here is the console's own configuration (vite.config.ts) in its
// hosted mode, as the live demo runs it, fed only disposable inputs: a
// throwaway data folder, an empty folder for its .env files, a stand-in
// signer and provider, a provider file that does not exist, a made-up key, and
// none of this process's own chain or signer settings. No real setting, key
// or deployment is read or reached.
//
// The configuration accepts only an https provider address, so the provider
// gets a made-up https address, and fetch in this process (where the server
// runs) sends that address on to the stand-in; every other request goes out
// unchanged. The relay itself is the configuration's own.
const PROVIDER = "https://provider.stand-in.invalid/api/v0";
const realFetch = globalThis.fetch;

const stubs: Server[] = [];
const listen = (handler: Parameters<typeof createHttpServer>[1]) =>
  new Promise<{ url: string; port: number }>((done) => {
    const s = createHttpServer(handler).listen(0, "127.0.0.1", () => {
      const port = (s.address() as AddressInfo).port;
      done({ url: `http://127.0.0.1:${port}`, port });
    });
    stubs.push(s);
  });
const json = (body: string) => (_req: unknown, res: import("node:http").ServerResponse) => {
  res.setHeader("content-type", "application/json");
  res.end(body);
};

// Every setting of this process the configuration could read a chain, a key
// or a signer from is set or cleared here, and put back afterwards.
const SETTING = /^(CARDANO_|BLOCKFROST_|KOIOS_|DEMETER_|INDEXER_|YACI_|OGMIOS_|NODE_SOCKET_|OWNER_|CONSOLE_|DEVEX_|FRONTEND_)/;
const saved: Record<string, string | undefined> = {};
let server: ViteDevServer;
let base = "";
let data = "";

beforeAll(async () => {
  data = mkdtempSync(join(tmpdir(), "frame-policy-"));
  mkdirSync(join(data, "off-chain"), { recursive: true });
  mkdirSync(join(data, "env"));
  writeFileSync(join(data, "off-chain", "live-agent.log"), "2026-12-11T10:00:00Z live agent for agent-3 on preprod: a round every 30 s, a co-sign request every 6 rounds\n");
  const signer = await listen(json('{"fleet":null}'));
  const provider = await listen(json('{"height":1}'));
  for (const k of Object.keys(process.env).filter((k) => SETTING.test(k))) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  const url = PROVIDER;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const asked = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    return realFetch(asked.startsWith(PROVIDER) ? provider.url + asked.slice(PROVIDER.length) : input, init);
  }) as typeof fetch;
  Object.assign(process.env, {
    CARDANO_NETWORK: "preprod",
    OWNER_SIGNER_PORT: String(signer.port),
    CONSOLE_DATA_ROOT: data,
    CONSOLE_ENV_ROOT: join(data, "env"),
    DEVEX_PROVIDER_ENV: join(data, "no-provider-file.env"),
    BLOCKFROST_URL: url,
    BLOCKFROST_PROJECT_ID: "stand-in-key",
    BLOCKFROST_NETWORK: "preprod",
    CARDANO_INIT_EXPECT_CONNECTION: `preprod via ${describeProvider({ kind: "blockfrost-url", url, key: "stand-in-key" })}`,
  });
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
  globalThis.fetch = realFetch;
  for (const s of stubs) s.close();
  for (const k of Object.keys(process.env).filter((k) => SETTING.test(k))) delete process.env[k];
  for (const k of Object.keys(saved)) {
    process.env[k] = saved[k];
  }
  if (data) rmSync(data, { recursive: true, force: true });
});

describe("the console's server", () => {
  it("forbids framing on its page, scripts, API and proxied signer, each answered by its own handler", async () => {
    const answers: [string, RegExp][] = [
      ["/", /^text\/html/],
      ["/live", /^text\/html/],
      ["/src/landing/main.ts", /javascript/],
      ["/src/entry.ts", /javascript/],
      ["/api/live-agent/status", /^application\/json/],
      ["/api/pending", /^application\/json/],
      ["/api/owner/info", /^application\/json/],
    ];
    for (const [path, type] of answers) {
      const res = await fetch(`${base}${path}`);
      expect(res.status, path).toBe(200);
      expect(res.headers.get("content-type"), path).toMatch(type);
      expect(res.headers.get("x-frame-options"), path).toBe("DENY");
      expect(res.headers.get("content-security-policy"), path).toBe("frame-ancestors 'none'");
      expect(res.headers.get("x-content-type-options"), path).toBe("nosniff");
    }
    // Each route answers with its own page, not one shell for both.
    const page = async (path: string) => await (await fetch(`${base}${path}`)).text();
    expect(await page("/")).toContain('src="/src/landing/main.ts"');
    expect(await page("/")).not.toContain('src="/src/entry.ts"');
    expect(await page("/live")).toContain('src="/src/entry.ts"');
    expect(await page("/live")).not.toContain('src="/src/landing/main.ts"');
    expect(await (await fetch(`${base}/api/owner/info`)).json()).toEqual({ fleet: null });
    expect(await (await fetch(`${base}/api/live-agent/status`)).json()).toMatchObject({ vault: "agent-3", roundSeconds: 30 });
  }, 60_000);

  it("keeps the provider relay's sandbox and forbids framing there too", async () => {
    const res = await fetch(`${base}/blockfrost/blocks/latest`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ height: 1 });
    expect(res.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox; frame-ancestors 'none'");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
  }, 60_000);
});
