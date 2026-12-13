import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { defineConfig } from "vite";

// The project's GitHub Pages site, the backup of lovegate.one: the LG1
// homepage (app/home, the files lovegate.one serves at /) at the site's root,
// and the homepage replay (landing.html) at replay/. Pages publishes this on
// every push to main, so the backup always matches the main branch.
//
// It deliberately does not import vite.config.ts, which reads the project's
// .env files and the provider key file. This build loads no .env file (envDir
// false) and exposes no process variable to the page (envPrefix matches none),
// so no key can reach its bundle. GitHub Pages serves the site under
// /<repository>/, so every asset path is relative (base "./").

/** The homepage's links into the user app, which only lovegate.one's server runs. */
export const APP_LINK = { home: 'href="/app/"', pages: 'href="https://lovegate.one/app/"' };

const homeDir = resolve(__dirname, "..", "app", "home");

export default defineConfig({
  root: __dirname,
  base: "./",
  envDir: false,
  envPrefix: ["PAGES_BUILD_UNUSED_"],
  // The replay signs nothing; with no relay the page offers no /live console link.
  define: { __OWNER_RELAY__: "false" },
  plugins: [
    {
      name: "pages-site",
      // Vite writes HTML pages after generateBundle, so the moves run on the written files.
      writeBundle(options) {
        const out = options.dir!;
        // The replay moves one folder down, so its references to the shared assets/ folder gain a "../".
        mkdirSync(resolve(out, "replay"), { recursive: true });
        const replay = readFileSync(resolve(out, "landing.html"), "utf-8").replaceAll('"./assets/', '"../assets/');
        writeFileSync(resolve(out, "replay", "index.html"), replay);
        rmSync(resolve(out, "landing.html"));
        cpSync(homeDir, out, { recursive: true });
        // The user app needs lovegate.one's server; on the backup its links go there.
        const home = resolve(out, "index.html");
        writeFileSync(home, readFileSync(home, "utf-8").replaceAll(APP_LINK.home, APP_LINK.pages));
      },
    },
  ],
  build: {
    target: "es2022",
    outDir: resolve(__dirname, "dist-pages"),
    emptyOutDir: true,
    rollupOptions: { input: resolve(__dirname, "landing.html") },
  },
});
