import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { build } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// The homepage replay is published on GitHub Pages from main (.github/workflows/
// pages.yml). Pages serves a project site under /<repository>/, not at the
// domain's root, and opens index.html there: the build must name the page
// index.html and point at its scripts, styles and images relatively, or the
// published page loads without them.

let out: string;
let html: string;

beforeAll(async () => {
  out = mkdtempSync(join(tmpdir(), "pages-build-"));
  process.env.PAGES_OUT_DIR = out;
  try {
    await build({ configFile: resolve(__dirname, "..", "vite.pages.config.ts"), logLevel: "silent" });
  } finally {
    delete process.env.PAGES_OUT_DIR;
  }
  html = readFileSync(join(out, "index.html"), "utf-8");
}, 120_000);

afterAll(() => rmSync(out, { recursive: true, force: true }));

describe("GitHub Pages build of the homepage replay", () => {
  it("publishes the replay alone, as index.html", () => {
    expect(readdirSync(out).filter((f) => f.endsWith(".html"))).toEqual(["index.html"]);
    expect(html).toContain("<title>LG1 by Lovegate: give the agent a budget, not the treasury</title>");
  });

  it("loads every script, style and image relative to the page, so it works under /lovegate-one/", () => {
    const refs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]!);
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) expect(ref).toMatch(/^\.\//);
    const css = readdirSync(join(out, "assets")).filter((f) => f.endsWith(".css"));
    for (const file of css) expect(readFileSync(join(out, "assets", file), "utf-8")).not.toMatch(/url\(\/(?!\/)/);
  });
});
