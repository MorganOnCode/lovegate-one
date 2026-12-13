import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { build } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// The GitHub Pages site (.github/workflows/pages.yml) is lovegate.one's backup:
// the captain asked for the Pages copy to match the website ("one cannot
// outstrip the other") and to be named on the 404 and error pages. Pages
// serves a project site under /<repository>/ and opens index.html there, so
// every page must point at its files relatively.

const home = resolve(__dirname, "..", "..", "app", "home");
let out: string;

beforeAll(async () => {
  out = mkdtempSync(join(tmpdir(), "pages-build-"));
  await build({ configFile: resolve(__dirname, "..", "vite.pages.config.ts"), build: { outDir: out }, logLevel: "silent" });
}, 120_000);

afterAll(() => rmSync(out, { recursive: true, force: true }));

const read = (...path: string[]) => readFileSync(join(...path), "utf-8");
const refs = (html: string) => [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]!);

describe("GitHub Pages backup of lovegate.one", () => {
  it("serves lovegate.one's homepage at its root, with only the app links pointing back at lovegate.one", () => {
    const site = read(home, "index.html");
    expect(site).toContain('href="/app/"');
    expect(read(out, "index.html")).toBe(site.replaceAll('href="/app/"', 'href="https://lovegate.one/app/"'));
    for (const file of ["css/site.css", "assets/characters/hero.png"]) {
      expect(readFileSync(join(out, file))).toEqual(readFileSync(join(home, file)));
    }
  });

  it("answers a missing page and an outage with lovegate.one's own 404 and offline pages", () => {
    for (const page of ["404.html", "offline.html"]) {
      const html = read(out, page);
      expect(html).toBe(read(home, page));
      expect(refs(html)).toContain("https://morganoncode.github.io/lovegate-one/");
    }
  });

  it("publishes the replay at replay/, loading its scripts, styles and images from the site's assets/", () => {
    const replay = read(out, "replay", "index.html");
    expect(replay).toContain("<title>Preprod replay · LG1 by Lovegate: smart accounts for AI agents and treasuries on Cardano</title>");
    const assets = refs(replay).filter((r) => !r.startsWith("data:"));
    expect(assets.length).toBeGreaterThan(0);
    for (const ref of assets) {
      expect(ref).toMatch(/^\.\.\/assets\//);
      expect(readdirSync(join(out, "assets"))).toContain(ref.slice("../assets/".length));
    }
    const css = readdirSync(join(out, "assets")).filter((f) => f.endsWith(".css"));
    for (const file of css) expect(read(out, "assets", file)).not.toMatch(/url\(\/(?!\/)/);
  });

  it("publishes Cloudflare's server-down pages with the marker Cloudflare requires and the backup link", () => {
    for (const [page, marker] of [["cf-500.html", "::CLOUDFLARE_ERROR_500S_BOX::"], ["cf-1000.html", "::CLOUDFLARE_ERROR_1000S_BOX::"]]) {
      const html = read(out, page!);
      expect(html).toBe(read(home, page!));
      expect(html).toContain(marker);
      expect(refs(html)).toContain("https://morganoncode.github.io/lovegate-one/");
    }
  });

  it("holds no other page at its root", () => {
    expect(readdirSync(out).filter((f) => f.endsWith(".html")).sort()).toEqual(["404.html", "cf-1000.html", "cf-500.html", "index.html", "offline.html"]);
  });
});
