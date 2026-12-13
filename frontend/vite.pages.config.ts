import { renameSync } from "node:fs";
import { resolve } from "node:path";

import { defineConfig } from "vite";

// The public copy of the homepage replay for GitHub Pages: landing.html alone,
// built as the site's index.html. It deliberately does not import
// vite.config.ts, which reads the project's .env files and the provider key
// file; this build sees no environment, so no key can reach its bundle.
// GitHub Pages serves the site under /<repository>/, so every asset path is
// relative (base "./").
export default defineConfig({
  root: __dirname,
  base: "./",
  envDir: false,
  // The replay signs nothing; with no relay the page offers no /live console link.
  define: { __OWNER_RELAY__: "false" },
  plugins: [
    {
      name: "pages-index",
      // Pages serves index.html at the site's root; the source page keeps its
      // name. Vite writes HTML pages after generateBundle, so the rename runs
      // on the written file.
      writeBundle(options) {
        renameSync(resolve(options.dir!, "landing.html"), resolve(options.dir!, "index.html"));
      },
    },
  ],
  build: {
    target: "es2022",
    outDir: process.env.PAGES_OUT_DIR ?? resolve(__dirname, "dist-pages"),
    emptyOutDir: true,
    rollupOptions: { input: resolve(__dirname, "landing.html") },
  },
});
