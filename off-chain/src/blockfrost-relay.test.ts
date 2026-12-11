import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, describe, expect, it } from "vitest";

import { blockfrostRelay } from "./blockfrost-relay.js";
import { blockfrostThrough } from "./providers.js";

// The console's dev server relays the Demeter (Blockfrost-compatible) API so
// the key stays on the server and every page shares one schedule: the
// captain's key allows 5 requests a second across everything using it, and a
// page that held the key sent a CORS preflight before each read, outside its
// own pacing (review finding count-browser-preflights-in-demo-budget).

const KEY = "dmtrKeyForRelayTests";
// /blocks/latest as a Blockfrost preprod endpoint answers it (fields trimmed).
const latest = { time: 1796970000, height: 3980000, hash: "5f2a", slot: 109928400, epoch: 254, epoch_slot: 104400 };
// A minimal transaction's CBOR, the one the pace tests submit (providers-pace.test.ts).
const TX = "84a30081825820d933bf197e446b8d0cf5415ff6a1866132d5b0a552778dbbad253337ed2d3f8d0001800200a0f5f6";

const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

function serve(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<string> {
  return new Promise((done) => {
    const server = createServer(handler).listen(0, "127.0.0.1", () => done(`http://127.0.0.1:${(server.address() as AddressInfo).port}`));
    servers.push(server);
  });
}

type Arrival = { at: number; method: string; url: string; headers: IncomingMessage["headers"]; body: string };

/** A stand-in API recording what reaches it, answering with `answer`. */
async function upstream(answer: (a: Arrival, n: number, res: ServerResponse) => void): Promise<{ origin: string; arrivals: Arrival[] }> {
  const arrivals: Arrival[] = [];
  const origin = await serve((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const a = { at: Date.now(), method: req.method ?? "", url: req.url ?? "", headers: req.headers, body: Buffer.concat(chunks).toString("hex") };
      arrivals.push(a);
      answer(a, arrivals.length, res);
    });
  });
  return { origin, arrivals };
}

/** The dev server: the relay, then 404 for anything it passes on. */
function devServer(upstreamOrigin: string): Promise<string> {
  const relay = blockfrostRelay(`${upstreamOrigin}/api/v0`, KEY, 1);
  return serve((req, res) =>
    relay(req, res, () => {
      res.statusCode = 404;
      res.end();
    }),
  );
}

const ok = (a: Arrival, n: number, res: ServerResponse) => res.end(JSON.stringify(latest));

describe("the console's Blockfrost relay", () => {
  it("adds the key upstream, so a page's provider holds none and its cookie and origin stay on the machine", async () => {
    const api = await upstream(ok);
    const page = await devServer(api.origin);
    const provider = blockfrostThrough(`${page}/blockfrost`, 1);
    const headers = (provider as unknown as { _axiosInstance: { defaults: { headers: { common: Record<string, unknown> } } } })._axiosInstance.defaults.headers.common;
    expect(Object.keys(headers)).not.toContain("dmtr-api-key");
    expect(await provider.get("blocks/latest")).toEqual(latest);
    const raw = await fetch(`${page}/blockfrost/blocks/latest`, { headers: { cookie: "session=abc", origin: "http://100.64.0.9:5180" } });
    expect(await raw.text()).not.toContain(KEY);
    expect(api.arrivals.map((a) => [a.method, a.url, a.headers["dmtr-api-key"], a.headers.cookie, a.headers.origin])).toEqual([
      ["GET", "/api/v0/blocks/latest", KEY, undefined, undefined],
      ["GET", "/api/v0/blocks/latest", KEY, undefined, undefined],
    ]);
  });

  it("sends every page's reads on one schedule: never two in any second, however many pages ask at once", async () => {
    const api = await upstream(ok);
    const page = await devServer(api.origin);
    // Six reads at once, as from several open tabs, each its own client with
    // no pacing shared with the others: only the relay can space them.
    const reads = await Promise.all([...Array(6)].map(() => fetch(`${page}/blockfrost/blocks/latest`).then((r) => r.json())));
    expect(reads).toEqual(Array(6).fill(latest));
    expect(api.arrivals).toHaveLength(6);
    for (const { at } of api.arrivals) expect(api.arrivals.filter((u) => u.at >= at && u.at < at + 1000).length).toBe(1);
  }, 15_000);

  it("relays reads and /tx/submit only, and no path that leaves the API", async () => {
    const api = await upstream(ok);
    const page = await devServer(api.origin);
    const answers = await Promise.all([
      fetch(`${page}/blockfrost/addresses/addr_test1/utxos`, { method: "POST", body: "{}" }),
      fetch(`${page}/blockfrost/tx/submit`, { method: "DELETE" }),
      fetch(`${page}/blockfrost/..%2F..%2Fadmin`),
      fetch(`${page}/blockfrost//evil.example/x`),
    ]);
    expect(answers.map((r) => r.status)).toEqual([405, 405, 400, 400]);
    expect(api.arrivals).toEqual([]);
  });

  it("holds every request until a 429's Retry-After, then sends a read again", async () => {
    const api = await upstream((a, n, res) => {
      if (n === 1) {
        res.statusCode = 429;
        res.setHeader("retry-after", "2");
        return res.end();
      }
      res.end(JSON.stringify(latest));
    });
    const page = await devServer(api.origin);
    const answer = await fetch(`${page}/blockfrost/blocks/latest`);
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual(latest);
    expect(api.arrivals).toHaveLength(2);
    expect(api.arrivals[1]!.at - api.arrivals[0]!.at).toBeGreaterThanOrEqual(2000);
  }, 15_000);

  it("never sends a refused submit again: the 429 goes back to the page, which reconciles it by hash", async () => {
    const api = await upstream((a, n, res) => {
      res.statusCode = 429;
      res.end();
    });
    const page = await devServer(api.origin);
    const answer = await fetch(`${page}/blockfrost/tx/submit`, { method: "POST", headers: { "content-type": "application/cbor" }, body: Buffer.from(TX, "hex") });
    expect(answer.status).toBe(429);
    expect(api.arrivals.map((a) => [a.method, a.url, a.body])).toEqual([["POST", "/api/v0/tx/submit", TX]]);
  });

  it("follows no redirect, so the key never reaches where one points", async () => {
    const elsewhere = await upstream(ok);
    const api = await upstream((a, n, res) => {
      res.statusCode = 302;
      res.setHeader("location", `${elsewhere.origin}/stolen`);
      res.end();
    });
    const page = await devServer(api.origin);
    const answer = await fetch(`${page}/blockfrost/blocks/latest`);
    expect(answer.status).toBe(502);
    expect(await answer.text()).not.toContain(api.origin);
    expect(elsewhere.arrivals).toEqual([]);
  });
});
