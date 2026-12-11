import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";

import { fleetIdentity, parseDeployment } from "agentic-defi-off-chain";
import { afterAll, describe, expect, it, vi } from "vitest";

// The hosted console's page (main.ts) loads and draws its readings when the
// browser refuses site storage, and a press of an owner control that is
// otherwise ready to send says why it sends no signing request. A page loaded
// while the server's signer holds an action of unknown outcome draws its
// owner controls off and says which. The page runs against a stand-in
// document, this repository's preprod deployment record, a stand-in console
// server, a stand-in Koios that knows the chain's tip and holds nothing else,
// and the fleet's Settings read as a running fleet of the record's agents.

vi.mock("agentic-defi-off-chain", async (importOriginal) => {
  const real = await importOriginal<typeof import("agentic-defi-off-chain")>();
  class Fleet extends real.Fleet {
    override async read() {
      return { members: ["0c60a8a95dc6e944c9354ab209bc30dcd1c47175093e91102d6acfe5"], threshold: 1, frozen: false, pending: null };
    }
  }
  return { ...real, Fleet };
});

/** The few element calls the page makes, kept so the test can read what it drew and press its buttons. */
class Element {
  attrs: Record<string, string> = {};
  children: (Element | string)[] = [];
  textContent = "";
  listeners: Record<string, (() => unknown)[]> = {};
  constructor(readonly tag: string) {}
  setAttribute(k: string, v: string) {
    this.attrs[k] = v;
  }
  removeAttribute(k: string) {
    delete this.attrs[k];
  }
  append(...c: (Element | string)[]) {
    this.children.push(...c);
  }
  replaceChildren(...c: (Element | string)[]) {
    this.children = c;
  }
  replaceWith() {}
  addEventListener(type: string, f: () => unknown) {
    (this.listeners[type] ??= []).push(f);
  }
  querySelector() {
    return null;
  }
}
const text = (e: Element | string): string => (typeof e === "string" ? e : e.textContent + e.children.map(text).join(""));
const all = (e: Element | string): Element[] => (typeof e === "string" ? [] : [e, ...e.children.flatMap(all)]);

const deployment = readFileSync(resolve(import.meta.dirname, "../../deployments/preprod.json"), "utf8");
const d = parseDeployment(deployment);
// Preprod's tip time near this demo's runs, in seconds.
const TIP = 1_797_010_000;
const ID = "ab".repeat(32);
// A refill the agent queued for the owner, as the CLI writes it, still valid at the tip.
const queued = {
  id: ID,
  vault: d.vaults[0]!.name,
  amount: "8000000",
  fee: "1000000",
  unit: "lovelace",
  to: d.vaults[0]!.float,
  txHash: ID,
  partialTx: "84a400",
  validUntil: (TIP + 600) * 1000,
  createdAt: (TIP - 60) * 1000,
};

// While set, the chain's tip is answered only once it resolves: a refresh
// then waits between its signer reading and its drawing.
let stall: Promise<void> | null = null;
const koios: Server = createServer((req, res) => {
  req.resume();
  req.on("end", async () => {
    if (req.url === "/koios/api/v1/tip") await stall;
    if (req.url === "/koios/api/v1/tip") return res.end(JSON.stringify([{ block_time: TIP, abs_slot: 112_240_000, block_height: 4_118_230 }]));
    if (req.url === "/koios/api/v1/blocks/latest") return res.writeHead(404).end("{}");
    res.end("[]");
  });
});
await new Promise<void>((r) => koios.listen(0, "127.0.0.1", r));

let app = new Element("main");
const JOB = "9b1d4c07e2a85f36";
let held: string | null = null;
let signerFleet = fleetIdentity(d);
// The fleet the held job ran for, as the signer names it.
let heldFleet = fleetIdentity(d);
let served = deployment;
const requests: { method: string; url: string }[] = [];
const g = globalThis as unknown as Record<string, unknown>;
Object.assign(g, {
  __NETWORK__: "preprod",
  __PROVIDER_KEYS__: {},
  __OWNER_RELAY__: true,
  __BLOCKFROST_RELAY__: false,
  // The page reads Koios through its own server's /koios route.
  location: { origin: `http://127.0.0.1:${(koios.address() as AddressInfo).port}` },
  HTMLInputElement: class {},
  // No browser wallet installed.
  window: {},
  document: { createElement: (tag: string) => new Element(tag), getElementById: (id: string) => (id === "app" ? app : null), querySelectorAll: () => [], activeElement: null },
});
// What a browser with site storage off does on any use of it.
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  get() {
    throw new DOMException("The operation is insecure.", "SecurityError");
  },
});
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string, init?: RequestInit) => {
  const url = String(input);
  if (!url.startsWith("/")) return realFetch(input, init);
  requests.push({ method: init?.method ?? "GET", url });
  if (url === "/api/deployment") return new Response(served, { status: 200 });
  if (url === "/api/owner/info") return json({ connection: "preprod via Koios public API", fleet: signerFleet, latest: null, unresolved: held, unresolvedFleet: held === null ? null : heldFleet });
  // The signer cannot answer an acknowledgment now, and keeps holding the job.
  if (url === `/api/owner/acknowledge/${JOB}`) return new Response(JSON.stringify({ error: "busy" }), { status: 503 });
  if (url === "/api/live-agent") return json(["round 7: budget left 12 ADA, float 9 ADA, in the vault 40 ADA"]);
  if (url === "/api/pending") return json([{ file: ID, request: queued }]);
  return new Response("{}", { status: 404 });
}) as typeof fetch;
// The page's periodic refresh, run by the test when it chooses.
let tick: () => void = () => {};
const interval = vi.spyOn(globalThis, "setInterval").mockImplementation(((f: () => void) => {
  tick = f;
  return 0;
}) as never);

afterAll(() => {
  globalThis.fetch = realFetch;
  interval.mockRestore();
  delete (globalThis as { localStorage?: unknown }).localStorage;
  koios.close();
});

/** Load the page once more, as a browser reload does, and wait for its first drawing. */
async function load(): Promise<void> {
  app = new Element("main");
  requests.length = 0;
  vi.resetModules();
  await import("../src/main");
  for (let i = 0; i < 200 && app.children.length === 0; i++) await new Promise((r) => setTimeout(r, 25));
}
const button = (label: string) => all(app).find((e) => e.tag === "button" && text(e) === label);
const press = async (e: Element) => void (await Promise.all((e.listeners.click ?? []).map((f) => f())));

describe("the hosted console's page with site storage off", () => {
  it("draws its readings, and a freeze press says it sends nothing without storage", async () => {
    held = null;
    await load();
    const drawn = text(app);
    expect(drawn).toContain("Live agent");
    expect(drawn).toContain("round 7: budget left 12 ADA, float 9 ADA, in the vault 40 ADA");
    expect(drawn).toContain("Waiting for your co-sign");
    expect(drawn).toContain(`${queued.vault}: refill 8 ADA to its float, fee 1 ADA`);
    const freeze = button("Freeze every agent")!;
    expect(freeze).toBeDefined();
    // Drawn on: the signer answers for this fleet, and nothing is unresolved.
    expect(freeze.attrs.disabled).toBeUndefined();
    await press(freeze);
    expect(text(app)).toContain("Not started: this browser cannot read its record of owner presses (site storage is off)");
    expect(requests.filter((r) => r.method !== "GET")).toEqual([]);
    // The control is given back: nothing went out.
    expect(freeze.attrs.disabled).toBeUndefined();
  }, 60_000);
});

describe("the hosted console's page while the signer holds an action of unknown outcome", () => {
  it("draws owner controls off, names the job, a press sends nothing, and they stay off while the signer does not confirm the operator's check", async () => {
    held = JOB;
    await load();
    expect(text(app)).toContain(`The server's signer holds job ${JOB}, whose outcome is not known yet.`);
    const freeze = button("Freeze every agent")!;
    expect(freeze.attrs.disabled).toBe("");
    await press(freeze);
    expect(requests.filter((r) => r.method !== "GET")).toEqual([]);
    await press(button("I checked the chain: turn owner actions back on")!);
    await vi.waitFor(() => expect(text(app)).toContain(`Owner actions stay off: the signer did not confirm it let job ${JOB} go (busy).`));
    expect(text(app)).not.toContain("Owner actions are back on.");
    expect(requests.filter((r) => r.method !== "GET")).toEqual([{ method: "POST", url: `/api/owner/acknowledge/${JOB}` }]);
  }, 60_000);
});

describe("the hosted console's page while a signer acting on another fleet holds an action", () => {
  it("shows the hold read-only, with no acknowledgment to press", async () => {
    held = JOB;
    signerFleet = "preprod:4d1e2c3b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f00f#0";
    await load();
    expect(text(app)).toContain(`The server's signer holds job ${JOB}, whose outcome is not known yet.`);
    expect(button("Check again")).toBeDefined();
    expect(button("I checked the chain: turn owner actions back on")).toBeUndefined();
    expect(button("Freeze every agent")!.attrs.disabled).toBe("");
  }, 60_000);
});

describe("the hosted console's page while a redeploy is read but not yet drawn", () => {
  it("sends no acknowledgment from the old fleet's line, and keeps the old fleet's job read-only once the new fleet is drawn", async () => {
    held = JOB;
    signerFleet = fleetIdentity(d);
    heldFleet = fleetIdentity(d);
    served = deployment;
    await load();
    const oldAck = button("I checked the chain: turn owner actions back on")!;
    expect(oldAck).toBeDefined();
    // The fleet was redeployed; the signer acts on the new one and still
    // holds the job that ran for the old one.
    const redeployed = JSON.parse(deployment);
    redeployed.fleet.seedUtxo.txHash = "4d".repeat(32);
    served = JSON.stringify(redeployed, null, 2);
    signerFleet = fleetIdentity(parseDeployment(served));
    let release!: () => void;
    stall = new Promise<void>((r) => (release = r));
    const reads = () => requests.filter((r) => r.url === "/api/owner/info").length;
    const before = reads();
    tick();
    await vi.waitFor(() => expect(reads()).toBeGreaterThan(before));
    // The old fleet's readings are still on screen: its line sends nothing.
    await press(oldAck);
    await vi.waitFor(() => expect(text(app)).toContain(`Owner actions stay off: the signer did not confirm it let job ${JOB} go (this page does not show the fleet the signer acts on and the action ran for)`));
    expect(button("I checked the chain: turn owner actions back on")).toBeUndefined();
    expect(requests.filter((r) => r.method !== "GET")).toEqual([]);
    const oldFreeze = button("Freeze every agent");
    release();
    stall = null;
    // The new fleet's readings are drawn; the old fleet's job can be
    // acknowledged only from a page showing that fleet, so none is offered.
    await vi.waitFor(() => expect(button("Freeze every agent")).not.toBe(oldFreeze));
    expect(button("I checked the chain: turn owner actions back on")).toBeUndefined();
    expect(button("Check again")).toBeDefined();
    expect(requests.filter((r) => r.method !== "GET")).toEqual([]);
  }, 60_000);
});

describe("the hosted console's page while a redeploy whose signer holds a new fleet's action is read but not yet drawn", () => {
  it("offers no acknowledgment until the new fleet's readings are drawn, then offers it", async () => {
    held = null;
    signerFleet = fleetIdentity(d);
    heldFleet = fleetIdentity(d);
    served = deployment;
    stall = null;
    await load();
    const ack = "I checked the chain: turn owner actions back on";
    // The fleet was redeployed, and an action that ran for the new fleet is
    // held by the signer, which acts on the new fleet.
    const redeployed = JSON.parse(deployment);
    redeployed.fleet.seedUtxo.txHash = "4d".repeat(32);
    served = JSON.stringify(redeployed, null, 2);
    signerFleet = fleetIdentity(parseDeployment(served));
    heldFleet = signerFleet;
    held = JOB;
    let release!: () => void;
    stall = new Promise<void>((r) => (release = r));
    const reads = () => requests.filter((r) => r.url === "/api/owner/info").length;
    const before = reads();
    tick();
    await vi.waitFor(() => expect(text(app)).toContain(`The server's signer holds job ${JOB}, whose outcome is not known yet.`));
    expect(reads()).toBeGreaterThan(before);
    // The old fleet's readings are still on screen: the line is read-only.
    expect(button(ack)).toBeUndefined();
    expect(button("Check again")).toBeDefined();
    const oldFreeze = button("Freeze every agent");
    release();
    stall = null;
    await vi.waitFor(() => expect(button("Freeze every agent")).not.toBe(oldFreeze));
    expect(button(ack)).toBeDefined();
    expect(requests.filter((r) => r.method !== "GET")).toEqual([]);
    held = null;
  }, 60_000);
});

describe("the hosted console's page when the operator's check finds the signer replaced by one of another fleet", () => {
  it("keeps the line read-only, with Check again, until a later reading finds the signer back on the fleet shown", async () => {
    held = JOB;
    signerFleet = fleetIdentity(d);
    heldFleet = fleetIdentity(d);
    served = deployment;
    stall = null;
    await load();
    const ack = "I checked the chain: turn owner actions back on";
    expect(button(ack)).toBeDefined();
    // The signer is replaced by one acting on another fleet; the page's last
    // reading of it still names the fleet on screen.
    signerFleet = "preprod:4d1e2c3b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f00f#0";
    await press(button(ack)!);
    await vi.waitFor(() => expect(text(app)).toContain("the signer now acts on another fleet than this page shows"));
    expect(button(ack)).toBeUndefined();
    expect(button("Check again")).toBeDefined();
    expect(requests.filter((r) => r.method !== "GET")).toEqual([{ method: "POST", url: `/api/owner/acknowledge/${JOB}` }]);
    // A later reading finds the signer acting on the fleet shown again.
    signerFleet = fleetIdentity(d);
    const reads = () => requests.filter((r) => r.url === "/api/owner/info").length;
    const before = reads();
    tick();
    await vi.waitFor(() => expect(reads()).toBeGreaterThan(before));
    await vi.waitFor(() => expect(button(ack)).toBeDefined());
  }, 60_000);
});
