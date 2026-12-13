import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";

import { MeshWallet } from "@meshsdk/core";

import { start } from "../dist/server.js";
import { openDb, readChain, setEmail, writeChain } from "../dist/db.js";

// Intent: the approved app-core journey (captain's sign-in answer and the plan).
// The spec's loss-limit example is the fixture: a 7-day key, 10 ADA float and
// a 50 ADA daily budget is at most 360 ADA (spec/agent-vault.md, threat model).

const SPEC_NOW = 1_796_860_800_000;
const SPEC_LOSS_LOVELACE = "360000000";

let url = "";
let close = async () => {};
let dbPath = "";

before(async () => {
  dbPath = join(mkdtempSync(join(tmpdir(), "app-core-")), "app.sqlite");
  const started = await start({
    port: 0,
    dbPath,
    serveClient: false,
    config: {
      env: { network: "preprod", networkId: 0, provider: { kind: "koios", network: "preprod" } },
      provider: null,
      chainWrites: false,
      reason: "Chain writes need a local devnet (INDEXER_URL) or a Blockfrost URL and key on this server (BLOCKFROST_URL, BLOCKFROST_PROJECT_ID).",
      indexerUrl: null,
    },
  });
  url = started.url;
  close = started.close;
});

after(async () => {
  await close();
});

async function signedSession(words = MeshWallet.brew()) {
  const list = Array.isArray(words) ? words : words.split(" ");
  const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: list } });
  const address = await wallet.getChangeAddress();
  const nonceRes = await fetch(`${url}/api/session/nonce`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ address }),
  });
  const nonce = await nonceRes.json();
  const payload = Buffer.from(nonce.message, "utf8").toString("hex");
  const signed = await wallet.signData(payload, address);
  const session = await fetch(`${url}/api/session`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ address, nonce: nonce.nonce, signature: signed.signature, key: signed.key }),
  });
  assert.equal(session.status, 200);
  const cookie = (session.headers.get("set-cookie") ?? "").split(";")[0];
  return { cookie, address, words: list };
}

describe("sign-in", () => {
  it("opens a session from a CIP-30 signature", async () => {
    const { cookie, address } = await signedSession();
    const me = await fetch(`${url}/api/me`, { headers: { cookie } });
    const body = await me.json();
    assert.equal(body.address, address);
    assert.equal(body.email, null);
  });

  it("refuses a signature from another key and opens no session", async () => {
    const owner = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: MeshWallet.brew() } });
    const other = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: MeshWallet.brew() } });
    const address = await owner.getChangeAddress();
    const nonceRes = await fetch(`${url}/api/session/nonce`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ address }),
    });
    const nonce = await nonceRes.json();
    const payload = Buffer.from(nonce.message, "utf8").toString("hex");
    const signed = await other.signData(payload, await other.getChangeAddress());
    const session = await fetch(`${url}/api/session`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ address, nonce: nonce.nonce, signature: signed.signature, key: signed.key }),
    });
    assert.equal(session.status, 401);
    assert.equal(session.headers.get("set-cookie"), null);
  });

  it("accepts the hex address a CIP-30 wallet returns", async () => {
    const list = MeshWallet.brew();
    const words = Array.isArray(list) ? list : list.split(" ");
    const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words } });
    const hex = await wallet.getChangeAddressHex();
    const bech = await wallet.getChangeAddress();
    const nonceRes = await fetch(`${url}/api/session/nonce`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ address: hex }),
    });
    assert.equal(nonceRes.status, 200);
    const nonce = await nonceRes.json();
    const payload = Buffer.from(nonce.message, "utf8").toString("hex");
    const signed = await wallet.signData(payload, bech);
    const session = await fetch(`${url}/api/session`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ address: hex, nonce: nonce.nonce, signature: signed.signature, key: signed.key }),
    });
    assert.equal(session.status, 200);
    const body = await session.json();
    assert.equal(body.address, bech);
  });

  it("refuses a body that carries a mnemonic", async () => {
    const words = MeshWallet.brew();
    const list = Array.isArray(words) ? words : words.split(" ");
    const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: list } });
    const address = await wallet.getChangeAddress();
    const res = await fetch(`${url}/api/session/nonce`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ address, mnemonic: list.join(" ") }),
    });
    assert.equal(res.status, 400);
    assert.equal(readFileSync(dbPath).includes(list.join(" ")), false);
  });
});

describe("loss limit", () => {
  it("returns the spec's 360 ADA for a 10 ADA float, 50 ADA a day and a 7-day key", async () => {
    const q = new URLSearchParams({
      maxSpendAda: "50",
      periodHours: "24",
      expiryDays: "7",
      floatAda: "10",
      now: String(SPEC_NOW),
    });
    const res = await fetch(`${url}/api/loss-limit?${q}`);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.lovelace, SPEC_LOSS_LOVELACE);
    assert.equal(body.ada, "360");
  });
});

describe("own agent and approvals", () => {
  it("registers a key hash, refuses a mnemonic, and ends a declined co-sign", async () => {
    const { cookie, words } = await signedSession();
    const refused = await fetch(`${url}/api/agents`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ name: "buyer", keyHash: "ab".repeat(28), floatAddress: "addr_test1qqqq", mnemonic: words.join(" ") }),
    });
    assert.equal(refused.status, 400);
    const created = await fetch(`${url}/api/agents`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        name: "buyer",
        keyHash: "ab".repeat(28),
        floatAddress: "addr_test1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq",
      }),
    });
    assert.equal(created.status, 201);
    const added = await created.json();
    assert.equal(added.mcp.mcpServers.lg1.args.includes("serve-own"), true);
    assert.equal(added.mcp.mcpServers.lg1.env.APP_AGENT_TOKEN, added.token);
    assert.equal(added.mcp.mcpServers.lg1.env.APP_APPROVALS_URL, `${url}/api/approvals`);
    assert.equal(JSON.stringify(added).includes(words.join(" ")), false);

    const pending = {
      id: "cd".repeat(32),
      vault: "buyer",
      amount: "9000000",
      fee: "1000000",
      unit: "lovelace",
      to: "addr_test1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq",
      txHash: "cd".repeat(32),
      partialTx: "84",
      validUntil: Date.now() + 60_000,
      createdAt: Date.now(),
    };
    const posted = await fetch(`${url}/api/approvals`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${added.token}` },
      body: JSON.stringify(pending),
    });
    assert.equal(posted.status, 201);
    const open = await (await fetch(`${url}/api/approvals`, { headers: { cookie } })).json();
    assert.equal(open.approvals.filter((r) => r.status === "open").length, 1);
    const declined = await fetch(`${url}/api/approvals/${pending.id}/decline`, { method: "POST", headers: { cookie } });
    assert.equal(declined.status, 200);
    const after = await (await fetch(`${url}/api/approvals`, { headers: { cookie } })).json();
    assert.equal(after.approvals.find((r) => r.id === pending.id)?.status, "declined");
    const again = await fetch(`${url}/api/approvals/${pending.id}/submitted`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ txHash: pending.id }),
    });
    assert.equal(again.status, 409);
  });
});

describe("chain writes and email", () => {
  it("refuses to record a transaction when the server has no chain to write to", async () => {
    const { cookie } = await signedSession();
    const res = await fetch(`${url}/api/chain/note`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ txHash: "ab".repeat(32), label: "Fleet frozen" }),
    });
    assert.equal(res.status, 403);
  });

  it("stores an optional email and refuses a malformed one", async () => {
    const { cookie } = await signedSession();
    const bad = await fetch(`${url}/api/me`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ email: "not-an-email" }),
    });
    assert.equal(bad.status, 400);
    const ok = await fetch(`${url}/api/me`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ email: "ada@example.com" }),
    });
    const body = await ok.json();
    assert.equal(ok.status, 200);
    assert.equal(body.email, "ada@example.com");
  });
});

describe("activity", () => {
  // Intent: the Activity page promises newest first (careful review finding activity-order).
  it("lists an account's transactions newest first", async () => {
    const { openDb, insertAccount, insertActivity, listActivity } = await import("../dist/db.js");
    const db = openDb(join(mkdtempSync(join(tmpdir(), "lg1-activity-")), "app.sqlite"));
    insertAccount(db, { id: "acct", address: "addr_test1example", paymentKeyHash: "00".repeat(28), email: null });
    insertActivity(db, { id: "a", accountId: "acct", label: "Fleet launched", txHash: "aa", at: "2026-12-12T08:47:00.000Z" });
    insertActivity(db, { id: "b", accountId: "acct", label: "Fleet frozen", txHash: "bb", at: "2026-12-12T08:50:00.000Z" });
    insertActivity(db, { id: "c", accountId: "acct", label: "Fleet unfrozen", txHash: "cc", at: "2026-12-12T08:50:00.000Z" });
    assert.deepEqual(listActivity(db, "acct").map((r) => r.label), ["Fleet unfrozen", "Fleet frozen", "Fleet launched"]);
  });
});

describe("homepage", () => {
  // Intent: the captain's uploaded design is the homepage at /, and its demo
  // links lead to the LG1 app, which moved to /app/ (design README: point the
  // demo links at the web app). Review finding keep-existing-app-bookmarks:
  // the app's old root routes still reach it.
  let home = "";
  let stop = async () => {};

  before(async () => {
    const started = await start({
      port: 0,
      dbPath: join(mkdtempSync(join(tmpdir(), "lg1-home-")), "app.sqlite"),
      publicOrigin: "https://lovegate.one",
      config: {
        env: { network: "preprod", networkId: 0, provider: { kind: "koios", network: "preprod" } },
        provider: null,
        chainWrites: false,
        reason: "Chain writes need a local devnet.",
        indexerUrl: null,
      },
    });
    home = started.url;
    stop = started.close;
  });

  after(async () => {
    await stop();
  });

  it("serves the homepage at / with every demo button leading to the app", async () => {
    const page = await fetch(`${home}/`);
    assert.equal(page.status, 200);
    const html = await page.text();
    // The design has six demo links: four Open the demo buttons, Try it in the demo and Web app demo.
    const demo = [...html.matchAll(/<a href="([^"]*)"[^>]*>(Open the demo|Try it in the demo|Web app demo)<\/a>/g)];
    assert.equal(demo.length, 6);
    assert.deepEqual([...new Set(demo.map((m) => m[1]))], ["/app/"]);
    // Review finding preserve-stylesheet-check: the stylesheet the page links is served as CSS.
    const sheet = html.match(/<link rel="stylesheet" href="(css\/[^"]+)">/);
    assert.equal(sheet?.[1], "css/site.css");
    const css = await fetch(`${home}/${sheet[1]}`);
    assert.equal(css.status, 200);
    assert.equal(css.headers.get("content-type"), "text/css");
    const hero = await fetch(`${home}/assets/characters/hero.png`);
    assert.equal(hero.headers.get("content-type"), "image/png");
  });

  it("sends /app and the app's old root routes into /app/, keeping the query", async () => {
    const app = await fetch(`${home}/app?ref=x`, { redirect: "manual" });
    assert.equal(app.status, 301);
    assert.equal(app.headers.get("location"), "/app/?ref=x");
    const budget = await fetch(`${home}/budget?tab=fund`, { redirect: "manual" });
    assert.equal(budget.status, 301);
    assert.equal(budget.headers.get("location"), "/app/budget?tab=fund");
    // Review finding legacy-bookmark-variants: the old router also matched a trailing slash and any case.
    const variant = await fetch(`${home}/Settings/?x=1`, { redirect: "manual" });
    assert.equal(variant.status, 301);
    assert.equal(variant.headers.get("location"), "/app/settings?x=1");
    const unknown = await fetch(`${home}/no-such-page`);
    assert.equal(unknown.status, 404);
  });

  it("answers a missing page with the 404 page that links the GitHub Pages backup", async () => {
    // Intent: the captain asked for the GitHub Pages copy to be the backup named on the 404 and error pages.
    const missing = await fetch(`${home}/deep/no-such-page`);
    assert.equal(missing.status, 404);
    assert.equal(missing.headers.get("content-type"), "text/html; charset=utf-8");
    const html = await missing.text();
    assert.match(html, /<a class="btn alt" href="https:\/\/morganoncode\.github\.io\/lovegate-one\/">Backup copy on GitHub Pages<\/a>/);
  });

  it("serves the agent skill file at /skill.md as markdown naming the judges' demo wallet", async () => {
    // Intent: the captain asked for an agent skill file at a stable URL that
    // uses their funded preprod test wallet for the judges and keeps the faucet link.
    const skill = await fetch(`${home}/skill.md`);
    assert.equal(skill.status, 200);
    assert.equal(skill.headers.get("content-type"), "text/markdown; charset=utf-8");
    const text = await skill.text();
    assert.ok(text.includes("addr_test1qqds7nlrq0x2yturce4073dm8s77xzde9zgsezxw2wyudu9d0g5yyqtlwkuh3ml86287jxk9e97r0yjhk2vyahk5yc8qtgqjpn"));
    assert.ok(text.includes("https://docs.cardano.org/cardano-testnets/tools/faucet"));
  });

  it("serves the animated dashboard at /dashboard/animated, with or without a trailing slash", async () => {
    // Intent: the captain asked for an animated copy of the dashboard, served at lovegate.one/dashboard/animated, to record for X.
    for (const path of ["/dashboard/animated", "/dashboard/animated/"]) {
      const page = await fetch(`${home}${path}`);
      assert.equal(page.status, 200, path);
      assert.equal(page.headers.get("content-type"), "text/html; charset=utf-8");
      assert.match(await page.text(), /<title>Dashboard \(animated\) · LG1 by Lovegate<\/title>/);
    }
    // The page's relative mascot link resolves to the homepage's copy from either address.
    const mascot = await fetch(new URL("../../assets/characters/hero.png", `${home}/dashboard/animated/`));
    assert.equal(mascot.headers.get("content-type"), "image/png");
    const other = await fetch(`${home}/dashboard/animated/more`);
    assert.equal(other.status, 404);
  });
});

describe("hosted origin", () => {
  // Intent: review finding public-agent-origin. Behind a TLS proxy the agent's
  // approvals address and the session cookie must use the public https origin.
  it("uses the public https origin for MCP setup and marks the session cookie Secure", async () => {
    const started = await start({
      port: 0,
      dbPath: join(mkdtempSync(join(tmpdir(), "lg1-origin-")), "app.sqlite"),
      serveClient: false,
      publicOrigin: "https://lovegate.one",
      config: {
        env: { network: "preprod", networkId: 0, provider: { kind: "koios", network: "preprod" } },
        provider: null,
        chainWrites: false,
        reason: "Chain writes need a local devnet.",
        indexerUrl: null,
      },
    });
    try {
      const words = MeshWallet.brew();
      const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: Array.isArray(words) ? words : words.split(" ") } });
      const address = await wallet.getChangeAddress();
      const nonce = await (await fetch(`${started.url}/api/session/nonce`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address }) })).json();
      const signed = await wallet.signData(Buffer.from(nonce.message, "utf8").toString("hex"), address);
      const session = await fetch(`${started.url}/api/session`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ address, nonce: nonce.nonce, signature: signed.signature, key: signed.key }),
      });
      const setCookie = session.headers.get("set-cookie") ?? "";
      assert.match(setCookie, /; Secure/);
      const cookie = setCookie.split(";")[0];
      const config = await (await fetch(`${started.url}/api/config`)).json();
      assert.equal(config.origin, "https://lovegate.one");
      const created = await fetch(`${started.url}/api/agents`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ name: "scout", keyHash: "ab".repeat(28), floatAddress: address }),
      });
      const body = await created.json();
      assert.equal(created.status, 201);
      assert.equal(body.mcp.mcpServers.lg1.env.APP_APPROVALS_URL, "https://lovegate.one/api/approvals");
    } finally {
      await started.close();
    }
  });
});

describe("hosted origin must be https", () => {
  // Intent: review finding public-origin-validation. An http public origin would
  // send bearer tokens and session cookies in the clear, so the server refuses it.
  it("refuses to start with an http public origin", async () => {
    let started;
    try {
      started = await start({ port: 0, dbPath: join(mkdtempSync(join(tmpdir(), "lg1-http-")), "app.sqlite"), serveClient: false, publicOrigin: "http://lovegate.one" });
    } catch (err) {
      assert.match(String(err), /https/);
      return;
    }
    await started.close();
    assert.fail("the server started with an http public origin");
  });
});

describe("sign-in admission", () => {
  // Intent: review findings sign-in-admission and nonce-live-quota. One visitor who
  // opens many sign-in challenges is refused, another visitor can still sign in, and
  // finishing a sign-in frees the first visitor's place at once.
  it("limits open challenges per visitor and frees one when a sign-in completes", async () => {
    const started = await start({
      port: 0,
      dbPath: join(mkdtempSync(join(tmpdir(), "lg1-admit-")), "app.sqlite"),
      serveClient: false,
      publicOrigin: "https://lovegate.one",
      trustedProxyHeader: "CF-Connecting-IP",
      config: {
        env: { network: "preprod", networkId: 0, provider: { kind: "koios", network: "preprod" } },
        provider: null,
        chainWrites: false,
        reason: "Chain writes need a local devnet.",
        indexerUrl: null,
      },
    });
    try {
      const words = MeshWallet.brew();
      const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: Array.isArray(words) ? words : words.split(" ") } });
      const address = await wallet.getChangeAddress();
      const ask = (ip) => fetch(`${started.url}/api/session/nonce`, {
        method: "POST",
        headers: { "content-type": "application/json", "cf-connecting-ip": ip },
        body: JSON.stringify({ address }),
      });
      // The per-visitor limit is 20 open challenges.
      let last;
      for (let i = 0; i < 20; i++) {
        const res = await ask("203.0.113.7");
        assert.equal(res.status, 200);
        last = await res.json();
      }
      assert.equal((await ask("203.0.113.7")).status, 429);
      assert.equal((await ask("198.51.100.9")).status, 200);
      const signed = await wallet.signData(Buffer.from(last.message, "utf8").toString("hex"), address);
      const session = await fetch(`${started.url}/api/session`, {
        method: "POST",
        headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.7" },
        body: JSON.stringify({ address, nonce: last.nonce, signature: signed.signature, key: signed.key }),
      });
      assert.equal(session.status, 200);
      assert.equal((await ask("203.0.113.7")).status, 200);
    } finally {
      await started.close();
    }
  });
});

describe("sign-in challenges", () => {
  // Intent: review finding bound-public-nonces. Expired challenges are reclaimed
  // when a new one is issued, so abandoned sign-ins do not grow the database.
  it("drops expired challenges and keeps open ones", async () => {
    const { openDb, putNonce, sweepNonces, takeNonce } = await import("../dist/db.js");
    const db = openDb(join(mkdtempSync(join(tmpdir(), "lg1-nonce-")), "app.sqlite"));
    putNonce(db, "old", "addr_test1old", 1_000, "203.0.113.7");
    putNonce(db, "open", "addr_test1open", 5_000, "203.0.113.7");
    assert.deepEqual(sweepNonces(db, 2_000, "203.0.113.7"), { open: 1, fromSource: 1 });
    assert.equal(takeNonce(db, "old"), null);
    assert.equal(takeNonce(db, "open")?.address, "addr_test1open");
  });

  it("gives a database made before per-visitor counting its requester column", async () => {
    const { DatabaseSync } = await import("node:sqlite");
    const { openDb, putNonce, sweepNonces } = await import("../dist/db.js");
    const path = join(mkdtempSync(join(tmpdir(), "lg1-nonce-old-")), "app.sqlite");
    const old = new DatabaseSync(path);
    old.exec("CREATE TABLE nonces (id TEXT PRIMARY KEY, address TEXT NOT NULL, expires_at INTEGER NOT NULL)");
    old.prepare("INSERT INTO nonces VALUES (?, ?, ?)").run("before", "addr_test1before", 5_000);
    old.close();
    const db = openDb(path);
    putNonce(db, "after", "addr_test1after", 5_000, "203.0.113.7");
    assert.deepEqual(sweepNonces(db, 2_000, "203.0.113.7"), { open: 2, fromSource: 1 });
  });
});

// Intent: the captain's answer on the review of the injection battery, "Add an
// approved-sellers field to the app's vault setup": the agent's client pays
// only listed sellers, so the Budget page takes them and refuses an address
// for another network. Fixtures are CIP-19's address test vectors.
import { parseSellers } from "../dist/shared/sellers.js";

describe("approved sellers typed on the Budget page", () => {
  const TESTNET = "addr_test1qz2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3n0d3vllmyqwsx5wktcd8cc3sq835lu7drv2xwl2wywfgs68faae";
  const TESTNET_ENTERPRISE = "addr_test1vz2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzerspjrlsz";
  const MAINNET = "addr1qx2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3n0d3vllmyqwsx5wktcd8cc3sq835lu7drv2xwl2wywfgse35a3x";

  it("keeps each address once, in the order typed, across lines and commas", () => {
    assert.deepEqual(parseSellers(`${TESTNET}\n${TESTNET_ENTERPRISE}, ${TESTNET}\n`), { sellers: [TESTNET, TESTNET_ENTERPRISE] });
  });

  it("refuses a mainnet address and an empty list", () => {
    assert.equal(parseSellers(`${TESTNET} ${MAINNET}`).problem, `${MAINNET} is not a test network address`);
    assert.equal(parseSellers("  \n").problem, "Add at least one seller the agent may pay");
  });
});

// Intent: the captain's ask that preprod is live in the app now ("its live, it
// should work"), with the provider key kept on the server and never mainnet.
describe("preprod chain writes", () => {
  const configModule = join(dirname(fileURLToPath(import.meta.url)), "..", "dist", "config.js");
  // A Demeter-style Blockfrost URL and key, as the provider file holds them.
  const KEY = "preprodTestKey0123456789abcdef";

  function configFor(network) {
    // A fresh directory, so no ../.env from this checkout (a running devnet's
    // INDEXER_URL) and no provider file on this machine take part.
    const cwd = mkdtempSync(join(tmpdir(), "app-config-"));
    const out = execFileSync(
      process.execPath,
      ["--input-type=module", "-e", `const m = await import(${JSON.stringify(configModule)}); const c = m.loadConfig(); console.log(JSON.stringify({ chainWrites: c.chainWrites, reason: c.reason, indexerUrl: c.indexerUrl, relay: c.relay }));`],
      {
        cwd,
        env: {
          PATH: process.env.PATH,
          HOME: cwd,
          DEVEX_PROVIDER_ENV: join(cwd, "none.env"),
          CARDANO_NETWORK: network,
          BLOCKFROST_URL: "https://blockfrost-preprod.example.demeter.run/api/v0",
          BLOCKFROST_PROJECT_ID: KEY,
          BLOCKFROST_NETWORK: network,
        },
      },
    );
    return JSON.parse(out);
  }

  it("turns chain writes on for preprod with a Blockfrost URL and key, and names no closing date", () => {
    const c = configFor("preprod");
    assert.equal(c.chainWrites, true);
    assert.equal(c.reason, "Live on preprod.");
    assert.equal(c.indexerUrl, null);
    assert.deepEqual(c.relay, { url: "https://blockfrost-preprod.example.demeter.run/api/v0", key: KEY });
  });

  it("keeps chain writes off on mainnet with the same settings", () => {
    const c = configFor("mainnet");
    assert.equal(c.chainWrites, false);
    assert.equal(c.relay, null);
  });

  describe("the relay to the provider", () => {
    // Stands in for the Blockfrost API: it records what reached it and answers
    // with a preprod latest-block body.
    const seen = [];
    let upstream;
    let relayUrl = "";
    let closeRelay = async () => {};
    const operatorWords = MeshWallet.brew();
    let operator = "";
    const BLOCK = { hash: "4ebf5ca0bce4e5c9aa4fc4f7d0b6d1e2c3f4a5b6c7d8e9f00112233445566778", slot: 108_000_000, height: 4_100_000, epoch: 230 };

    before(async () => {
      upstream = createServer((req, res) => {
        seen.push({ url: req.url, key: req.headers["dmtr-api-key"] });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(BLOCK));
      });
      await new Promise((done) => upstream.listen(0, "127.0.0.1", done));
      const base = `http://127.0.0.1:${upstream.address().port}/api/v0`;
      operator = await new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: Array.isArray(operatorWords) ? operatorWords : operatorWords.split(" ") } }).getChangeAddress();
      const started = await start({
        port: 0,
        dbPath: join(mkdtempSync(join(tmpdir(), "app-relay-")), "app.sqlite"),
        serveClient: false,
        config: {
          env: { network: "preprod", networkId: 0, provider: { kind: "blockfrost-url", url: base, key: KEY } },
          provider: null,
          chainWrites: true,
          reason: "Live on preprod.",
          indexerUrl: null,
          relay: { url: base, key: KEY },
          operatorAddress: operator,
        },
      });
      relayUrl = started.url;
      closeRelay = started.close;
    });

    after(async () => {
      await closeRelay();
      await new Promise((done) => upstream.close(done));
    });

    it("tells the page where the relay is and never the key", async () => {
      const res = await fetch(`${relayUrl}/api/config`);
      const text = await res.text();
      const body = JSON.parse(text);
      assert.equal(body.network, "preprod");
      assert.equal(body.chainWrites, true);
      assert.equal(body.relayUrl, "/blockfrost");
      assert.equal(text.includes(KEY), false);
    });

    it("refuses a visitor who has not signed in and sends nothing upstream", async () => {
      const before = seen.length;
      const res = await fetch(`${relayUrl}/blockfrost/blocks/latest`);
      assert.equal(res.status, 401);
      assert.equal(seen.length, before);
    });

    async function sessionOn(words) {
      const saved = url;
      url = relayUrl;
      try {
        return await signedSession(words);
      } finally {
        url = saved;
      }
    }

    // Intent: the captain's choice on the review that only the operator's
    // address may launch the shared preprod fee settings.
    it("refuses fee settings on preprod from any account but the operator's", async () => {
      const { cookie, address } = await sessionOn();
      const res = await fetch(`${relayUrl}/api/chain/protocol`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ txHash: "ab".repeat(32), deployment: { applyDelay: 86_400_000 }, treasury: address }),
      });
      assert.equal(res.status, 403);
    });

    it("lets the operator past that check, with its own address as treasury", async () => {
      const { cookie, address } = await sessionOn(operatorWords);
      assert.equal(address, operator);
      const elsewhere = await fetch(`${relayUrl}/api/chain/protocol`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ txHash: "ab".repeat(32), deployment: { applyDelay: 86_400_000 }, treasury: "addr_test1qsomeoneelse" }),
      });
      assert.equal(elsewhere.status, 400);
      // Past the operator check, the server looks the transaction up; this server has no chain reader, so it is not found.
      const own = await fetch(`${relayUrl}/api/chain/protocol`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ txHash: "ab".repeat(32), deployment: { applyDelay: 86_400_000 }, treasury: address }),
      });
      assert.equal(own.status, 409);
    });

    it("relays a signed-in owner's read with the key added on the server", async () => {
      const { cookie } = await sessionOn();
      const res = await fetch(`${relayUrl}/blockfrost/blocks/latest`, { headers: { cookie } });
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), BLOCK);
      assert.deepEqual(seen.at(-1), { url: "/api/v0/blocks/latest", key: KEY });
    });
  });
});

// Intent: a review finding on opening preprod. An account's fleet and vaults
// from a local devnet are not on preprod, so on preprod that account starts
// with an empty record instead of a launched fleet it cannot use.
describe("chain records per network", () => {
  const LAUNCH = { label: "Fleet launched", txHash: "9f2c4e1b7a6d5c3e8f0a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f6a", at: "2026-12-12T10:04:00.000Z" };
  const record = { fleet: { applyDelay: 0 }, vaults: [], txs: [LAUNCH] };

  it("reads an account's devnet record on the devnet only", () => {
    const db = openDb(join(mkdtempSync(join(tmpdir(), "app-chain-")), "app.sqlite"));
    db.prepare("INSERT INTO accounts (id, address, payment_key_hash) VALUES (?, ?, ?)").run("acct-1", "addr_test1qnew", "cd".repeat(28));
    writeChain(db, "acct-1", "devnet", record);
    assert.deepEqual(readChain(db, "acct-1", "devnet"), record);
    assert.deepEqual(readChain(db, "acct-1", "preprod"), { fleet: null, vaults: [], txs: [] });
    writeChain(db, "acct-1", "preprod", record);
    assert.deepEqual(readChain(db, "acct-1", "preprod"), record);
    assert.deepEqual(readChain(db, "acct-1", "devnet"), { fleet: null, vaults: [], txs: [] });
  });

  it("treats a record saved before the network stamp as a devnet record", () => {
    const db = openDb(join(mkdtempSync(join(tmpdir(), "app-chain-")), "app.sqlite"));
    db.prepare("INSERT INTO accounts (id, address, payment_key_hash) VALUES (?, ?, ?)").run("acct-2", "addr_test1qold", "ab".repeat(28));
    db.prepare("INSERT INTO chain_records (account_id, body) VALUES (?, ?)").run("acct-2", JSON.stringify(record));
    assert.deepEqual(readChain(db, "acct-2", "devnet"), record);
    assert.deepEqual(readChain(db, "acct-2", "preprod"), { fleet: null, vaults: [], txs: [] });
  });
});

// Intent: a bug found landing preprod. lovegate.one refused to record a fee-settings
// launch the page had already seen land, because the provider's backend the
// server asked had not caught up yet. The server must look again before refusing.
describe("recording a preprod transaction the provider has not caught up on", () => {
  it("records it once a later look finds it", async () => {
    const TX = "52a91b0ba54aa5959e345771d147ad582a29daec64a712a5196f9f42af1931cc";
    let looks = 0;
    const lagging = {
      async fetchTxInfo(hash) {
        looks++;
        if (looks < 3) throw new Error("404 Not Found");
        return { hash, block: "ce4f433fcd25597811e98c5862ed63e93a41a5ab41c3202ca14b2fd2f53fa023", height: 5524454 };
      },
    };
    const started = await start({
      port: 0,
      dbPath: join(mkdtempSync(join(tmpdir(), "app-lag-")), "app.sqlite"),
      serveClient: false,
      config: {
        env: { network: "preprod", networkId: 0, provider: { kind: "koios", network: "preprod" } },
        provider: lagging,
        chainWrites: true,
        reason: "Live on preprod.",
        indexerUrl: null,
        relay: null,
      },
    });
    const saved = url;
    url = started.url;
    try {
      const { cookie } = await signedSession();
      const res = await fetch(`${started.url}/api/chain/note`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ txHash: TX, label: "Fleet launched" }),
      });
      assert.equal(res.status, 200);
      assert.equal(looks, 3);
    } finally {
      url = saved;
      await started.close();
    }
  });
});

describe("setup wizard and sessions", () => {
  // Intent: the approved app plan: signed-out visitors land on the setup
  // wizard, a signed-in owner with a live vault on the dashboard.
  it("sends signed-out visitors and owners without a vault to the wizard", async () => {
    const { entryFor } = await import("../dist/shared/session.js");
    assert.equal(entryFor({ signedIn: false, vaults: 0 }), "wizard");
    assert.equal(entryFor({ signedIn: false, vaults: 2 }), "wizard");
    assert.equal(entryFor({ signedIn: true, vaults: 0 }), "wizard");
    assert.equal(entryFor({ signedIn: true, vaults: 1 }), "dashboard");
  });

  it("answers a signed-out visit with no account", async () => {
    const res = await fetch(`${url}/api/session`);
    assert.deepEqual(await res.json(), { account: null, demo: false });
  });

  // Intent: the spec's session statuses Live, Paused, Expired and Closed.
  it("maps a vault, its key expiry and the fleet's frozen flag to a session status", async () => {
    const { sessionStatus } = await import("../dist/shared/session.js");
    const expiresAt = SPEC_NOW + 7 * 86_400_000;
    assert.equal(sessionStatus({ hasVault: true, expiresAt, frozen: false, now: SPEC_NOW }), "Live");
    assert.equal(sessionStatus({ hasVault: true, expiresAt, frozen: null, now: SPEC_NOW }), "Live");
    assert.equal(sessionStatus({ hasVault: true, expiresAt, frozen: true, now: SPEC_NOW }), "Paused");
    assert.equal(sessionStatus({ hasVault: true, expiresAt, frozen: true, now: expiresAt }), "Expired");
    assert.equal(sessionStatus({ hasVault: false, expiresAt: null, frozen: true, now: SPEC_NOW }), "Closed");
  });

  // Intent: the spec's step 4 balance check: the deposit, the float, about 76
  // tADA a vault sets aside, the launch fees and about 3 tADA of signing fees.
  it("asks the wallet to cover the deposit and what the launch and vault need", async () => {
    const { walletNeed } = await import("../dist/shared/session.js");
    assert.equal(walletNeed({ depositAda: 500, floatAda: 10, hasProtocol: true, hasFleet: true }), 589_000_000n);
    assert.equal(walletNeed({ depositAda: 500, floatAda: 10, hasProtocol: false, hasFleet: false }), 599_000_000n);
  });

  // Intent: the spec's step 3 saves the account name on the server.
  it("saves the account name and refuses an empty one", async () => {
    const { cookie } = await signedSession();
    const empty = await fetch(`${url}/api/me`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ name: "   " }),
    });
    assert.equal(empty.status, 400);
    const ok = await fetch(`${url}/api/me`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ name: "Team treasury" }),
    });
    assert.equal(ok.status, 200);
    const me = await (await fetch(`${url}/api/me`, { headers: { cookie } })).json();
    assert.equal(me.name, "Team treasury");
    assert.equal(me.email, null);
  });
});

// Intent: onboarding offers demo entries that reach the dashboard on preprod without a
// sign-in, and /dashboard and /onboarding open the app. The demo is one shared view-only
// wallet: its session, which takes no signature, must not change records or submit
// transactions through the server's provider key, and entering it adds no session per visit.
describe("demo access", () => {
  const DEMO = "addr_test1qqds7nlrq0x2yturce4073dm8s77xzde9zgsezxw2wyudu9d0g5yyqtlwkuh3ml86287jxk9e97r0yjhk2vyahk5yc8qtgqjpn";
  let demoUrl = "";
  let demoDb = "";
  let stop = async () => {};

  before(async () => {
    demoDb = join(mkdtempSync(join(tmpdir(), "app-demo-")), "app.sqlite");
    const started = await start({
      port: 0,
      dbPath: demoDb,
      serveClient: true,
      config: {
        env: { network: "preprod", networkId: 0, provider: { kind: "koios", network: "preprod" } },
        provider: null,
        chainWrites: false,
        reason: "Chain writes off in this test.",
        indexerUrl: null,
        // Nothing listens here: a refused request never reaches the provider.
        relay: { url: "http://127.0.0.1:9/api/v0", key: "demoTestKey" },
        demoAddress: DEMO,
      },
    });
    demoUrl = started.url;
    stop = started.close;
  });

  after(async () => {
    await stop();
  });

  it("signs a visitor in to the demo wallet with no signature, view only", async () => {
    const config = await (await fetch(`${demoUrl}/api/config`)).json();
    assert.equal(config.demo, true);
    const entered = await fetch(`${demoUrl}/api/session/demo`, { method: "POST" });
    assert.equal(entered.status, 200);
    const cookie = entered.headers.get("set-cookie").split(";")[0];
    const session = await (await fetch(`${demoUrl}/api/session`, { headers: { cookie } })).json();
    assert.equal(session.demo, true);
    assert.equal(session.account.address, DEMO);
    assert.equal((await fetch(`${demoUrl}/api/overview`, { headers: { cookie } })).status, 200);
    const rename = await fetch(`${demoUrl}/api/me`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ name: "Taken over" }),
    });
    assert.equal(rename.status, 403);
    const { DEMO_ONLY } = await import("../dist/shared/session.js");
    assert.equal((await rename.json()).error, DEMO_ONLY);
    assert.match(DEMO_ONLY, /view-only demo/);
    assert.match(DEMO_ONLY, /Connect your own wallet/);
    const me = await (await fetch(`${demoUrl}/api/me`, { headers: { cookie } })).json();
    assert.equal(me.name, null);
    const again = await fetch(`${demoUrl}/api/session/demo`, { method: "POST" });
    assert.equal(again.headers.get("set-cookie").split(";")[0], cookie);
  });

  it("keeps the demo wallet owner's email and the transaction submit away from demo visitors", async () => {
    const entered = await fetch(`${demoUrl}/api/session/demo`, { method: "POST" });
    const cookie = entered.headers.get("set-cookie").split(";")[0];
    const db = openDb(demoDb);
    setEmail(db, (await entered.json()).account.id, "owner@example.com");
    db.close();
    const overview = await (await fetch(`${demoUrl}/api/overview`, { headers: { cookie } })).json();
    assert.equal(overview.account.email, null);
    const submit = await fetch(`${demoUrl}/blockfrost/tx/submit`, {
      method: "POST",
      headers: { "content-type": "application/cbor", cookie },
      body: "84a400",
    });
    assert.equal(submit.status, 403);
  });

  it("offers no demo wallet where none is set", async () => {
    assert.equal((await (await fetch(`${url}/api/config`)).json()).demo, false);
    assert.equal((await fetch(`${url}/api/session/demo`, { method: "POST" })).status, 404);
  });

  it("opens the dashboard at /dashboard and the setup wizard at /onboarding", async () => {
    const dash = await fetch(`${demoUrl}/dashboard`, { redirect: "manual" });
    assert.equal(dash.status, 302);
    assert.equal(dash.headers.get("location"), "/app/dashboard");
    const onboarding = await fetch(`${demoUrl}/onboarding`, { redirect: "manual" });
    assert.equal(onboarding.headers.get("location"), "/app/setup");
  });
});
