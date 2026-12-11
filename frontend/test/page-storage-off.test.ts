import { afterAll, describe, expect, it, vi } from "vitest";

// Review findings keep-console-readable-without-storage and
// exercise-storage-off-page-bootstrap: the hosted console's page (main.ts)
// loads and draws its first reading when the browser refuses site storage,
// and sends no owner action. The page runs against a stand-in document and
// server; this server has no deployment record yet, the first thing it reads.

/** The few element calls the page makes, kept so the test can read what it drew. */
class Element {
  attrs: Record<string, string> = {};
  children: (Element | string)[] = [];
  textContent = "";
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
  addEventListener() {}
  querySelector() {
    return null;
  }
}
const text = (e: Element | string): string => (typeof e === "string" ? e : e.textContent + e.children.map(text).join(""));

const app = new Element("main");
const requests: { method: string; url: string }[] = [];
const g = globalThis as unknown as Record<string, unknown>;
Object.assign(g, {
  __NETWORK__: "preprod",
  __PROVIDER_KEYS__: {},
  __OWNER_RELAY__: true,
  __BLOCKFROST_RELAY__: false,
  location: { origin: "http://127.0.0.1:5180" },
  HTMLInputElement: class {},
  document: { createElement: (tag: string) => new Element(tag), getElementById: (id: string) => (id === "app" ? app : null), querySelectorAll: () => [], activeElement: null },
});
// What a browser with site storage off does on any use of it.
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  get() {
    throw new DOMException("The operation is insecure.", "SecurityError");
  },
});
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string, init?: RequestInit) => {
  requests.push({ method: init?.method ?? "GET", url: String(input) });
  return new Response(JSON.stringify({ error: "not found" }), { status: 404, headers: { "content-type": "application/json" } });
}) as typeof fetch;
const interval = vi.spyOn(globalThis, "setInterval").mockImplementation((() => 0) as never);

afterAll(() => {
  globalThis.fetch = realFetch;
  interval.mockRestore();
  delete (globalThis as { localStorage?: unknown }).localStorage;
});

describe("the hosted console's page with site storage off", () => {
  it("loads, draws its first reading and sends no owner action", async () => {
    await import("../src/main");
    for (let i = 0; i < 50 && app.children.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
    expect(app.children.map(text)).toEqual(["No deployment for preprod: run the deploy steps in the README."]);
    expect(requests).toEqual([{ method: "GET", url: "/api/deployment" }]);
  });
});
