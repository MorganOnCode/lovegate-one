import { createServer as createHttpServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";

import { createServer, type ViteDevServer } from "vite";
import { afterAll, describe, expect, it } from "vitest";

import { koiosProxyHooks } from "../vite.config";

// The hosted demo's /koios relay (vite.config.ts, koiosProxyHooks) passes
// Koios's body to the page inertly, without Koios's headers. Review finding
// decode-hosted-koios-response: a browser asks for compressed answers, and
// compressed bytes without their Content-Encoding are unreadable to the page.

// What Koios answers to a tip read on preprod, compressed whenever the request accepts gzip.
const TIP = [{ hash: "3".repeat(64), epoch_no: 155, abs_slot: 112_240_000, epoch_slot: 6_400, block_height: 4_118_230, block_time: 1_796_990_000 }];
const servers: { close(): unknown }[] = [];
afterAll(async () => {
  for (const s of servers) await s.close();
});

async function koiosStandIn(): Promise<string> {
  const server: Server = createHttpServer((req, res) => {
    const body = Buffer.from(JSON.stringify(TIP));
    if (/gzip/.test(String(req.headers["accept-encoding"] ?? ""))) {
      res.writeHead(200, { "content-type": "application/json", "content-encoding": "gzip" });
      return res.end(gzipSync(body));
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(body);
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function hostedConsole(target: string): Promise<string> {
  const vite: ViteDevServer = await createServer({
    configFile: false,
    logLevel: "silent",
    root: import.meta.dirname,
    server: {
      host: "127.0.0.1",
      port: 0,
      proxy: { "/koios": { target, changeOrigin: true, selfHandleResponse: true, rewrite: (p) => p.replace(/^\/koios/, ""), configure: koiosProxyHooks(true, undefined) } },
    },
  });
  servers.push(vite);
  await vite.listen();
  return `http://127.0.0.1:${(vite.httpServer!.address() as AddressInfo).port}`;
}

describe("the hosted demo's Koios relay", () => {
  it("gives a browser that accepts compressed answers Koios's answer as readable JSON", async () => {
    const page = await hostedConsole(await koiosStandIn());
    const res = await fetch(`${page}/koios/api/v1/tip`, { headers: { "accept-encoding": "gzip, deflate, br" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-encoding")).toBeNull();
    expect(JSON.parse(Buffer.from(await res.arrayBuffer()).toString("utf8"))).toEqual(TIP);
  });
});
