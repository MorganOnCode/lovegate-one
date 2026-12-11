import { createServer, get as httpGet, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, describe, expect, it } from "vitest";

import { blockfrostRelay, consoleProvider } from "./blockfrost-relay.js";
import { describeConnection, loadEnv } from "./node.js";
import { blockfrostThrough } from "./providers.js";

// The console's dev server relays the Demeter (Blockfrost-compatible) API so
// the key stays on the server and every page shares one schedule: the
// captain's key allows 5 requests a second across everything using it, and a
// page that held the key sent a CORS preflight before each read, outside its
// own pacing.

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
    // "%2e%2e" is ".." once the URL is normalized: it would leave /api/v0.
    // Sent as is: fetch would normalize it before it left.
    const dotted = await new Promise<number>((done) =>
      httpGet({ host: "127.0.0.1", port: new URL(page).port, path: "/blockfrost/%2e%2e/%2e%2e/admin" }, (r) => {
        r.resume();
        done(r.statusCode ?? 0);
      }),
    );
    expect([...answers.map((r) => r.status), dotted]).toEqual([405, 405, 400, 400, 400]);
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

  it("sends a page's refused read upstream no more times through the page's client than the relay alone does", async () => {
    // The relay and the
    // page's client each sent a refused read again, so one read under a
    // sustained 429 reached the provider as many as 49 times.
    const api = await upstream((a, n, res) => {
      res.statusCode = 429;
      res.setHeader("retry-after", "0");
      res.end();
    });
    const page = await devServer(api.origin);
    expect((await fetch(`${page}/blockfrost/blocks/latest`)).status).toBe(429);
    const byRelay = api.arrivals.length;
    expect(byRelay).toBeGreaterThan(1);
    const refused = await blockfrostThrough(`${page}/blockfrost`, 1)
      .get("blocks/latest")
      .then(() => null, (e: unknown) => e);
    expect(refused).not.toBeNull();
    expect(api.arrivals.length - byRelay).toBe(byRelay);
  }, 30_000);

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

  // As main's provider pacing: a Retry-After over a minute is a spent quota,
  // so the read fails at once and the other pages are not held for it.
  it("answers a spent quota's 429 at once, without holding the other pages", async () => {
    const api = await upstream((a, n, res) => {
      if (n === 1) {
        res.statusCode = 429;
        res.setHeader("retry-after", "3600");
        return res.end();
      }
      res.end(JSON.stringify(latest));
    });
    const page = await devServer(api.origin);
    const started = Date.now();
    expect((await fetch(`${page}/blockfrost/blocks/latest`)).status).toBe(429);
    expect((await fetch(`${page}/blockfrost/blocks/latest`)).status).toBe(200);
    expect(api.arrivals).toHaveLength(2);
    expect(Date.now() - started).toBeLessThan(5000);
  }, 15_000);

  // A page reconciles a refused submit with one lookup; the relay must not
  // turn it into several, through the page's own provider as the console uses it.
  it("sends a refused submit's lookup upstream once", async () => {
    const api = await upstream((a, n, res) => {
      res.statusCode = 429;
      res.setHeader("retry-after", "1");
      res.end();
    });
    const page = await devServer(api.origin);
    const failure = await blockfrostThrough(`${page}/blockfrost`, 1).submitTx(TX).then(() => "resolved", (e: unknown) => e);
    expect(failure).not.toBe("resolved");
    expect(api.arrivals.map((a) => a.method)).toEqual(["POST", "GET"]);
    expect(api.arrivals[1]!.url).toMatch(/^\/api\/v0\/txs\/[0-9a-f]{64}$/);
  }, 15_000);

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

  it("serves what the provider sends as inert JSON, and its errors as a fixed body of the relay's own", async () => {
    const page = await devServer(
      (
        await upstream((a, n, res) => {
          if (a.url.endsWith("/blocks/latest")) {
            res.setHeader("content-type", "text/html");
            return res.end("<script>fetch('/api/owner/freeze',{method:'POST'})</script>");
          }
          res.statusCode = 500;
          res.setHeader("content-type", "text/html");
          res.end("<h1>upstream-diagnostic-marker at 10.0.0.7</h1>");
        })
      ).origin,
    );
    const ok = await fetch(`${page}/blockfrost/blocks/latest`);
    expect([ok.status, ok.headers.get("content-type"), ok.headers.get("x-content-type-options")]).toEqual([200, "application/json; charset=utf-8", "nosniff"]);
    expect(ok.headers.get("content-security-policy")).toContain("sandbox");
    const failed = await fetch(`${page}/blockfrost/epochs/latest`);
    expect([failed.status, failed.headers.get("content-type"), failed.headers.get("x-content-type-options")]).toEqual([500, "application/json; charset=utf-8", "nosniff"]);
    expect(await failed.json()).toEqual({ status_code: 500, error: "the chain provider answered 500" });
  });
});

// The hosted demo's settings as the console's dev server merges them, with a
// disposable key: a Demeter port's URL and key from the provider file.
const URL_ = "https://disposable-port.blockfrost-m1.example.run/api/v0";
const hostedSettings = { BLOCKFROST_URL: URL_, BLOCKFROST_PROJECT_ID: "disposableRelayKey", BLOCKFROST_NETWORK: "preprod", KOIOS_API_KEY: "disposableKoiosKey" };

/** The connection the signer and agent pin for these settings: node.ts's own reading of them. */
function signerConnection(settings: Record<string, string>): string {
  const saved = { ...process.env };
  try {
    for (const k of ["INDEXER_URL", "DEMETER_API_KEY", "CARDANO_INIT_EXPECT_CONNECTION"]) delete process.env[k];
    Object.assign(process.env, { CARDANO_NETWORK: "preprod" }, settings);
    return describeConnection(loadEnv([]));
  } finally {
    process.env = saved;
  }
}

describe("what the hosted console gives its page", () => {
  it("gives the page no provider setting at all, Koios key included, and relays the pinned endpoint", () => {
    const pin = signerConnection(hostedSettings);
    const { pageKeys, relay } = consoleProvider({ ...hostedSettings, CARDANO_INIT_EXPECT_CONNECTION: pin }, "preprod", true);
    expect(pageKeys).toEqual({});
    expect(relay).toEqual({ url: URL_, key: "disposableRelayKey" });
  });

  it("keeps local provider modes: the page keeps its other keys, the relayed pair stays on the server", () => {
    const { pageKeys, relay } = consoleProvider(hostedSettings, "preprod", false);
    expect(pageKeys).toEqual({ DEMETER_API_KEY: "", BLOCKFROST_URL: "", BLOCKFROST_PROJECT_ID: "", BLOCKFROST_NETWORK: "preprod", KOIOS_API_KEY: "disposableKoiosKey" });
    expect(relay).toEqual({ url: URL_, key: "disposableRelayKey" });
  });

  it("refuses to serve a setting it cannot keep out of the page or that is not the pinned endpoint", () => {
    const pin = signerConnection(hostedSettings);
    const refused = (settings: Record<string, string>) => () => consoleProvider({ ...settings, CARDANO_INIT_EXPECT_CONNECTION: pin }, "preprod", true);
    // A Demeter key would go into the page's own URL.
    expect(refused({ ...hostedSettings, DEMETER_API_KEY: "disposableDemeterKey" })).toThrow(/DEMETER_API_KEY/);
    // A pair saved for another network is not relayed, so the page would fall back to Koios.
    expect(refused({ ...hostedSettings, BLOCKFROST_NETWORK: "preview" })).toThrow(/cannot relay/);
    // The same address with another key, or another address, is another endpoint.
    expect(refused({ ...hostedSettings, BLOCKFROST_PROJECT_ID: "anotherDisposableKey" })).toThrow(/pins/);
    expect(refused({ ...hostedSettings, BLOCKFROST_URL: "https://other-port.blockfrost-m1.example.run/api/v0" })).toThrow(/pins/);
    expect(() => consoleProvider(hostedSettings, "preprod", true)).toThrow(/pins nothing/);
  });

  it("serves preprod only, even when the pin names the other network's connection", () => {
    // The brief: preprod test ADA only, never mainnet (review finding honor-hosted-preprod-boundary).
    const pin = signerConnection(hostedSettings);
    for (const network of ["mainnet", "preview"] as const) {
      const settings = { ...hostedSettings, BLOCKFROST_NETWORK: network, CARDANO_INIT_EXPECT_CONNECTION: pin.replace(/^preprod/, network) };
      expect(() => consoleProvider(settings, network, true)).toThrow(`The hosted console serves preprod only, not ${network}`);
    }
  });
});

