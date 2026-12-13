import { readFileSync } from "node:fs";
import { createServer } from "node:http";

import { parseDeployment, serializeDeployment } from "agentic-defi-off-chain";
import { describe, expect, it } from "vitest";

import { loadConnectedRecord } from "../src/approvals.js";
import { latestVault } from "../src/latest.js";

// Intent (follow-up from a devnet run): a running MCP server keeps refilling
// after the owner changes the vault's limits, without a restart. The owner's
// change makes the app store a new vault record; the server's next tool call
// must use it. The record is the committed preprod record; the "after" record
// is the same with agent-1's budget and co-sign amount changed, the two
// fields the app's Change limits form sets.

const before = parseDeployment(readFileSync(new URL("../../deployments/preprod.json", import.meta.url), "utf-8"));
const after = {
  ...before,
  vaults: before.vaults.map((v) => (v.name === "agent-1" ? { ...v, maxSpend: 50_000_000n, cosignAbove: 20_000_000n } : v)),
};

/** Answers /api/agent/deployment as the app does, with whatever `answer` holds at the time. */
async function appStandIn(answer: () => { status: number; body: string }) {
  const server = createServer((req, res) => {
    const { status, body } = req.url === "/api/agent/deployment" ? answer() : { status: 404, body: "{}" };
    res.writeHead(status, { "content-type": "application/json" });
    res.end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    approvalsUrl: `http://127.0.0.1:${port}/api/approvals`,
    close: () => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}

const served = (record: typeof before) => ({ status: 200, body: `{"record":${serializeDeployment({ ...record, vaults: record.vaults.filter((v) => v.name === "agent-1") })}}` });

describe("the vault record a running MCP server uses", () => {
  it("is the owner's new limits on the call after the app stores them", async () => {
    let answer = served(before);
    const app = await appStandIn(() => answer);
    try {
      const load = () => loadConnectedRecord(app.approvalsUrl, "agent-token");
      const first = await load();
      const current = latestVault(load, "agent-1", { record: first, vault: first.vaults[0]! }, () => {});
      expect((await current()).vault).toMatchObject({ maxSpend: 30_000_000n, cosignAbove: 10_000_000n });
      answer = served(after);
      expect((await current()).vault).toMatchObject({ maxSpend: 50_000_000n, cosignAbove: 20_000_000n });
    } finally {
      await app.close();
    }
  });

  it("stays the last one read while the app does not answer or no longer lists the vault", async () => {
    let answer = served(after);
    const app = await appStandIn(() => answer);
    const warnings: string[] = [];
    try {
      const load = () => loadConnectedRecord(app.approvalsUrl, "agent-token");
      const first = await load();
      const current = latestVault(load, "agent-1", { record: first, vault: first.vaults[0]! }, (m) => warnings.push(m));
      answer = { status: 503, body: "{}" };
      expect((await current()).vault).toMatchObject({ maxSpend: 50_000_000n, cosignAbove: 20_000_000n });
      // The app answers 404 once the owner closed the vault (agentDeployment).
      answer = { status: 404, body: '{"error":"Fund the vault before connecting the agent"}' };
      expect((await current()).vault).toMatchObject({ maxSpend: 50_000_000n, cosignAbove: 20_000_000n });
      expect(warnings).toEqual([expect.stringMatching(/\(503\)/), expect.stringMatching(/\(404\)/)]);
    } finally {
      await app.close();
    }
  });
});
