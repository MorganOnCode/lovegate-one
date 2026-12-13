import { createServer } from "node:http";

import { type DeploymentRecord, serializeDeployment, type VaultDeployment } from "agentic-defi-off-chain";
import { describe, expect, it } from "vitest";

import { loadConnectedRecord } from "../src/approvals.js";
import { latestVault } from "../src/latest.js";

// Intent (follow-up from a devnet run): a running MCP server keeps refilling
// after the owner changes the vault's limits, without a restart. The owner's
// change makes the app store a new vault record; the server's next budget,
// refill or pay call must use it, and only for the vault the server started
// with.
//
// The record is this test's own copy of a preprod deployment record (fee and
// fleet Settings, one ADA vault); `limited` is the same vault with a new
// budget and co-sign amount, two of the three fields the app's Change limits
// form sets (the third is the key expiry).

const vault: VaultDeployment = {
  name: "agent-1",
  agent: "0c60a8a95dc6e944c9354ab209bc30dcd1c47175093e91102d6acfe5",
  float: "addr_test1qqxxp29fthrwj3xfx49tyzduxrwdr3r3w5ynaygs944vlef4supk404deq32gdyun7m9vxhgcd6q27pjv62q08y0heyqw9mzvv",
  expiresAt: 1798166203000,
  budget: { policyId: "", assetName: "" },
  interval: 86400000,
  maxSpend: 30_000_000n,
  cosignAbove: 10_000_000n,
  sellers: ["addr_test1qz62v67xhcchpprcpap4ydn53ycgady20990w4hvslma4s60ltf9jz5rmvfyd953gvg6sszwwwyfx7f3jzn8p260ezrqk84mxh"],
  treasury: "addr_test1qq9j9mc7lr4m0cat8gsnwt928j2ur3tc26emnmm8sx5ckz7j2sqsdnph3llu72g9ehwkg7v8pm88yfrphsq5nw6dacds4n4sr3",
  maxTxFee: 3_000_000n,
  seedUtxo: { txHash: "4c94e0d1ef2af5ed2d06946c4eb03c5a5f6879b03c1d7252b73c05216fa1bef0", outputIndex: 1 },
  owner: "3eab26d9038c7dfbb272617c78e76dadea6529e98ec8e504bba45b8b",
};

const record: DeploymentRecord = {
  network: "preprod",
  protocol: {
    seedUtxo: { txHash: "7ebfe491358b8f55175de60b78dd6b7972722623fac658b4ace3dde850610a8b", outputIndex: 0 },
    authKeyHash: "0b22ef1ef8ebb7e3ab3a21372caa3c95c1c57856b3b9ef6781a98b0b",
    applyDelay: 86400000,
    treasury: "addr_test1qq9j9mc7lr4m0cat8gsnwt928j2ur3tc26emnmm8sx5ckz7j2sqsdnph3llu72g9ehwkg7v8pm88yfrphsq5nw6dacds4n4sr3",
  },
  fleet: {
    seedUtxo: { txHash: "7ebfe491358b8f55175de60b78dd6b7972722623fac658b4ace3dde850610a8b", outputIndex: 1 },
    authKeyHash: "3eab26d9038c7dfbb272617c78e76dadea6529e98ec8e504bba45b8b",
    applyDelay: 0,
  },
  vaults: [vault],
  txs: [],
};

const limited: DeploymentRecord = { ...record, vaults: [{ ...vault, maxSpend: 50_000_000n, cosignAbove: 20_000_000n }] };
const start = { record, vault };

/** Answers /api/agent/deployment as the app does, with whatever `answer` holds at the time; null never answers. */
async function appStandIn(answer: () => { status: number; body: string } | null) {
  const server = createServer((req, res) => {
    const a = req.url === "/api/agent/deployment" ? answer() : { status: 404, body: "{}" };
    if (!a) return;
    res.writeHead(a.status, { "content-type": "application/json" });
    res.end(a.body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    approvalsUrl: `http://127.0.0.1:${port}/api/approvals`,
    close: () => {
      server.closeAllConnections();
      return new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    },
  };
}

const served = (r: DeploymentRecord) => ({ status: 200, body: `{"record":${serializeDeployment(r)}}` });

describe("the vault record a running MCP server uses", () => {
  it("is the owner's new limits on the call after the app stores them", async () => {
    let answer = served(record);
    const app = await appStandIn(() => answer);
    try {
      const current = latestVault(() => loadConnectedRecord(app.approvalsUrl, "agent-token"), "agent-1", start, () => {});
      expect((await current()).vault).toMatchObject({ maxSpend: 30_000_000n, cosignAbove: 10_000_000n });
      answer = served(limited);
      expect((await current()).vault).toMatchObject({ maxSpend: 50_000_000n, cosignAbove: 20_000_000n });
    } finally {
      await app.close();
    }
  });

  it("stays the last record taken while the app fails, stalls or no longer lists the vault", async () => {
    let answer: { status: number; body: string } | null = served(limited);
    const app = await appStandIn(() => answer);
    const warnings: string[] = [];
    try {
      const current = latestVault(() => loadConnectedRecord(app.approvalsUrl, "agent-token", fetch, 300), "agent-1", start, (m) => warnings.push(m));
      expect((await current()).vault).toMatchObject({ maxSpend: 50_000_000n, cosignAbove: 20_000_000n });
      answer = { status: 503, body: "{}" };
      expect((await current()).vault).toMatchObject({ maxSpend: 50_000_000n, cosignAbove: 20_000_000n });
      answer = null;
      const stalledAt = Date.now();
      expect((await current()).vault).toMatchObject({ maxSpend: 50_000_000n, cosignAbove: 20_000_000n });
      expect(Date.now() - stalledAt).toBeLessThan(3_000);
      // The app answers 404 once the owner closed the vault (agentDeployment).
      answer = { status: 404, body: '{"error":"Fund the vault before connecting the agent"}' };
      expect((await current()).vault).toMatchObject({ maxSpend: 50_000_000n, cosignAbove: 20_000_000n });
      expect(warnings).toEqual([expect.stringMatching(/\(503\)/), expect.stringMatching(/timeout/i), expect.stringMatching(/\(404\)/)]);
    } finally {
      await app.close();
    }
  });

  it("is never a same-name replacement vault or a record without a fleet", async () => {
    const replaced: DeploymentRecord = {
      ...record,
      vaults: [{ ...vault, maxSpend: 90_000_000n, seedUtxo: { txHash: "b026c5fe7998f3b080e434981b4c390baf1e50bf331a186f30cf21ea679af3f6", outputIndex: 4 } }],
    };
    const fleetless: DeploymentRecord = { ...limited, fleet: undefined };
    const answers = [replaced, fleetless];
    const warnings: string[] = [];
    const current = latestVault(async () => answers.shift() ?? null, "agent-1", start, (m) => warnings.push(m));
    expect((await current()).vault.maxSpend).toBe(30_000_000n);
    expect((await current()).vault.maxSpend).toBe(30_000_000n);
    expect(warnings).toEqual([expect.stringMatching(/not the vault this server started with/), expect.stringMatching(/fleet/)]);
    expect(() => latestVault(async () => null, "agent-1", { record: fleetless, vault }, () => {})).toThrow(/fleet/);
  });

  it("keeps the newer of two overlapping reads", async () => {
    const pending: ((r: DeploymentRecord) => void)[] = [];
    const current = latestVault(() => new Promise<DeploymentRecord>((resolve) => pending.push(resolve)), "agent-1", start, () => {});
    const older = current();
    const newer = current();
    pending[1]!(limited);
    expect((await newer).vault.maxSpend).toBe(50_000_000n);
    pending[0]!(record);
    expect((await older).vault.maxSpend).toBe(50_000_000n);
  });
});
