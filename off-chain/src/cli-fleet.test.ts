import { readFileSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { FLEET_CHANGED_EXIT } from "./agent.js";
import { ownerChildEnv, ownerCliRunner } from "./demo/owner-signer-child.js";
import { describeConnection, type NodeEnv } from "./node.js";

// The owner signer runs each owner action as a CLI process pinned to the
// fleet it checked the press for. That process, as the signer's own launcher
// starts it, must stop at its first read of the deployment record when the
// record names another fleet, before it reads a key or the chain beyond the
// connection check.

let chain: Server | undefined;
afterEach(() => chain?.close());

/** A devnet stand-in on loopback: it answers the CLI's connection check and records every read. */
async function devnet(): Promise<{ url: string; reads: string[] }> {
  const reads: string[] = [];
  chain = createServer((req, res) => {
    reads.push(req.url ?? "");
    res.setHeader("content-type", "application/json");
    if (req.url?.endsWith("/genesis")) return res.end(JSON.stringify({ slot_length: 1, epoch_length: 432000, network_magic: 42 }));
    if (req.url?.endsWith("/blocks/latest")) return res.end(JSON.stringify({ slot: 1000, time: 1_765_000_000 }));
    res.statusCode = 500;
    res.end("{}");
  });
  await new Promise<void>((resolve) => chain!.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(chain.address() as AddressInfo).port}/api/v1/`, reads };
}

describe("the owner signer's command for a fleet the deployment record no longer names", () => {
  it("stops before signing, with the exit code that tells the signer nothing was sent", async () => {
    const { url, reads } = await devnet();
    // A disposable project: the committed preprod record kept as the devnet's,
    // and no key or provider file anywhere the command looks.
    const root = mkdtempSync(join(tmpdir(), "owner-cli-"));
    mkdirSync(join(root, "deployments"));
    mkdirSync(join(root, "off-chain"));
    const committed = JSON.parse(readFileSync(join(import.meta.dirname, "..", "..", "deployments", "preprod.json"), "utf8"));
    const record = join(root, "deployments", "devnet.json");
    writeFileSync(record, JSON.stringify({ ...committed, network: "devnet" }, null, 2));
    const before = readFileSync(record, "utf8");

    const base = {
      PATH: process.env.PATH,
      HOME: join(root, "home"),
      DEVEX_PROVIDER_ENV: join(root, "provider.env"),
      INDEXER_URL: url,
      OWNER_MNEMONIC: "a key the command must never be handed",
    };
    const connection = describeConnection({ network: "preview", provider: { kind: "yaci", url } } as NodeEnv);
    const lines: string[] = [];
    const run = ownerCliRunner(ownerChildEnv(connection, base), join(root, "off-chain"));
    const code = await run(["freeze"], (l) => lines.push(l), { fleet: `devnet:${"4d".repeat(32)}#0`, vault: null });

    expect(lines.join("\n")).toContain(`This command was checked for fleet devnet:${"4d".repeat(32)}#0, but the deployment record now names devnet:${committed.fleet.seedUtxo.txHash}#${committed.fleet.seedUtxo.outputIndex};`);
    expect(code).toBe(FLEET_CHANGED_EXIT);
    // Only the connection check reached the chain; the record is as it was.
    expect(reads.map((r) => r.replace(/^\/api\/v1\//, ""))).toEqual(["genesis", "blocks/latest"]);
    expect(readFileSync(record, "utf8")).toBe(before);
    expect(existsSync(join(root, "deployments", ".lock"))).toBe(false);
  }, 60_000);
});
