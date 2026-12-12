import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";

export default defineConfig({
  plugins: [
    react(),
    nodePolyfills({
      include: ["buffer", "crypto", "stream", "util", "events", "process"],
      globals: { Buffer: false, global: false, process: false },
    }),
  ],
  // The server keeps / for the homepage in home/ and serves this client under /app/.
  base: "/app/",
  build: { outDir: "dist/client", emptyOutDir: true },
  server: { port: 4173, proxy: { "/api": "http://127.0.0.1:4174" } },
});
