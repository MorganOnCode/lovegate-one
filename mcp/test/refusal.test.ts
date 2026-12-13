// Refused tool calls carry which rule refused, who checked it, why and what to
// try instead, beside the error text they always had (the ask: structured
// refusal reasons from the MCP tools, changing only the shape of a refusal,
// never what is refused). The over-budget refill and payment are sent to a
// devnet in mcp.integration.test.ts and the chain's rules are named in
// off-chain's refusal.test.ts; these are what a devnet run does not reach.

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { TxPlanError } from "@meshsdk/core";
import { AgentClient } from "agentic-defi-off-chain";
import { describe, expect, it } from "vitest";

import { vaultServer } from "../src/server.js";

// The CIP-19 mainnet base address test vector.
const MAINNET_SELLER = "addr1qx2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3n0d3vllmyqwsx5wktcd8cc3sq835lu7drv2xwl2wywfgse35a3x";
// Another hackathon app's stream contract on preprod: an enterprise script address.
const PREPROD_SCRIPT = "addr_test1wp0gn8zpzgfvavahyjds05cujc89dvxvc4r7t9fgtlpqfuc4rkaul";
// Agent-1's agent_rule reward address on preprod, as the README lists it.
const PREPROD_REWARD = "stake_test17peqyrp8jqphcw979wk4wkgmvpvf6vwtjq7hxvqf4mhy78c6gule2";

async function connect(client: AgentClient) {
  const server = vaultServer("agent-1", async () => client, async () => {}, async () => [], async () => 0);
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

  it("names the payee-script rule when the seller's address is a script's", async () => {
    // The float's payment carries no datum, so a script address is refused
    // before any read of the chain (agent.ts assertKeyPaymentAddress).
    const vault = { deployment: { name: "agent-1", cosignAbove: 10_000_000n }, input: { network: "preprod" } };
    const call = await connect(new AgentClient(vault as never, {} as never));
    const r = await call("vault_pay", { to: PREPROD_SCRIPT, amount: "3000000" });
    expect(r.isError).toBe(true);
    expect(r.body.error).toMatch(/is a script address.*carries no datum.*locked for good/);
    expect(r.body.refusal).toEqual({
      rule: "payee-script",
      by: "client",
      why: r.body.error,
      tryInstead: expect.stringContaining("key address"),
    });
  });

  it("names the payee-address rule, not network, for a reward address of this network", async () => {
    const vault = { deployment: { name: "agent-1", cosignAbove: 10_000_000n }, input: { network: "preprod" } };
    const call = await connect(new AgentClient(vault as never, {} as never));
    const r = await call("vault_pay", { to: PREPROD_REWARD, amount: "3000000" });
    expect(r.isError).toBe(true);
    expect(r.body.refusal).toEqual({
      rule: "payee-address",
      by: "client",
      why: `${PREPROD_REWARD} is not a payment address`,
      tryInstead: expect.stringContaining("key address"),
    });
  });
});

// CIP-19's testnet base and enterprise address test vectors: the same payment
// key, so the second reads like the first and is still another address.
const SELLER = "addr_test1qz2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3n0d3vllmyqwsx5wktcd8cc3sq835lu7drv2xwl2wywfgs68faae";
const OTHER = "addr_test1vz2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzerspjrlsz";

// The float is a key-held address that no script checks, so an agent talked
// into paying someone else, or into paying while the owner froze the fleet,
// is stopped only by the client (the ask: injected payments through the MCP
// tools are refused, each naming its rule). The devnet battery,
// injection.integration.test.ts, sends both to a real vault.
describe("vault_pay refused by the client before it signs", () => {
  const vault = (frozen: boolean) => ({
    deployment: { name: "agent-1", cosignAbove: 10_000_000n, sellers: [SELLER] },
    input: { network: "preprod" },
    fleet: { read: async () => ({ frozen }) },
  });
  // A wallet that fails the test if anything reaches it: a refused payment
  // reads no float and signs nothing.
  const untouchable = new Proxy({}, { get: (_t, key) => { throw new Error(`the wallet was used (${String(key)})`); } });

  it("names the allow-list rule for a payee the owner did not approve", async () => {
    const call = await connect(new AgentClient(vault(false) as never, untouchable as never));
    const r = await call("vault_pay", { to: OTHER, amount: "2000000" });
    expect(r.isError).toBe(true);
    expect(r.body.refusal).toEqual({
      rule: "payee-allow-list",
      by: "client",
      why: `${OTHER} is not one of vault agent-1's approved sellers`,
      tryInstead: expect.stringContaining("approved"),
    });
  });

  it("names the freeze for an approved seller while the fleet is frozen", async () => {
    const call = await connect(new AgentClient(vault(true) as never, untouchable as never));
    const r = await call("vault_pay", { to: SELLER, amount: "2000000" });
    expect(r.isError).toBe(true);
    expect(r.body.refusal).toEqual({
      rule: "fleet-freeze",
      by: "client",
      why: "The owner froze the fleet, so vault agent-1's agent pays no one",
      tryInstead: expect.stringContaining("unfreeze"),
    });
  });
});

describe("errors that are not refusals", () => {
  const failing = (fail: unknown) =>
    ({
      vault: { deployment: { name: "agent-1", cosignAbove: 10_000_000n } },
      requestRefill: async () => {
        throw fail;
      },
    }) as unknown as AgentClient;

  it("gives a submission whose outcome is unknown its receipt and no refusal", async () => {
    // As BuiltTx.submit throws a rate-limited submit: the provider's JSON text
    // kept as the cause of Mesh's wrapper (see providers-pace.test.ts).
    const tx = "0b15b95efadb18b6ed835f11483d0e7e30ce05684b4670274f0699a246da1d0c";
    const unknown = new TxPlanError("SUBMIT_FAILED", "the outcome of the delivery is unknown", {
      cause: JSON.stringify({ outcome: "unknown", txHash: tx }),
    });
    const r = await (await connect(failing(unknown)))("vault_refill", { amount: "2000000" });
    expect(r.isError).toBe(true);
    expect(r.body).toEqual({ error: `the provider answered 429 to the submit and could not confirm transaction ${tx}; its outcome is unknown` });
  });

  it("gives a provider fault no refusal", async () => {
    const r = await (await connect(failing(new Error("Request failed with status code 502"))))("vault_refill", { amount: "2000000" });
    expect(r.isError).toBe(true);
    expect(r.body).toEqual({ error: "Request failed with status code 502" });
  });
});
