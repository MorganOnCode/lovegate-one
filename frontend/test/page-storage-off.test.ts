import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";

import { fleetIdentity, parseDeployment } from "agentic-defi-off-chain";
import { afterAll, describe, expect, it, vi } from "vitest";

// The hosted console's page (main.ts) loads and draws its readings when the
// browser refuses site storage, and a press of an owner control sends no
// signing request. The page runs against a stand-in document, this
// repository's preprod deployment record, a stand-in console server and a
// stand-in Koios that knows the chain's tip and holds nothing else.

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

const koios: Server = createServer((req, res) => {
  req.resume();
  req.on("end", () => {
    if (req.url === "/koios/api/v1/tip") return res.end(JSON.stringify([{ block_time: TIP, abs_slot: 112_240_000, block_height: 4_118_230 }]));
    if (req.url === "/koios/api/v1/blocks/latest") return res.writeHead(404).end("{}");
    res.end("[]");
  });
});
await new Promise<void>((r) => koios.listen(0, "127.0.0.1", r));

const app = new Element("main");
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
  if (url === "/api/deployment") return new Response(deployment, { status: 200 });
  if (url === "/api/owner/info") return json({ connection: "preprod via Koios public API", fleet: fleetIdentity(d), latest: null, unresolved: null });
  if (url === "/api/live-agent") return json(["round 7: budget left 12 ADA, float 9 ADA, in the vault 40 ADA"]);
  if (url === "/api/pending") return json([{ file: ID, request: queued }]);
  return new Response("{}", { status: 404 });
}) as typeof fetch;
const interval = vi.spyOn(globalThis, "setInterval").mockImplementation((() => 0) as never);

afterAll(() => {
  globalThis.fetch = realFetch;
  interval.mockRestore();
  delete (globalThis as { localStorage?: unknown }).localStorage;
  koios.close();
});

describe("the hosted console's page with site storage off", () => {
  it("draws its readings, and a co-sign press sends no signing request", async () => {
    await import("../src/main");
    for (let i = 0; i < 200 && app.children.length === 0; i++) await new Promise((r) => setTimeout(r, 25));
    const drawn = text(app);
    expect(drawn).toContain("Live agent");
    expect(drawn).toContain("round 7: budget left 12 ADA, float 9 ADA, in the vault 40 ADA");
    expect(drawn).toContain("Waiting for your co-sign");
    expect(drawn).toContain(`${queued.vault}: refill 8 ADA to its float, fee 1 ADA`);
    const press = all(app).find((e) => e.tag === "button" && text(e) === "Check, co-sign and submit");
    expect(press).toBeDefined();
    await Promise.all((press!.listeners.click ?? []).map((f) => f()));
    expect(requests.filter((r) => r.method !== "GET")).toEqual([]);
  }, 60_000);
});
