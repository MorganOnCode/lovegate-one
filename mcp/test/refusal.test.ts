// Refused tool calls carry which rule refused, who checked it, why and what to
// try instead, beside the error text they always had (the ask: structured
// refusal reasons from the MCP tools, changing only the shape of a refusal,
// never what is refused). The over-budget refill and payment are sent to a
// devnet in mcp.integration.test.ts; these are the refusals a devnet run does
// not reach.

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ScriptEvaluationError } from "@meshsdk/core";
import { AgentClient } from "agentic-defi-off-chain";
import { describe, expect, it } from "vitest";

import { vaultServer } from "../src/server.js";

// A preprod vault's agent, as the hosted demo runs it: a 50 ADA daily budget,
// a 10 ADA co-sign amount, a key valid for seven days.
const DAY = 86_400_000;
const NOW = Date.parse("2026-12-12T15:00:00Z");
// The CIP-19 mainnet base address test vector.
const MAINNET_SELLER = "addr1qx2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3n0d3vllmyqwsx5wktcd8cc3sq835lu7drv2xwl2wywfgse35a3x";

async function connect(client: AgentClient) {
  const server = vaultServer(client, async () => {}, async () => []);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const mcp = new Client({ name: "refusal-test", version: "0.0.0" });
  await mcp.connect(clientSide);
  return async (name: string, args: Record<string, string>) => {
    const r = (await mcp.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
    return { body: JSON.parse(r.content[0]!.text) as Record<string, unknown>, isError: r.isError === true };
  };
}

describe("vault_pay refused by the client", () => {
  it("names the network rule when the seller's address is for another network", async () => {
    // A real AgentClient: its network check runs before any read of the chain.
    const vault = { deployment: { name: "agent-1", cosignAbove: 10_000_000n }, input: { network: "preprod" } };
    const call = await connect(new AgentClient(vault as never, {} as never));
    const r = await call("vault_pay", { to: MAINNET_SELLER, amount: "3000000" });
    expect(r.isError).toBe(true);
    expect(r.body.error).toBe(`${MAINNET_SELLER} is not an address on this network`);
    expect(r.body.refusal).toEqual({
      rule: "network",
      by: "client",
      why: `${MAINNET_SELLER} is not an address on this network`,
      tryInstead: expect.stringContaining("network"),
    });
  });
});

describe("vault_refill refused by the chain", () => {
  // What the evaluator raises when the vault's scripts refuse a refill: the
  // scripts are built without traces, so nothing in it names the check.
  const refused = new ScriptEvaluationError("Script evaluation failed", [
    { tag: "REWARD", index: 0, message: "the validator crashed / exited prematurely", logs: [] },
  ]);
  const standIn = (state: { frozen?: boolean; expiresAt?: number; budgetLeft?: bigint }, fail: unknown = refused) =>
    ({
      vault: {
        deployment: { name: "agent-1", cosignAbove: 10_000_000n },
        input: { provider: { get: async () => ({ time: NOW / 1000 }) } },
      },
      requestRefill: async () => {
        throw fail;
      },
      // The fee a 2 ADA refill paid on preprod, at the 1% rate above the floor.
      refillCost: async (amount: bigint) => ({ outflow: amount + 1_137_840n }),
      status: async () => ({
        vault: "agent-1",
        unit: "lovelace",
        budgetLeft: state.budgetLeft ?? 50_000_000n,
        expiresAt: state.expiresAt ?? NOW + 7 * DAY,
        frozen: state.frozen ?? false,
      }),
    }) as unknown as AgentClient;

  it("names the fleet freeze when the fleet is frozen", async () => {
    const r = await (await connect(standIn({ frozen: true })))("vault_refill", { amount: "2000000" });
    expect(r.isError).toBe(true);
    expect(r.body.error).toBe("Script evaluation failed");
    expect(r.body.refusal).toMatchObject({ rule: "fleet-freeze", by: "chain" });
  });

  it("names the key expiry once the key has expired", async () => {
    const r = await (await connect(standIn({ expiresAt: NOW - DAY })))("vault_refill", { amount: "2000000" });
    expect(r.body.refusal).toMatchObject({ rule: "key-expiry", by: "chain", why: expect.stringContaining("2026-12-11T15:00:00.000Z") });
  });

  it("names the budget when the refill with its fee is more than the budget left", async () => {
    // 2 ADA plus the 1.13784 ADA fee is 3.13784 ADA, over the 3 ADA left.
    const r = await (await connect(standIn({ budgetLeft: 3_000_000n })))("vault_refill", { amount: "2000000" });
    expect(r.body.refusal).toMatchObject({ rule: "budget-per-period", by: "chain", why: expect.stringContaining("3137840") });
  });

  it("calls a script failure the state does not explain an unnamed on-chain refusal", async () => {
    // 3.13784 ADA fits the 3.2 ADA left: the budget is not what refused it.
    const r = await (await connect(standIn({ budgetLeft: 3_200_000n })))("vault_refill", { amount: "2000000" });
    expect(r.body.refusal).toMatchObject({ rule: "on-chain", by: "chain" });
  });

  it("gives a provider fault no refusal", async () => {
    const r = await (await connect(standIn({}, new Error("Request failed with status code 502"))))("vault_refill", { amount: "2000000" });
    expect(r.isError).toBe(true);
    expect(r.body).toEqual({ error: "Request failed with status code 502" });
  });
});
