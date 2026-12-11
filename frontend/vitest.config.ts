import { defineConfig } from "vitest/config";

// Tests load no project configuration: vite.config.ts reads the project's
// .env files, the provider key file and the live signer's settings, which no
// test may need.
export default defineConfig({ test: { include: ["test/**/*.test.ts"] } });
