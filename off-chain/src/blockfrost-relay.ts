// A same-origin relay to a Blockfrost-compatible API for the console's dev
// server. Node-only.
//
// The key is added here, so it never reaches a browser, and every page's
// requests leave on this one schedule, so the key's total does not grow with
// the number of open tabs. Same-origin requests need no CORS preflight, so
// what the pages ask for is all the API receives.

import type { IncomingMessage, ServerResponse } from "node:http";

import { describeProvider, type ProviderConfig } from "./provider-env.js";
import { blockfrostUrlServes, httpsBaseUrl, requestRate, retryAfterMs } from "./providers.js";

/** The prefix the relay answers under. */
export const RELAY_PREFIX = "/blockfrost";

const RETRIES_ON_429 = 6;
// As providers.ts: a longer Retry-After is a spent quota, answered at once
// without holding the other pages' requests for it.
const LONGEST_RETRY_AFTER_MS = 60_000;
/** A page's header for a read it must see answered once, such as a refused submit's lookup. */
export const ONCE_HEADER = "x-relay-once";
// A signed transaction is at most 16 KiB; its hex or CBOR body fits well under this.
const MAX_SUBMIT_BYTES = 64 * 1024;
// Answer headers a page may see; no cookie or provider diagnostics header.
// The relay answers on the console's own origin, which the owner signer
// trusts: whatever the provider sends is served as inert JSON, never as a
// document a browser would run, and an error is a fixed body of our own.
const INERT_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "x-content-type-options": "nosniff",
  // frame-ancestors too: this policy replaces the console's own on these answers.
  "content-security-policy": "default-src 'none'; sandbox; frame-ancestors 'none'",
  "x-frame-options": "DENY",
};

const PROVIDER_KEYS = ["DEMETER_API_KEY", "BLOCKFROST_PROJECT_ID", "BLOCKFROST_URL", "BLOCKFROST_NETWORK", "KOIOS_API_KEY"] as const;
type Network = "preview" | "preprod" | "mainnet";

/**
 * What the console's dev server gives its page and relays for it, from the
 * merged settings. `hosted` is the private demo (an owner signer behind the
 * console): its page gets no provider setting at all, its network must be
 * preprod, its configuration must be one the console can serve without a key
 * in the page (a BLOCKFROST_URL through the relay, or Koios through /koios),
 * and that connection must be the one CARDANO_INIT_EXPECT_CONNECTION pins for
 * the signer and agent; anything else stops the server before it serves or
 * sends a request. Local use keeps every provider mode, with the relay where a
 * BLOCKFROST_URL applies.
 */
export function consoleProvider(
  env: Record<string, string | undefined>,
  network: Network,
  hosted: boolean,
): { pageKeys: Record<string, string>; relay: { url: string; key: string } | null } {
  const keys: Record<string, string> = Object.fromEntries(PROVIDER_KEYS.map((k) => [k, (env[k] ?? "").trim()]));
  const relayable =
    !keys.DEMETER_API_KEY && keys.BLOCKFROST_URL !== "" && keys.BLOCKFROST_PROJECT_ID !== "" && blockfrostUrlServes(keys.BLOCKFROST_NETWORK, network);
  const relay = relayable ? { url: httpsBaseUrl(keys.BLOCKFROST_URL), key: keys.BLOCKFROST_PROJECT_ID } : null;
  if (!hosted) {
    if (relay) keys.BLOCKFROST_URL = keys.BLOCKFROST_PROJECT_ID = "";
    return { pageKeys: keys, relay };
  }
  // The hosted demo spends test ADA only: it serves preprod and nothing else.
  if (network !== "preprod") throw new Error(`The hosted console serves preprod only, not ${network}`);
  if (keys.DEMETER_API_KEY) throw new Error("The hosted console cannot keep DEMETER_API_KEY out of the page; use BLOCKFROST_URL with its key instead");
  if (!relay && (keys.BLOCKFROST_URL || keys.BLOCKFROST_PROJECT_ID)) {
    throw new Error(`The hosted console cannot relay this Blockfrost setting for ${network}: it needs BLOCKFROST_URL, its key and a matching BLOCKFROST_NETWORK`);
  }
  const config: ProviderConfig = relay
    ? { kind: "blockfrost-url", ...relay }
    : { kind: "koios", network, ...(keys.KOIOS_API_KEY ? { token: keys.KOIOS_API_KEY } : {}) };
  const connection = `${network} via ${describeProvider(config)}`;
  const pinned = (env.CARDANO_INIT_EXPECT_CONNECTION ?? "").trim();
  if (pinned !== connection) {
    throw new Error(`The hosted console reaches ${connection}, but CARDANO_INIT_EXPECT_CONNECTION pins ${pinned || "nothing"}; stopping`);
  }
  return { pageKeys: {}, relay };
}

/**
 * Answers a page on the console's origin with a provider's answer, inertly:
 * a success as JSON with nosniff and a sandboxing policy, anything else as a
 * fixed body of our own carrying only the status and a usable Retry-After.
 */
export function answerInertly(res: ServerResponse, status: number, body: Buffer, retryAfter: string | undefined): void {
  if (status >= 200 && status < 300) {
    res.writeHead(status, INERT_HEADERS);
    res.end(body);
    return;
  }
  const wait = retryAfterMs(retryAfter, Date.now());
  res.writeHead(status, { ...INERT_HEADERS, ...(wait !== null ? { "retry-after": String(Math.ceil(wait / 1000)) } : {}) });
  res.end(JSON.stringify({ status_code: status, error: `the chain provider answered ${status}` }));
}

export type Relay = (req: IncomingMessage, res: ServerResponse, next: () => void) => void;

/**
 * The relay for `base` (an absolute URL the caller has checked) with `key`,
 * sending at most `maxPerSecond` requests a second (above 0, at most 1).
 * It answers GET for any API path and POST only for /tx/submit. A 429 holds
 * every request until its Retry-After, unless that is over a minute (a spent
 * quota, answered at once); a read is sent again, a submit is not: its answer
 * goes back to the page, which reconciles it by the transaction's hash with
 * one lookup marked ONCE_HEADER, which is not sent again either
 * (providers.ts).
 */
export function blockfrostRelay(base: string, key: string, maxPerSecond: number, send: typeof fetch = fetch): Relay {
  const gapMs = 1100 / requestRate(maxPerSecond, 1);
  const upstream = base.replace(/\/$/, "");
  const api = new URL(`${upstream}/`);
  let turn = Promise.resolve();
  let lastSent = Number.NEGATIVE_INFINITY;
  let holdUntil = 0;

  // One request at a time, each no sooner than one gap after the previous one
  // actually left and not before a 429's hold ends (re-read after each wait).
  const paced = <T>(work: () => Promise<T>): Promise<T> => {
    const mine = turn.then(async () => {
      for (let wait; (wait = Math.max(lastSent + gapMs, holdUntil) - Date.now()) > 0; ) {
        await new Promise((r) => setTimeout(r, wait));
      }
      lastSent = Date.now();
    });
    turn = mine.catch(() => {});
    return mine.then(work);
  };

  return (req, res, next) => {
    const url = req.url ?? "";
    if (url !== RELAY_PREFIX && !url.startsWith(`${RELAY_PREFIX}/`)) return next();
    const path = url.slice(RELAY_PREFIX.length);
    const refuse = (status: number, error: string) => {
      res.writeHead(status, INERT_HEADERS);
      res.end(JSON.stringify({ status_code: status, error }));
    };
    // An API path only: no scheme, host, "//" or ".." can move the request
    // off the API, and once the URL is normalized ("%2e%2e" is "..") it must
    // still sit under the API's base path.
    if (!/^\/[A-Za-z0-9_\-./?=&%,:]*$/.test(path) || path.includes("//") || path.includes("..")) return refuse(400, "not an API path");
    const target = new URL(`${upstream}${path}`);
    if (target.origin !== api.origin || !target.pathname.startsWith(api.pathname)) return refuse(400, "not an API path");
    const submit = req.method === "POST" && path === "/tx/submit";
    if (req.method !== "GET" && !submit) return refuse(405, "only reads and /tx/submit are relayed");

    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size <= MAX_SUBMIT_BYTES) chunks.push(c);
    });
    req.on("end", () => {
      if (size > MAX_SUBMIT_BYTES) return refuse(413, "too large for a transaction");
      const headers: Record<string, string> = { "dmtr-api-key": key, accept: String(req.headers.accept ?? "application/json") };
      if (submit) headers["content-type"] = String(req.headers["content-type"] ?? "application/cbor");
      const body = submit ? Buffer.concat(chunks) : undefined;
      const once = submit || req.headers[ONCE_HEADER] === "1";
      const attempt = async (tries: number): Promise<Response> => {
        // A redirect would carry the key to wherever it points.
        const answer = await paced(() => send(target.href, { method: req.method, headers, body, redirect: "error" }));
        if (answer.status !== 429) return answer;
        const asked = retryAfterMs(answer.headers.get("retry-after") ?? undefined, Date.now());
        const spentQuota = asked !== null && asked > LONGEST_RETRY_AFTER_MS;
        if (!spentQuota) holdUntil = Math.max(holdUntil, Date.now() + (asked ?? 1000 * 2 ** tries));
        if (once || spentQuota || tries >= RETRIES_ON_429) return answer;
        await answer.arrayBuffer();
        return attempt(tries + 1);
      };
      attempt(0)
        .then(async (answer) => {
          // The page's reads and its submit reconciliation decide on the
          // status and Retry-After alone, never on the provider's words.
          answerInertly(res, answer.status, Buffer.from(await answer.arrayBuffer()), answer.headers.get("retry-after") ?? undefined);
        })
        // Only a category: a network error's text can name the upstream address, which holds the key on some hosts.
        .catch(() => refuse(502, "the chain provider could not be reached"));
    });
  };
}
