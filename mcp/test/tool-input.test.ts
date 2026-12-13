import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { AgentClient } from "agentic-defi-off-chain";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { vaultServer } from "../src/server.js";

// Tool arguments come from the agent's MCP client, so the server must refuse
// arguments of the wrong type or format before anything reaches the vault,
// and keep answering afterwards. The seller address must hold at least one
// character but has no maximum length: a long one is the vault's and the
// ledger's to refuse. The vault client stands
// in for one that records each request it is asked to send.

type Result = { content: { text: string }[]; isError?: boolean };

let calls: unknown[][];
let mcp: Client;

beforeEach(async () => {
  calls = [];
  const client = {
    vault: { deployment: { name: "agent-1", cosignAbove: 10_000_000n } },
    requestRefill: async (amount: bigint) => {
      calls.push(["refill", amount]);
      return { status: "submitted", txHash: "ab".repeat(32), amount, fee: 1n, networkFee: 2n };
    },
    pay: async (to: string, amount: bigint) => {
      calls.push(["pay", to, amount]);
      return { status: "paid", txHash: "cd".repeat(32) };
    },
  } as unknown as AgentClient;
  const server = vaultServer("agent-1", async () => client, async () => {}, async () => [], async () => 0);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  mcp = new Client({ name: "tool-input-test", version: "0.0.0" });
  await mcp.connect(clientSide);
});

afterEach(async () => {
  await mcp.close();
});

const call = async (name: string, args: Record<string, unknown>) => (await mcp.callTool({ name, arguments: args })) as Result;

describe("tool input validation", () => {
  // The SDK ends a validation error with " at <field path>".
  it.each([
    ["a decimal amount", "vault_refill", { amount: "1.5" }, "amount"],
    ["a numeric amount", "vault_refill", { amount: 5 }, "amount"],
    ["a negative amount", "vault_refill", { amount: "-1" }, "amount"],
    ["no seller address", "vault_pay", { amount: "1000000" }, "to"],
    ["an empty seller address", "vault_pay", { to: "", amount: "1000000" }, "to"],
  ])("refuses %s without reaching the vault", async (_label, name, args, field) => {
    const r = await call(name, args);
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toMatch(new RegExp(` at ${field}$`));
    expect(calls).toEqual([]);
  });

  it("refuses array arguments and answers the next call", async () => {
    const refill = await call("vault_refill", { amount: ["1", "2"] });
    const pay = await call("vault_pay", { to: ["addr_test1qexample"], amount: "1000000" });
    expect(refill.isError).toBe(true);
    expect(pay.isError).toBe(true);
    expect(calls).toEqual([]);

    const ok = await call("vault_refill", { amount: "2000000" });
    expect(ok.isError).not.toBe(true);
    expect(calls).toEqual([["refill", 2_000_000n]]);
  });

  it("accepts an extra argument without changing the refill", async () => {
    const r = await call("vault_refill", { amount: "3000000", to: "addr_test1qelsewhere" });
    expect(r.isError).not.toBe(true);
    expect(calls).toEqual([["refill", 3_000_000n]]);
  });

  it("passes a valid payment to the vault as a whole-unit amount", async () => {
    const r = await call("vault_pay", { to: "addr_test1qexample", amount: "1000000" });
    expect(r.isError).not.toBe(true);
    expect(JSON.parse(r.content[0]!.text)).toMatchObject({ status: "paid" });
    expect(calls).toEqual([["pay", "addr_test1qexample", 1_000_000n]]);
  });

  it("lists vault_refill and vault_pay with only their declared arguments", async () => {
    const { tools } = await mcp.listTools();
    const schema = (name: string) => tools.find((t) => t.name === name)!.inputSchema;
    expect(schema("vault_refill")).toMatchObject({ required: ["amount"], additionalProperties: false });
    expect(schema("vault_refill").properties).toEqual({ amount: { type: "string", pattern: "^[0-9]+$" } });
    expect(schema("vault_pay")).toMatchObject({ additionalProperties: false });
    expect(new Set(schema("vault_pay").required)).toEqual(new Set(["to", "amount"]));
    expect(new Set(Object.keys(schema("vault_pay").properties ?? {}))).toEqual(new Set(["to", "amount"]));
  });
});
