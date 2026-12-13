import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";

import { MeshWallet } from "@meshsdk/core";

import { start } from "../dist/server.js";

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
      reason: "Preprod stays closed until 13 Dec 18:00 UTC. Chain writes need a local devnet.",
      indexerUrl: null,
    },
  });
  url = started.url;
  close = started.close;
});

after(async () => {
  await close();
});

async function signedSession() {
  const words = MeshWallet.brew();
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
  it("refuses to record a transaction while preprod is closed", async () => {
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
