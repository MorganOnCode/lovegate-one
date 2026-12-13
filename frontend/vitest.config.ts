import { defineConfig } from "vitest/config";

import { MESH_PACKAGES } from "./vite.config";

// Tests load no project configuration: vite.config.ts's configuration reads
// the project's .env files, the provider key file and the live signer's
// settings, which no test may need. They take only its list of Mesh's
// packages, so Mesh resolves as the console resolves it.
export default defineConfig({ resolve: { dedupe: MESH_PACKAGES }, test: { include: ["test/**/*.test.ts"] } });
