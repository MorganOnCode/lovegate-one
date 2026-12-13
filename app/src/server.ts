import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync, existsSync, statSync } from "node:fs";
import { dirname, join, extname, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { queueRow } from "agentic-defi-off-chain";
import { blockfrostRelay, RELAY_PREFIX, type Relay } from "agentic-defi-off-chain/blockfrost-relay";
import { fundOnDevnet, resolveNetwork, type ChainProvider } from "agentic-defi-off-chain/node";

import { lovelaceToAda, previewLossLimit } from "./shared/loss.js";
import { PRICE_USD_PER_AGENT } from "./shared/price.js";
import { loadConfig, PRODUCT, tokenHash, type AppConfig } from "./config.js";
import {
  accountByAddress,
  accountById,
  accountIdForSession,
  agentById,
  agentByTokenHash,
  approvalById,
  deleteSession,
  insertAccount,
  insertActivity,
  insertAgent,
  insertApproval,
  listActivity,
  listAgents,
  listApprovals,
  openDb,
  putNonce,
  sweepNonces,
  putSession,
  readChain,
  readProtocol,
  setAgentToken,
  setApprovalStatus,
  setAccountName,
  setEmail,
  takeNonce,
  writeChain,
  writeProtocol,
  type Account,
  type ChainRecord,
} from "./db.js";
import { DEMO_ONLY, WIZARD_DEPOSITS } from "./shared/session.js";
import { paymentAddress, paymentKeyHash, verifySignData } from "./verify.js";

const here = dirname(fileURLToPath(import.meta.url));
const clientDir = join(here, "client");
// The homepage is plain files with no build step; the React client is served under APP_BASE.
const homeDir = resolve(here, "..", "home");
const APP_BASE = "/app/";
const SHORT_ROUTES: Record<string, string> = { "/dashboard": "dashboard", "/onboarding": "setup" };
const APP_ROUTES = new Set(["/agents", "/budget", "/approvals", "/activity", "/plan", "/settings"]);
const SESSION_MS = 12 * 60 * 60 * 1000;
const NONCE_MS = 10 * 60 * 1000;
// At most this many unfinished sign-in challenges are stored at once (each lives NONCE_MS).
const MAX_OPEN_NONCES = 10_000;
// One requester may hold at most this many open at once, so it cannot use up the rest for everyone else.
const MAX_NONCES_PER_SOURCE = 20;
const HEX64 = /^[0-9a-f]{64}$/;
const KEY_HASH = /^[0-9a-f]{56}$/;
const AGENT_NAME = /^[a-z0-9][a-z0-9-]{0,40}$/;
const ACCOUNT_NAME_MAX = 60;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// publicOrigin is the https address people reach this server at, behind a proxy that ends TLS.
// Without it the request's own address is used, which suits loopback development only.
// trustedProxyHeader names the header a proxy in front sets to the visitor's address; only
// trust one that overwrites any value the visitor sent (Cloudflare's CF-Connecting-IP does).
type Ctx = { config: AppConfig; db: ReturnType<typeof openDb>; publicOrigin: string | null; trustedProxyHeader: string | null; relay: Relay | null; demoToken?: string };

export function start(opts: { port: number; dbPath: string; config?: AppConfig; serveClient?: boolean; publicOrigin?: string; trustedProxyHeader?: string }): Promise<{ url: string; close: () => Promise<void> }> {
  const publicOrigin = opts.publicOrigin ? new URL(opts.publicOrigin) : null;
  if (publicOrigin && publicOrigin.protocol !== "https:") throw new Error("APP_PUBLIC_ORIGIN must be an https address");
  const config = opts.config ?? loadConfig();
  // One relay per server, so every page's chain reads share one pace under the key's limit.
  const relay = config.relay ? blockfrostRelay(config.relay.url, config.relay.key, 1) : null;
  const ctx: Ctx = { config, db: openDb(opts.dbPath), publicOrigin: publicOrigin?.origin ?? null, trustedProxyHeader: opts.trustedProxyHeader?.toLowerCase() || null, relay };
  const server = createServer((req, res) => {
    handle(ctx, req, res, opts.serveClient !== false).catch((err) => {
      const message = err instanceof Error ? err.message : "Request failed";
      send(res, 500, { error: message });
    });
  });
  return new Promise((resolve) => {
    server.listen(opts.port, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : opts.port;
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise((done, fail) => server.close((err) => (err ? fail(err) : done()))),
      });
    });
  });
}

async function handle(ctx: Ctx, req: IncomingMessage, res: ServerResponse, serveClient: boolean): Promise<void> {
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "127.0.0.1"}`);
  const path = url.pathname;
  if (path.startsWith("/api/")) {
    await api(ctx, req, res, path, url);
    return;
  }
  if (path === RELAY_PREFIX || path.startsWith(`${RELAY_PREFIX}/`)) {
    // Only a signed-in owner's page reaches the chain through the server's key.
    if (!ctx.relay) return send(res, 404, { error: "Not found" });
    if (!currentAccount(ctx, req)) return send(res, 401, { error: "Sign in with your wallet" });
    // The demo session needs no signature, so through the server's provider key it may only read.
    if (isDemo(req) && req.method !== "GET") return send(res, 403, { error: DEMO_ONLY });
    ctx.relay(req, res, () => send(res, 404, { error: "Not found" }));
    return;
  }
  if (!serveClient) {
    send(res, 404, { error: "Not found" });
    return;
  }
  // A recording copy of the dashboard with staged numbers, a plain page in home/; checked first so no client route claims it.
  if (/^\/dashboard\/animated\/?$/.test(path) && serveFile(res, homeDir, "dashboard/animated/index.html")) return;
  // The client's routes lived at the root before the homepage took it; old bookmarks still land in the app.
  // React Router matched them ignoring case and a trailing slash, so the redirect does too.
  const legacy = path.toLowerCase().replace(/\/+$/, "");
  // Short addresses for the hosted demo: /dashboard opens the dashboard and /onboarding the setup wizard.
  const short = SHORT_ROUTES[legacy];
  if (short) {
    res.writeHead(302, { location: `${APP_BASE}${short}${url.search}` });
    res.end();
    return;
  }
  if (path === APP_BASE.slice(0, -1) || APP_ROUTES.has(legacy)) {
    res.writeHead(301, { location: `${APP_BASE}${APP_ROUTES.has(legacy) ? legacy.slice(1) : ""}${url.search}` });
    res.end();
    return;
  }
  if (path.startsWith(APP_BASE)) {
    if (serveFile(res, clientDir, path.slice(APP_BASE.length))) return;
    // Any other path under the app is a client route, which the React router draws.
    if (serveFile(res, clientDir, "index.html")) return;
    send(res, 404, { error: "The client is not built yet" });
    return;
  }
  if (serveFile(res, homeDir, path === "/" ? "index.html" : path.slice(1))) return;
  // The same 404.html is the GitHub Pages copy's missing-page answer, so both point visitors to the backup.
  if (serveFile(res, homeDir, "404.html", 404)) return;
  send(res, 404, { error: "Not found" });
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
};

function serveFile(res: ServerResponse, root: string, file: string, status = 200): boolean {
  const full = resolve(root, file);
  // resolve() folds "..", so a path that leaves the root fails this prefix check.
  if (!full.startsWith(root + sep) || !existsSync(full) || !statSync(full).isFile()) return false;
  res.writeHead(status, { "content-type": TYPES[extname(full)] ?? "application/octet-stream" });
  res.end(readFileSync(full));
  return true;
}

async function api(ctx: Ctx, req: IncomingMessage, res: ServerResponse, path: string, url: URL): Promise<void> {
  if (req.method === "GET" && path === "/api/health") return send(res, 200, { ok: true, product: PRODUCT });
  if (req.method === "GET" && path === "/api/config") return send(res, 200, publicConfig(ctx, url));
  if (req.method === "GET" && path === "/api/loss-limit") return loss(res, url);
  if (req.method === "POST" && path === "/api/session/nonce") return nonce(ctx, req, res);
  if (req.method === "POST" && path === "/api/session") return session(ctx, req, res);
  if (req.method === "POST" && path === "/api/session/demo") return demoSession(ctx, res);
  if (req.method === "GET" && path === "/api/session") {
    const current = currentAccount(ctx, req);
    return send(res, 200, { account: current && accountView(current, isDemo(req)), demo: Boolean(current) && isDemo(req) });
  }
  if (req.method === "DELETE" && path === "/api/session") return signOut(ctx, req, res);
  if (req.method === "POST" && path === "/api/approvals") return postApproval(ctx, req, res);
  if (req.method === "GET" && path === "/api/agent/deployment") return agentDeployment(ctx, req, res);

  const account = currentAccount(ctx, req);
  if (!account) return send(res, 401, { error: "Sign in with your wallet" });
  // The demo wallet is shared by every visitor, so its session only reads.
  if (isDemo(req) && req.method !== "GET") return send(res, 403, { error: DEMO_ONLY });
  if (req.method === "GET" && path === "/api/me") return send(res, 200, accountView(account, isDemo(req)));
  if (req.method === "PATCH" && path === "/api/me") return patchMe(ctx, req, res, account);
  if (req.method === "GET" && path === "/api/overview") return overview(ctx, res, account, isDemo(req));
  if (req.method === "GET" && path === "/api/agents") return send(res, 200, { agents: listAgents(ctx.db, account.id).map(publicAgent) });
  if (req.method === "POST" && path === "/api/agents") return addAgent(ctx, req, res, account, url);
  if (req.method === "GET" && path === "/api/approvals") return send(res, 200, { approvals: listApprovals(ctx.db, account.id).map(publicApproval) });
  if (req.method === "GET" && path === "/api/activity") return send(res, 200, { activity: listActivity(ctx.db, account.id) });

  const agentConnect = /^\/api\/agents\/([^/]+)\/connect$/.exec(path);
  if (req.method === "POST" && agentConnect) return rotateToken(ctx, req, res, account, agentConnect[1]!, url);
  const decline = /^\/api\/approvals\/([^/]+)\/decline$/.exec(path);
  if (req.method === "POST" && decline) return declineApproval(ctx, res, account, decline[1]!);
  const submitted = /^\/api\/approvals\/([^/]+)\/submitted$/.exec(path);
  if (req.method === "POST" && submitted) return markSubmitted(ctx, req, res, account, submitted[1]!);
  if (req.method === "POST" && path === "/api/chain/protocol") return recordProtocol(ctx, req, res, account);
  if (req.method === "POST" && path === "/api/chain/fleet") return recordFleet(ctx, req, res, account);
  if (req.method === "POST" && path === "/api/chain/vault") return recordVault(ctx, req, res, account);
  if (req.method === "POST" && path === "/api/chain/closed") return recordClosed(ctx, req, res, account);
  if (req.method === "POST" && path === "/api/chain/note") return recordNote(ctx, req, res, account);
  if (req.method === "POST" && path === "/api/devnet/fund") return fundSession(ctx, req, res, account);
  send(res, 404, { error: "Not found" });
}

function publicConfig(ctx: Ctx, url: URL) {
  return {
    product: PRODUCT,
    network: networkKey(ctx),
    networkId: ctx.config.env.networkId,
    chainWrites: ctx.config.chainWrites,
    reason: ctx.config.reason,
    indexerUrl: ctx.config.indexerUrl,
    relayUrl: ctx.relay ? RELAY_PREFIX : null,
    operatorAddress: ctx.config.operatorAddress ?? null,
    demo: Boolean(ctx.config.demoAddress),
    priceUsdPerAgent: PRICE_USD_PER_AGENT,
    origin: originOf(ctx, url),
  };
}

function loss(res: ServerResponse, url: URL): void {
  try {
    const now = Number(url.searchParams.get("now"));
    const lovelace = previewLossLimit({
      maxSpendAda: Number(url.searchParams.get("maxSpendAda")),
      periodHours: Number(url.searchParams.get("periodHours")),
      expiryDays: Number(url.searchParams.get("expiryDays")),
      floatAda: Number(url.searchParams.get("floatAda")),
      now,
    });
    send(res, 200, { lovelace: lovelace.toString(), ada: lovelaceToAda(lovelace) });
  } catch (err) {
    send(res, 400, { error: err instanceof Error ? err.message : "Bad loss-limit query" });
  }
}

async function nonce(ctx: Ctx, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const body = await readBody(req);
  if (hasSecretField(body)) return send(res, 400, { error: "The server does not take a key" });
  const raw = stringField(body, "address");
  if (!raw) return send(res, 400, { error: "address is required" });
  let address: string;
  try {
    address = paymentAddress(raw);
    paymentKeyHash(address);
  } catch {
    return send(res, 400, { error: "That is not a payment address" });
  }
  const now = Date.now();
  const source = sourceOf(ctx, req);
  const open = sweepNonces(ctx.db, now, source);
  if (open.open >= MAX_OPEN_NONCES || open.fromSource >= MAX_NONCES_PER_SOURCE) {
    return send(res, 429, { error: "Too many sign-ins are in progress. Try again in a few minutes." });
  }
  const id = randomBytes(16).toString("hex");
  putNonce(ctx.db, id, address, now + NONCE_MS, source);
  send(res, 200, { nonce: id, message: signMessage(id) });
}

async function session(ctx: Ctx, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const body = await readBody(req);
  if (hasSecretField(body)) return send(res, 400, { error: "The server does not take a key" });
  const raw = stringField(body, "address");
  const nonce = stringField(body, "nonce");
  const signature = stringField(body, "signature");
  const key = stringField(body, "key");
  if (!raw || !nonce || !signature || !key) return send(res, 400, { error: "address, nonce, signature and key are required" });
  let address: string;
  try {
    address = paymentAddress(raw);
  } catch {
    return send(res, 400, { error: "That is not a payment address" });
  }
  const stored = takeNonce(ctx.db, nonce);
  if (!stored || stored.address !== address || stored.expiresAt <= Date.now()) return send(res, 401, { error: "That sign-in challenge has expired" });
  const payload = Buffer.from(signMessage(nonce), "utf8").toString("hex");
  if (!(await verifySignData(address, payload, { signature, key }))) return send(res, 401, { error: "The wallet signature does not match this address" });
  let account = accountByAddress(ctx.db, address);
  if (!account) {
    account = { id: randomBytes(16).toString("hex"), address, paymentKeyHash: paymentKeyHash(address), email: null, name: null };
    insertAccount(ctx.db, account);
  }
  const token = randomBytes(32).toString("hex");
  putSession(ctx.db, token, account.id, Date.now() + SESSION_MS);
  res.setHeader("set-cookie", `session=${token}; ${cookieFlags(ctx)}; Max-Age=${SESSION_MS / 1000}`);
  send(res, 200, publicAccount(account));
}

const DEMO_PREFIX = "demo.";
const DEMO_COOKIE_MS = 60 * 60 * 1000;

function isDemo(req: IncomingMessage): boolean {
  return cookie(req, "session")?.startsWith(DEMO_PREFIX) ?? false;
}

// Anyone may open the demo wallet, so its view leaves out the owner's email.
function accountView(account: Account, demo: boolean) {
  const view = publicAccount(account);
  return demo ? { ...view, email: null, demo: true } : view;
}

function demoSession(ctx: Ctx, res: ServerResponse): void {
  const raw = ctx.config.demoAddress;
  if (!raw) return send(res, 404, { error: "This server has no demo wallet" });
  // Every visitor shares one demo session, so entering the demo never adds a session row per call.
  const demoToken = ctx.demoToken;
  // A visitor's cookie lasts an hour, so the shared session is reused only while an hour of it remains.
  const sharedId = demoToken ? accountIdForSession(ctx.db, demoToken, Date.now() + DEMO_COOKIE_MS) : null;
  const shared = sharedId ? accountById(ctx.db, sharedId) : null;
  if (demoToken && shared) {
    res.setHeader("set-cookie", `session=${demoToken}; ${cookieFlags(ctx)}; Max-Age=${DEMO_COOKIE_MS / 1000}`);
    return send(res, 200, { account: accountView(shared, true), demo: true });
  }
  const address = paymentAddress(raw);
  let account = accountByAddress(ctx.db, address);
  if (!account) {
    account = { id: randomBytes(16).toString("hex"), address, paymentKeyHash: paymentKeyHash(address), email: null, name: null };
    insertAccount(ctx.db, account);
  }
  const token = DEMO_PREFIX + randomBytes(32).toString("hex");
  ctx.demoToken = token;
  putSession(ctx.db, token, account.id, Date.now() + SESSION_MS);
  res.setHeader("set-cookie", `session=${token}; ${cookieFlags(ctx)}; Max-Age=${DEMO_COOKIE_MS / 1000}`);
  send(res, 200, { account: accountView(account, true), demo: true });
}

function signOut(ctx: Ctx, req: IncomingMessage, res: ServerResponse): void {
  const token = cookie(req, "session");
  // Leaving the demo clears only this visitor's cookie; the shared demo session stays for the others.
  if (token && !token.startsWith(DEMO_PREFIX)) deleteSession(ctx.db, token);
  res.setHeader("set-cookie", `session=; ${cookieFlags(ctx)}; Max-Age=0`);
  send(res, 200, { ok: true });
}

async function patchMe(ctx: Ctx, req: IncomingMessage, res: ServerResponse, account: Account): Promise<void> {
  const body = await readBody(req);
  if (hasSecretField(body)) return send(res, 400, { error: "The server does not take a key" });
  if (!("email" in body) && !("name" in body)) return send(res, 400, { error: "email or name is required" });
  let next = account;
  if ("name" in body) {
    const name = body.name;
    if (name !== null && (typeof name !== "string" || name.trim().length === 0 || name.trim().length > ACCOUNT_NAME_MAX)) {
      return send(res, 400, { error: `Name the account in 1 to ${ACCOUNT_NAME_MAX} characters` });
    }
    next = { ...next, name: typeof name === "string" ? name.trim() : null };
  }
  if ("email" in body) {
    const email = body.email;
    if (email === null || email === "") next = { ...next, email: null };
    else if (typeof email !== "string" || !EMAIL.test(email) || email.length > 200) return send(res, 400, { error: "That email is not usable" });
    else next = { ...next, email };
  }
  if (next.name !== account.name) setAccountName(ctx.db, account.id, next.name);
  if (next.email !== account.email) setEmail(ctx.db, account.id, next.email);
  send(res, 200, publicAccount(next));
}

async function overview(ctx: Ctx, res: ServerResponse, account: Account, demo: boolean): Promise<void> {
  const record = readChain(ctx.db, account.id, networkKey(ctx));
  const protocol = readProtocol(ctx.db, networkKey(ctx));
  const open = listApprovals(ctx.db, account.id, "open");
  send(res, 200, {
    account: accountView(account, demo),
    chainWrites: ctx.config.chainWrites,
    reason: ctx.config.reason,
    protocol,
    fleet: record.fleet,
    vaults: record.vaults,
    txs: record.txs,
    openApprovals: open.length,
    agents: listAgents(ctx.db, account.id).map(publicAgent),
    networkClock: ctx.config.provider ? await networkClock(ctx) : null,
    ownerLovelace: ctx.config.chainWrites ? await ownerLovelace(ctx, account.address) : null,
  });
}

// The setup checklist asks whether the owner can pay for the launch. A read
// that fails leaves the figure unknown (null), never zero.
async function ownerLovelace(ctx: Ctx, address: string): Promise<string | null> {
  try {
    const utxos = await ctx.config.provider!.fetchAddressUTxOs(address);
    let total = 0n;
    for (const u of utxos) for (const a of u.output.amount) if (a.unit === "lovelace") total += BigInt(a.quantity);
    return total.toString();
  } catch {
    return null;
  }
}

async function addAgent(ctx: Ctx, req: IncomingMessage, res: ServerResponse, account: Account, url: URL): Promise<void> {
  const body = await readBody(req);
  if (hasSecretField(body)) return send(res, 400, { error: "Register the key hash only. The mnemonic stays on the agent's machine." });
  const name = stringField(body, "name");
  const keyHash = stringField(body, "keyHash");
  const floatAddress = stringField(body, "floatAddress");
  if (!name || !AGENT_NAME.test(name)) return send(res, 400, { error: "Name the agent with letters, numbers and hyphens" });
  if (!keyHash || !KEY_HASH.test(keyHash)) return send(res, 400, { error: "keyHash must be the 56-character payment key hash keygen prints" });
  if (!floatAddress || !floatAddress.startsWith("addr")) return send(res, 400, { error: "floatAddress must be the address keygen prints" });
  const token = randomBytes(32).toString("hex");
  const agent = {
    id: randomBytes(16).toString("hex"),
    accountId: account.id,
    name,
    keyHash,
    floatAddress,
    tokenHash: tokenHash(token),
    createdAt: new Date().toISOString(),
  };
  try {
    insertAgent(ctx.db, agent);
  } catch {
    return send(res, 409, { error: `An agent named ${name} is already registered` });
  }
  send(res, 201, { agent: publicAgent(agent), token, mcp: mcpConfig(originOf(ctx, url), name, token) });
}

function rotateToken(ctx: Ctx, req: IncomingMessage, res: ServerResponse, account: Account, id: string, url: URL): void {
  const agent = agentById(ctx.db, id);
  if (!agent || agent.accountId !== account.id) return send(res, 404, { error: "No such agent" });
  if (req.method !== "POST") return send(res, 405, { error: "POST only" });
  const token = randomBytes(32).toString("hex");
  setAgentToken(ctx.db, agent.id, tokenHash(token));
  send(res, 200, { token, mcp: mcpConfig(originOf(ctx, url), agent.name, token) });
}

async function postApproval(ctx: Ctx, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const header = req.headers.authorization ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!token) return send(res, 401, { error: "The agent token is missing" });
  const body = await readBody(req);
  if (hasSecretField(body)) return send(res, 400, { error: "The server does not take a key" });
  const id = stringField(body, "id");
  if (!id || !HEX64.test(id)) return send(res, 400, { error: "A co-sign id is the transaction hash" });
  const checked = queueRow(id, JSON.stringify(body));
  if (!checked.request) return send(res, 400, { error: checked.problem ?? "The co-sign request is not usable" });
  const agent = agentByTokenHash(ctx.db, tokenHash(token));
  if (!agent || agent.name !== checked.request.vault) return send(res, 401, { error: "That token does not match this vault" });
  if (approvalById(ctx.db, id)) return send(res, 200, { id, status: "open" });
  insertApproval(ctx.db, {
    id,
    accountId: agent.accountId,
    agentId: agent.id,
    payload: JSON.stringify(checked.request),
    status: "open",
    txHash: null,
    createdAt: new Date().toISOString(),
  });
  send(res, 201, { id, status: "open" });
}

function declineApproval(ctx: Ctx, res: ServerResponse, account: Account, id: string): void {
  const row = approvalById(ctx.db, id);
  if (!row || row.accountId !== account.id) return send(res, 404, { error: "No such approval" });
  if (row.status !== "open") return send(res, 409, { error: `That request is already ${row.status}` });
  setApprovalStatus(ctx.db, id, "declined", null);
  insertActivity(ctx.db, {
    id: randomBytes(16).toString("hex"),
    accountId: account.id,
    label: `Declined co-sign ${id}`,
    txHash: id,
    at: new Date().toISOString(),
  });
  send(res, 200, { id, status: "declined" });
}

async function markSubmitted(ctx: Ctx, req: IncomingMessage, res: ServerResponse, account: Account, id: string): Promise<void> {
  const row = approvalById(ctx.db, id);
  if (!row || row.accountId !== account.id) return send(res, 404, { error: "No such approval" });
  if (row.status !== "open") return send(res, 409, { error: `That request is already ${row.status}` });
  const body = await readBody(req);
  const txHash = stringField(body, "txHash");
  if (!txHash || !HEX64.test(txHash)) return send(res, 400, { error: "txHash must be the submitted transaction" });
  if (!(await txExists(ctx, txHash))) return send(res, 409, { error: "That transaction is not on the chain yet" });
  setApprovalStatus(ctx.db, id, "submitted", txHash);
  note(ctx, account.id, `Co-signed refill ${id}`, txHash);
  send(res, 200, { id, status: "submitted", txHash });
}

async function recordProtocol(ctx: Ctx, req: IncomingMessage, res: ServerResponse, account: Account): Promise<void> {
  const body = await readBody(req);
  // The fee settings are shared by every account on the network, so on a public
  // network only the operator launches them, with its own address as treasury.
  if (networkKey(ctx) !== "devnet") {
    if (!ctx.config.operatorAddress || account.address !== ctx.config.operatorAddress) {
      return send(res, 403, { error: "Only LG1's operator launches the fee settings on this network" });
    }
    if (stringField(body, "treasury") !== account.address) return send(res, 400, { error: "The treasury must be the operator's address" });
  }
  const txHash = await requireTx(ctx, res, body);
  if (!txHash) return;
  const deployment = body.deployment;
  const treasury = stringField(body, "treasury");
  if (!deployment || typeof deployment !== "object" || !treasury) return send(res, 400, { error: "deployment and treasury are required" });
  if (readProtocol(ctx.db, networkKey(ctx))) return send(res, 409, { error: "Fee settings are already launched" });
  writeProtocol(ctx.db, networkKey(ctx), { ...(deployment as object), treasury });
  note(ctx, account.id, "Fee settings launched", txHash);
  send(res, 200, { txHash });
}

async function recordFleet(ctx: Ctx, req: IncomingMessage, res: ServerResponse, account: Account): Promise<void> {
  const body = await readBody(req);
  const txHash = await requireTx(ctx, res, body);
  if (!txHash) return;
  if (!body.deployment || typeof body.deployment !== "object") return send(res, 400, { error: "deployment is required" });
  const record = readChain(ctx.db, account.id, networkKey(ctx));
  record.fleet = body.deployment;
  writeChain(ctx.db, account.id, networkKey(ctx), record);
  note(ctx, account.id, "Fleet launched", txHash);
  send(res, 200, { txHash });
}

async function recordVault(ctx: Ctx, req: IncomingMessage, res: ServerResponse, account: Account): Promise<void> {
  const body = await readBody(req);
  const txHash = await requireTx(ctx, res, body);
  if (!txHash) return;
  const deployment = body.deployment as { name?: string } | undefined;
  if (!deployment || typeof deployment.name !== "string") return send(res, 400, { error: "deployment.name is required" });
  const label = stringField(body, "label") ?? `Vault ${deployment.name} updated`;
  const record = readChain(ctx.db, account.id, networkKey(ctx));
  const rest = record.vaults.filter((v) => (v as { name?: string }).name !== deployment.name);
  record.vaults = [...rest, deployment];
  writeChain(ctx.db, account.id, networkKey(ctx), record);
  note(ctx, account.id, label, txHash);
  send(res, 200, { txHash });
}

async function recordClosed(ctx: Ctx, req: IncomingMessage, res: ServerResponse, account: Account): Promise<void> {
  const body = await readBody(req);
  const txHash = await requireTx(ctx, res, body);
  if (!txHash) return;
  const name = stringField(body, "name");
  if (!name) return send(res, 400, { error: "name is required" });
  const record = readChain(ctx.db, account.id, networkKey(ctx));
  record.vaults = record.vaults.filter((v) => (v as { name?: string }).name !== name);
  writeChain(ctx.db, account.id, networkKey(ctx), record);
  note(ctx, account.id, `Vault ${name} closed`, txHash);
  send(res, 200, { txHash });
}

// Funding for a wizard deposit adds the deposit plus 140 test ADA for the launch fees, the
// float and the outputs a vault sets aside.
async function fundSession(ctx: Ctx, req: IncomingMessage, res: ServerResponse, account: Account): Promise<void> {
  if (!ctx.config.indexerUrl || !ctx.config.provider) return send(res, 403, { error: "Test ADA comes from the Cardano testnet faucet on this network." });
  const body = await readBody(req);
  const deposit = body.depositAda;
  if (deposit !== undefined && (typeof deposit !== "number" || !(WIZARD_DEPOSITS as readonly number[]).includes(deposit))) {
    return send(res, 400, { error: "depositAda must be 500, 1000 or 2500" });
  }
  // Several outputs so the later vault seed can be a UTxO that holds only ADA.
  const ada = typeof deposit === "number" ? [String(deposit + 80), "40", "20"] : ["80", "40", "20"];
  const txHash = await fundOnDevnet(ctx.config.provider as ChainProvider & Parameters<typeof fundOnDevnet>[0], account.address, ada);
  note(ctx, account.id, "Devnet funds for the owner address", txHash);
  send(res, 200, { txHash });
}

async function recordNote(ctx: Ctx, req: IncomingMessage, res: ServerResponse, account: Account): Promise<void> {
  const body = await readBody(req);
  const txHash = await requireTx(ctx, res, body);
  if (!txHash) return;
  const label = stringField(body, "label");
  if (!label) return send(res, 400, { error: "label is required" });
  note(ctx, account.id, label, txHash);
  send(res, 200, { txHash });
}

async function requireTx(ctx: Ctx, res: ServerResponse, body: Record<string, unknown>): Promise<string | null> {
  if (!ctx.config.chainWrites) {
    send(res, 403, { error: ctx.config.reason });
    return null;
  }
  const txHash = stringField(body, "txHash");
  if (!txHash || !HEX64.test(txHash)) {
    send(res, 400, { error: "txHash must be a transaction hash" });
    return null;
  }
  if (!(await txExists(ctx, txHash))) {
    send(res, 409, { error: "That transaction is not on the chain yet" });
    return null;
  }
  return txHash;
}

// A public provider's backends can lag one another by seconds: the page sees its
// transaction through the relay before the server's own lookup does. So on a
// public network the server looks again for about 30 seconds before refusing;
// a devnet's indexer is the one the page waited on, so one look is enough.
const TX_LOOKS_PUBLIC = 10;
const TX_LOOK_GAP_MS = 3000;

async function txExists(ctx: Ctx, txHash: string): Promise<boolean> {
  const looks = ctx.config.indexerUrl ? 1 : TX_LOOKS_PUBLIC;
  for (let i = 0; i < looks; i++) {
    if (i > 0) await new Promise((r) => setTimeout(r, TX_LOOK_GAP_MS));
    if (await txSeenOnce(ctx, txHash)) return true;
  }
  return false;
}

async function txSeenOnce(ctx: Ctx, txHash: string): Promise<boolean> {
  const provider = ctx.config.provider as { fetchTxInfo?: (h: string) => Promise<unknown>; get?: (p: string) => Promise<unknown> } | null;
  if (!provider) return false;
  try {
    if (provider.fetchTxInfo) {
      const info = await provider.fetchTxInfo(txHash);
      return info != null;
    }
  } catch {
    // Fall through to the indexer path. A missing transaction throws on some providers.
  }
  try {
    const tx = await provider.get?.(`txs/${txHash}`);
    return tx != null;
  } catch {
    return false;
  }
}

function note(ctx: Ctx, accountId: string, label: string, txHash: string): void {
  const record = readChain(ctx.db, accountId, networkKey(ctx));
  record.txs.push({ label, txHash, at: new Date().toISOString() });
  writeChain(ctx.db, accountId, networkKey(ctx), record);
  insertActivity(ctx.db, { id: randomBytes(16).toString("hex"), accountId, label, txHash, at: new Date().toISOString() });
}

async function networkClock(ctx: Ctx): Promise<unknown> {
  if (!ctx.config.provider) return null;
  return resolveNetwork(ctx.config.env, ctx.config.provider);
}

function networkKey(ctx: Ctx): string {
  return ctx.config.indexerUrl ? "devnet" : ctx.config.env.network;
}

function agentDeployment(ctx: Ctx, req: IncomingMessage, res: ServerResponse): void {
  const header = req.headers.authorization ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  const agent = token ? agentByTokenHash(ctx.db, tokenHash(token)) : null;
  if (!agent) return send(res, 401, { error: "That token does not match an agent" });
  const record = readChain(ctx.db, agent.accountId, networkKey(ctx));
  const protocol = readProtocol(ctx.db, networkKey(ctx));
  const vault = record.vaults.find((v) => (v as { name?: string }).name === agent.name);
  if (!protocol || !record.fleet || !vault) return send(res, 404, { error: "Fund the vault before connecting the agent" });
  send(res, 200, {
    record: { network: networkKey(ctx), protocol, fleet: record.fleet, vaults: [vault], txs: [] },
  });
}

function mcpConfig(origin: string, name: string, token: string) {
  return {
    mcpServers: {
      lg1: {
        command: "just",
        args: ["-f", "mcp/Justfile", "serve-own", name],
        env: {
          AGENT_MNEMONIC: "<the mnemonic keygen printed; keep it on this machine>",
          APP_APPROVALS_URL: `${origin}/api/approvals`,
          APP_AGENT_TOKEN: token,
        },
      },
    },
  };
}

function publicAccount(account: Account) {
  return { id: account.id, address: account.address, paymentKeyHash: account.paymentKeyHash, email: account.email, name: account.name };
}

function publicAgent(agent: { id: string; name: string; keyHash: string; floatAddress: string; createdAt: string }) {
  return { id: agent.id, name: agent.name, keyHash: agent.keyHash, floatAddress: agent.floatAddress, createdAt: agent.createdAt, kind: "connected" as const };
}

function publicApproval(row: { id: string; agentId: string; payload: string; status: string; txHash: string | null; createdAt: string }) {
  const request = JSON.parse(row.payload) as Record<string, unknown>;
  return {
    id: row.id,
    agentId: row.agentId,
    status: row.status,
    submittedTx: row.txHash,
    createdAt: row.createdAt,
    request,
  };
}

function currentAccount(ctx: Ctx, req: IncomingMessage): Account | null {
  const token = cookie(req, "session");
  if (!token) return null;
  const id = accountIdForSession(ctx.db, token, Date.now());
  return id ? accountById(ctx.db, id) : null;
}

function cookie(req: IncomingMessage, name: string): string | null {
  const header = req.headers.cookie ?? "";
  for (const part of header.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === name) return rest.join("=");
  }
  return null;
}

function signMessage(nonce: string): string {
  return `${PRODUCT} sign-in\n${nonce}`;
}

function originOf(ctx: Ctx, url: URL): string {
  return ctx.publicOrigin ?? `${url.protocol}//${url.host}`;
}

// Without a trusted proxy header every request is named by the socket's peer, which behind a
// proxy is the proxy itself, so all visitors then share one allowance.
function sourceOf(ctx: Ctx, req: IncomingMessage): string {
  const forwarded = ctx.trustedProxyHeader ? req.headers[ctx.trustedProxyHeader] : undefined;
  return (typeof forwarded === "string" && forwarded) || req.socket.remoteAddress || "unknown";
}

function cookieFlags(ctx: Ctx): string {
  return `HttpOnly; SameSite=Lax; Path=/${ctx.publicOrigin ? "; Secure" : ""}`;
}

const SECRET_FIELDS = new Set(["mnemonic", "words", "ownerKey", "agentMnemonic", "AGENT_MNEMONIC", "OWNER_MNEMONIC"]);

function hasSecretField(body: Record<string, unknown>): boolean {
  return Object.keys(body).some((k) => SECRET_FIELDS.has(k));
}

function stringField(body: Record<string, unknown>, key: string): string | null {
  const value = body[key];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buf.length;
    if (size > 64_000) throw new Error("The request is too large");
    chunks.push(buf);
  }
  if (chunks.length === 0) return {};
  const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("JSON object required");
  return parsed as Record<string, unknown>;
}

function send(res: ServerResponse, status: number, body: unknown): void {
  if (res.headersSent) return;
  const json = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(json) });
  res.end(json);
}

const port = Number(process.env.APP_PORT ?? 4174);
const dbPath = process.env.APP_DB ?? join(here, "..", "data", "app.sqlite");
const publicOrigin = process.env.APP_PUBLIC_ORIGIN || undefined;
const trustedProxyHeader = process.env.APP_TRUSTED_PROXY_HEADER || undefined;
const invoked = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invoked) {
  const started = await start({ port, dbPath, publicOrigin, trustedProxyHeader });
  process.stdout.write(`${PRODUCT} app listening on ${started.url}\n`);
}
