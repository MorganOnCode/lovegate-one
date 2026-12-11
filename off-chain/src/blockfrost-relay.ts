// A same-origin relay to a Blockfrost-compatible API for the console's dev
// server. Node-only.
//
// The key is added here, so it never reaches a browser, and every page's
// requests leave on this one schedule, so the key's total does not grow with
// the number of open tabs. Same-origin requests need no CORS preflight, so
// what the pages ask for is all the API receives.

import type { IncomingMessage, ServerResponse } from "node:http";

import { requestRate, retryAfterMs } from "./providers.js";

export { blockfrostUrlServes, httpsBaseUrl } from "./providers.js";

/** The prefix the relay answers under. */
export const RELAY_PREFIX = "/blockfrost";

const RETRIES_ON_429 = 6;
// A signed transaction is at most 16 KiB; its hex or CBOR body fits well under this.
const MAX_SUBMIT_BYTES = 64 * 1024;
// Answer headers a page may see; no cookie or provider diagnostics header.
const ANSWER_HEADERS = ["content-type", "retry-after"];

export type Relay = (req: IncomingMessage, res: ServerResponse, next: () => void) => void;

/**
 * The relay for `base` (an absolute URL the caller has checked) with `key`,
 * sending at most `maxPerSecond` requests a second (above 0, at most 1).
 * It answers GET for any API path and POST only for /tx/submit. A 429 holds
 * every request until its Retry-After; a read is sent again, a submit is not:
 * its answer goes back to the page, which reconciles it by the transaction's
 * hash (providers.ts).
 */
export function blockfrostRelay(base: string, key: string, maxPerSecond: number, send: typeof fetch = fetch): Relay {
  const gapMs = 1100 / requestRate(maxPerSecond, 1);
  const upstream = base.replace(/\/$/, "");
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
      res.statusCode = status;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ error }));
    };
    // An API path only: no scheme, host, "//" or ".." can move the request off the API.
    if (!/^\/[A-Za-z0-9_\-./?=&%,:]*$/.test(path) || path.includes("//") || path.includes("..")) return refuse(400, "not an API path");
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
      const attempt = async (tries: number): Promise<Response> => {
        // A redirect would carry the key to wherever it points.
        const answer = await paced(() => send(`${upstream}${path}`, { method: req.method, headers, body, redirect: "error" }));
        if (answer.status !== 429) return answer;
        const asked = retryAfterMs(answer.headers.get("retry-after") ?? undefined, Date.now());
        holdUntil = Math.max(holdUntil, Date.now() + (asked ?? 1000 * 2 ** tries));
        if (submit || tries >= RETRIES_ON_429) return answer;
        await answer.arrayBuffer();
        return attempt(tries + 1);
      };
      attempt(0)
        .then(async (answer) => {
          const bytes = Buffer.from(await answer.arrayBuffer());
          res.statusCode = answer.status;
          for (const name of ANSWER_HEADERS) {
            const value = answer.headers.get(name);
            if (value !== null) res.setHeader(name, value);
          }
          res.end(bytes);
        })
        // Only a category: a network error's text can name the upstream address, which holds the key on some hosts.
        .catch(() => refuse(502, "the chain provider could not be reached"));
    });
  };
}
