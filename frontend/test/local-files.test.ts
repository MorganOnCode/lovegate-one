import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

// The console server's queue route (vite.config.ts, localFiles). A queued
// co-sign request tells the agent its refill still waits, so the hosted
// demo's server, whose owner signer removes an entry once the refill is
// readable, removes none itself (review finding retain-browser-cosign-until-ready).

const data = mkdtempSync(join(tmpdir(), "console-data-"));
process.env.CONSOLE_DATA_ROOT = data;
const { localFiles } = await import("../vite.config");

const ID = "c6eddfe0f627fb9961995024a206112d898ac536171acc6e79ea9485d27ab1f9";
const queued = join(data, "off-chain", "pending", "preprod", `${ID}.json`);

afterAll(() => rmSync(data, { recursive: true, force: true }));

/** Ask a server running only the queue route to remove the request; its answer's status. */
async function remove(hosted: boolean): Promise<number> {
  type Middleware = (req: IncomingMessage, res: ServerResponse, next: () => void) => void;
  let route!: Middleware;
  const plugin = localFiles("preprod", hosted) as { configureServer: (s: unknown) => void };
  plugin.configureServer({ middlewares: { use: (m: Middleware) => (route = m) } });
  const server = createServer((req, res) =>
    route(req, res, () => {
      res.statusCode = 404;
      res.end();
    }),
  );
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    const { port } = server.address() as AddressInfo;
    return (await fetch(`http://127.0.0.1:${port}/api/pending/${ID}`, { method: "DELETE" })).status;
  } finally {
    server.close();
  }
}

describe("the console server's queue", () => {
  it("keeps a queued request when the hosted demo is asked to remove it", async () => {
    mkdirSync(join(data, "off-chain", "pending", "preprod"), { recursive: true });
    writeFileSync(queued, "{}");
    expect(await remove(true)).toBe(405);
    expect(existsSync(queued)).toBe(true);
    // A local console, whose page removes the entry once the refill shows, still can.
    expect(await remove(false)).toBe(200);
    expect(existsSync(queued)).toBe(false);
  });
});
