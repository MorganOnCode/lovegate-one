import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { resolve } from "node:path";

import { answerInertly, blockfrostRelay, consoleProvider } from "agentic-defi-off-chain/blockfrost-relay";
import { liveStatus } from "agentic-defi-off-chain/live-status";
import { mergeEnvSources, providerEnvFile, readEnvFile, viteEnvSources } from "agentic-defi-off-chain/provider-env";

import { type ConfigEnv, defineConfig, type Plugin, type ProxyOptions, type UserConfig } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";

import { framePolicy } from "./frame-policy";

// The console is static except for two local files the operator's own machine
// serves it: the deployment record (public chain data, committed) and the
// refills waiting for a co-sign (written by the agent's CLI). The dev server
// also relays the page's chain reads (Koios, or a Blockfrost URL with its key
// added here); nothing here sits between the agents and the chain.

const root = resolve(__dirname, "..");
// Where the deployment record, the co-sign queue and the live agent's log
// are read. The hosted live demo points it at a separate signing tree, so the
// files holding keys sit outside every folder this server can serve.
const dataRoot = process.env.CONSOLE_DATA_ROOT ? resolve(process.env.CONSOLE_DATA_ROOT) : root;
// Where the .env files are read: the project root, or a folder of its own for
// a run that must read none of the project's settings (the framing test).
const envRoot = process.env.CONSOLE_ENV_ROOT ? resolve(process.env.CONSOLE_ENV_ROOT) : root;

// The one network the page shows, the deployment record it reads and the
// Koios relay it talks to; each Koios address is fixed per network.
const KOIOS = { preprod: "https://preprod.koios.rest", preview: "https://preview.koios.rest", mainnet: "https://api.koios.rest" };
type Network = keyof typeof KOIOS;

function networkOf(value: string | undefined): Network {
  const name = (value ?? "preprod").trim();
  if (!(name in KOIOS)) throw new Error(`CARDANO_NETWORK must be one of ${Object.keys(KOIOS).join(", ")}, not "${name}"`);
  return name as Network;
}

// Request headers the relay passes to Koios: no cookie, origin, referer or
// Authorization of the local page leaves the machine. Koios gets an
// Authorization header only from the configured KOIOS_API_KEY.
/**
 * Mesh's packages, resolved from the console's own install, the linked
 * off-chain package's imports included. That package checks a provider's kind
 * by its class (KoiosProvider), which a second copy of Mesh would not match:
 * a Koios provider the page made would then be read with Blockfrost's paths.
 */
export const MESH_PACKAGES = ["@meshsdk/core", "@meshsdk/core-cst", "@meshsdk/common", "@meshsdk/provider", "@meshsdk/transaction", "@meshsdk/wallet"];

const KOIOS_REQUEST_HEADERS = new Set(["accept", "accept-encoding", "content-length", "content-type", "host"]);

/** The last `bytes` of a growing log as whole lines: a cut-off first line is dropped. */
function logTail(path: string, bytes: number): string[] {
  const size = statSync(path).size;
  const tail = Buffer.alloc(Math.min(size, bytes));
  const fd = openSync(path, "r");
  try {
    readSync(fd, tail, 0, tail.length, size - tail.length);
  } finally {
    closeSync(fd);
  }
  const lines = tail.toString("utf-8").trimEnd().split("\n");
  return size > tail.length ? lines.slice(1) : lines;
}

/**
 * The /koios relay's handling of each request and answer. A request carries
 * only the allowed headers, with Koios's key when one is set. The hosted demo
 * (`relay`) answers with Koios's body inertly, as the Blockfrost relay does,
 * and so with none of Koios's headers: it asks Koios for an uncompressed
 * answer, since compressed bytes would reach the page without the
 * Content-Encoding that names them. The local console passes the answer on
 * whole, its encoding header included.
 */
export function koiosProxyHooks(relay: boolean, koiosKey: string | undefined): NonNullable<ProxyOptions["configure"]> {
  return (proxy) => {
    proxy.on("proxyReq", (req) => {
      for (const name of req.getHeaderNames()) if (!KOIOS_REQUEST_HEADERS.has(name)) req.removeHeader(name);
      if (relay) req.setHeader("accept-encoding", "identity");
      if (koiosKey) req.setHeader("authorization", `Bearer ${koiosKey}`);
    });
    proxy.on("proxyRes", (upstream, _req, res) => {
      delete upstream.headers["set-cookie"];
      if (!relay) return;
      const chunks: Buffer[] = [];
      upstream.on("data", (c: Buffer) => chunks.push(c));
      upstream.on("end", () => {
        const retryAfter = upstream.headers["retry-after"];
        answerInertly(res, upstream.statusCode ?? 502, Buffer.concat(chunks), Array.isArray(retryAfter) ? retryAfter[0] : retryAfter);
      });
    });
  };
}

export function localFiles(network: Network, hosted: boolean): Plugin {
  // The CLI queues refills per deployment; ids are transaction hashes only.
  const pendingDir = resolve(dataRoot, "off-chain", "pending", network);
  const pendingId = /^[0-9a-f]{64}$/;
  return {
    name: "agent-console-local-files",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const json = (status: number, body: unknown) => {
          res.statusCode = status;
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify(body));
        };
        if (req.url === "/api/deployment") {
          const path = resolve(dataRoot, "deployments", `${network}.json`);
          if (!existsSync(path)) return json(404, { error: `no deployments/${network}.json` });
          res.setHeader("content-type", "application/json");
          return res.end(readFileSync(path));
        }
        if (req.url === "/api/pending" && req.method === "GET") {
          if (!existsSync(pendingDir)) return json(200, []);
          const items = readdirSync(pendingDir)
            .filter((f) => f.endsWith(".json") && pendingId.test(f.slice(0, -5)))
            .map((f) => {
              // Each request is read on its own: a malformed file is listed as
              // such, so one bad entry cannot hide the others or the console.
              const file = f.slice(0, -5);
              try {
                return { file, request: JSON.parse(readFileSync(resolve(pendingDir, f), "utf-8")) };
              } catch (err) {
                return { file, error: (err as Error).message };
              }
            });
          return json(200, items);
        }
        if ((req.url === "/api/live-agent" || req.url === "/api/live-agent/status") && req.method === "GET") {
          // The live demo agent's own log (live-agent.ts): rounds, payments,
          // refills and refusals, never a key. Absent outside the live demo.
          const path = resolve(dataRoot, "off-chain", "live-agent.log");
          if (!existsSync(path)) return json(404, { error: "no live agent here" });
          const lines = logTail(path, req.url === "/api/live-agent" ? 16_384 : 262_144);
          // The status reads about an hour of rounds at a 30 s pace, so its
          // payment count covers the budget period; the raw panel shows 40 lines.
          return req.url === "/api/live-agent" ? json(200, lines.slice(-40)) : json(200, liveStatus(lines, Date.now()));
        }
        const done = /^\/api\/pending\/([0-9a-f]{64})$/.exec(req.url ?? "");
        if (done && req.method === "DELETE") {
          // A queued request tells the agent its refill still waits. The
          // hosted demo removes one only through the owner signer: its decline
          // checks the page's origin and refuses while a co-sign runs, and its
          // co-sign's CLI removes the entry once the refill is readable.
          if (hosted) return json(405, { error: "the owner signer removes a co-signed request; this server removes none" });
          rmSync(resolve(pendingDir, `${done[1]}.json`), { force: true });
          return json(200, { removed: done[1] });
        }
        next();
      });
    },
  };
}

/**
 * The addresses the owner signer relay may listen on: loopback, and
 * OWNER_CONSOLE_HOST only when it is a Tailscale address (100.64.0.0/10)
 * held by this machine's Tailscale interface. A wildcard, a LAN address or a
 * name is never one, since the relay acts as the owner for whoever reaches it.
 */
function ownerRelayHosts(): string[] {
  const hosts = ["127.0.0.1", "::1", "localhost"];
  const wanted = (process.env.OWNER_CONSOLE_HOST ?? "").trim();
  const tailscale = Object.entries(networkInterfaces())
    .filter(([name]) => name.startsWith("tailscale"))
    .flatMap(([, addrs]) => (addrs ?? []).map((a) => a.address));
  const octets = wanted.split(".").map(Number);
  const inTailnetRange = octets.length === 4 && octets[0] === 100 && octets[1]! >= 64 && octets[1]! <= 127;
  if (wanted && inTailnetRange && tailscale.includes(wanted)) hosts.push(wanted);
  return hosts;
}

/** Stops the dev server when the relay would listen anywhere else (see ownerRelayHosts). */
/**
 * The hosted demo's two pages: the landing page, a replay that signs nothing,
 * at the front, and the live console, whose buttons sign on this server, at
 * /live. Other runs keep the operator console at the front.
 */
function hostedRoutes(): Plugin {
  const pages: Record<string, string> = { "/": "/landing.html", "/index.html": "/landing.html", "/live": "/index.html", "/live/": "/index.html" };
  return {
    name: "agent-console-hosted-routes",
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        const url = req.url ?? "";
        const at = url.indexOf("?");
        const path = at === -1 ? url : url.slice(0, at);
        const page = pages[path];
        if (page) req.url = page + (at === -1 ? "" : url.slice(at));
        next();
      });
    },
  };
}

function ownerRelayGuard(): Plugin {
  return {
    name: "agent-console-owner-relay-guard",
    configResolved(config) {
      const host = config.server.host;
      if (typeof host !== "string" || !ownerRelayHosts().includes(host)) {
        throw new Error(`The owner signer relay serves loopback or this machine's Tailscale address in OWNER_CONSOLE_HOST only, not host ${String(host)}`);
      }
    },
  };
}

// Provider keys reach only the console the local dev server serves (`just
// frontend`), never the hosted demo's page (consoleProvider): they are named
// one by one, never by prefix, and a production build embeds none of them. A
// built bundle has no relay (see server.proxy below), so it reaches the chain
// only where a relay serves it.

/**
 * The dev server relays a Blockfrost URL's API under /blockfrost and adds its
 * key itself, so the page gets neither: one request a second for every open
 * page together (blockfrost-relay.ts).
 */
function blockfrostUrlRelay(url: string, key: string): Plugin {
  const relay = blockfrostRelay(url, key, 1);
  return {
    name: "agent-console-blockfrost-relay",
    configureServer(server) {
      server.middlewares.use(relay);
    },
  };
}

/** The console's configuration for one Vite command, from the settings `env` it is given. */
export function consoleConfig({ command, isPreview }: ConfigEnv, env: Record<string, string | undefined>): UserConfig {
  // The owner relay runs only under the dev server; `vite preview` reports
  // command "serve" too, so isPreview tells them apart.
  const relay = Boolean(process.env.OWNER_SIGNER_PORT) && command === "serve" && !isPreview;
  const network = networkOf(env.CARDANO_NETWORK);
  const koiosKey = (env.KOIOS_API_KEY ?? "").trim();
  // The dev server only: `vite preview` does not run configureServer, and a
  // build gets no provider setting. The hosted demo (`relay`) refuses here,
  // before serving, a setting it cannot keep out of the page or that is not
  // the connection its signer and agent are pinned to.
  const { pageKeys: keys, relay: blockfrost } =
    command === "serve" && !isPreview ? consoleProvider(env, network, relay) : { pageKeys: {}, relay: null };
  return {
    envDir: envRoot,
    resolve: { dedupe: MESH_PACKAGES },
    // No variable reaches the page by prefix; the network and keys go through define.
    envPrefix: ["AGENT_CONSOLE_UNUSED_"],
    define: { __PROVIDER_KEYS__: JSON.stringify(keys), __NETWORK__: JSON.stringify(network), __OWNER_RELAY__: JSON.stringify(relay), __BLOCKFROST_RELAY__: JSON.stringify(blockfrost !== null) },
    // framePolicy first: its headers go on every answer, the API, relays and
    // proxied signer included.
    plugins: [framePolicy(), nodePolyfills({
        include: ["buffer", "crypto", "stream", "util", "events", "process"],
        // With globals on, the plugin rewrites imports in the linked ../off-chain
        // package's files to its shims, which then resolve from
        // off-chain/node_modules where the plugin is not installed and the build
        // fails. src/globals.ts sets the globals instead.
        globals: { Buffer: false, global: false, process: false },
      }), localFiles(network, relay), ...(relay ? [ownerRelayGuard(), hostedRoutes()] : []), ...(blockfrost ? [blockfrostUrlRelay(blockfrost.url, blockfrost.key)] : [])],
    server: {
      port: Number(process.env.FRONTEND_PORT ?? 5173),
      host: "127.0.0.1",
      // The hosted demo is also reached through an HTTPS name in front of it
      // (tailscale serve), which the dev server refuses unless it is named.
      ...(relay && process.env.CONSOLE_PUBLIC_HOST ? { allowedHosts: [process.env.CONSOLE_PUBLIC_HOST.trim()] } : {}),
      // The hosted page does not reload itself on file changes.
      ...(relay ? { hmr: false } : {}),
      // Vite already refuses .env files; the CLI's agent key file and its
      // temporary copies are refused too, wherever they sit.
      fs: { deny: [".env", ".env.*", "*.{crt,pem}", "**/.git/**", "**/.agent-keys.json*"] },
      // Koios answers without an Access-Control-Allow-Origin header, so a page
      // cannot read it directly; the dev server relays it under /koios.
      proxy: {
        // The live demo's owner signer (off-chain/src/demo/owner-signer.ts),
        // only when OWNER_SIGNER_PORT names it and only for the dev server,
        // whose listener ownerRelayGuard checks: `vite preview` reuses this
        // proxy but binds its own host, so it never gets the relay.
        ...(relay
          ? {
              "/api/owner": {
                target: `http://127.0.0.1:${Number(process.env.OWNER_SIGNER_PORT)}`,
                rewrite: (path: string) => path.replace(/^\/api\/owner/, "/owner"),
              },
            }
          : {}),
        // The hosted demo installs only the provider it selected and pinned,
        // and serves Koios's answers inertly, as the Blockfrost relay does:
        // the owner signer trusts this origin.
        ...(relay && blockfrost
          ? {}
          : {
              "/koios": <ProxyOptions>{
                target: KOIOS[network],
                changeOrigin: true,
                selfHandleResponse: relay,
                rewrite: (path: string) => path.replace(/^\/koios/, ""),
                configure: koiosProxyHooks(relay, koiosKey),
              },
            }),
      },
    },
    // Two pages: the console (index.html) and the landing page, a replay of
    // recorded preprod runs that reads nothing from the server.
    build: { target: "es2022", rollupOptions: { input: { main: resolve(__dirname, "index.html"), landing: resolve(__dirname, "landing.html") } } },
    optimizeDeps: { esbuildOptions: { target: "es2022" } },
  };
}

export default defineConfig((c) =>
  // The process environment, then the mode files, .env.local and .env, as
  // Vite orders them, then the provider file kept outside the project; each
  // source stays separate so a Blockfrost key keeps its own URL.
  consoleConfig(c, mergeEnvSources([...viteEnvSources(envRoot, c.mode), readEnvFile(providerEnvFile())])),
);

