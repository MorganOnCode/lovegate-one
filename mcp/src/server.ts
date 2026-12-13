import {
  type AgentClient,
  failureText,
  listTools,
  type PayResult,
  type QueueRow,
  type RefillResult,
  type RentOptions,
  rentTool,
  TOOL_NAMES,
  type Vault,
} from "agentic-defi-off-chain";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { refusalOf } from "./refusal.js";

// The vault's agent side as MCP tools. The server holds only the agent's key:
// the vault's limits are enforced on chain, so a model that calls these tools
// can spend no more than the vault lets the key spend, and a refill above the
// co-sign amount waits for the owner. Which addresses vault_pay pays from the
// float is a client check only (approved sellers, never a script address); the
// float is the agent's own key-held address.

/** Amounts cross the protocol as decimal strings of the budget asset's smallest unit. */
const units = z.string().regex(/^[0-9]+$/, "a whole number of the budget asset's smallest unit (lovelace for ADA)");

/**
 * A tool's arguments. Unknown keys are dropped, not refused. zod 4 leaves
 * additionalProperties out of the JSON Schema of such an object, where zod 3
 * gave false; declaring it keeps the tool list agents' clients have received.
 */
const args = <S extends z.ZodRawShape>(shape: S) => z.object(shape).meta({ additionalProperties: false });

const text = (value: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2) }],
});

/** A tool's answer, or its error; a refused call also carries `refusal` (see refusal.ts) beside the error text. */
async function guarded(run: () => Promise<unknown>) {
  try {
    return text(await run());
  } catch (e) {
    const refusal = refusalOf(e);
    return { ...text({ error: failureText(e), ...(refusal ? { refusal } : {}) }), isError: true };
  }
}

function refillView(r: RefillResult) {
  return r.status === "submitted"
    ? { status: "submitted", txHash: r.txHash, amount: r.amount, protocolFee: r.fee, networkFee: r.networkFee }
    : { status: "needs-cosign", pendingId: r.pending.id, note: "Above the co-sign amount: the owner must approve this refill before it is sent." };
}

const UNCONFIRMED =
  "The refill was sent but was not seen in a block in time. Do not refill or pay again: check vault_budget later; once the refill shows, pay.";

function payView(r: PayResult) {
  if (r.status === "refill-unconfirmed") {
    return { status: "refill-unconfirmed", refill: { ...refillView(r.refill), ready: "unknown" }, note: UNCONFIRMED, reason: r.reason };
  }
  return r.status === "paid"
    ? { status: "paid", txHash: r.txHash, refill: r.refill ? refillView(r.refill) : undefined }
    : {
        status: "needs-cosign",
        pendingId: r.pending.id,
        note: "The float needs a refill above the co-sign amount; call vault_pay again once the owner has approved it.",
      };
}

/**
 * An MCP server over vault `name`. `client` gives the agent client each
 * vault_budget, vault_refill, vault_pay and tool_rent call uses, built from the vault's
 * newest record (see latestVault), so a limit change by the owner reaches a
 * running server. `wait` resolves once a
 * refill can be read at that vault's float and vault addresses; vault_refill
 * and vault_pay wait for a refill before answering or paying from the float.
 * `pending` reads the owner's co-sign queue, the one `onCosign` writes to,
 * each file checked on its own (readPendingQueue in the off-chain package),
 * and `now` the chain's time; neither depends on the vault's limits.
 */
export function vaultServer(
  name: string,
  client: () => Promise<AgentClient>,
  wait: (txHash: string, vault: Vault) => Promise<void>,
  pending: () => Promise<QueueRow[]>,
  now: () => Promise<number>,
  tools?: Omit<RentOptions, "wait">,
): McpServer {
  const server = new McpServer({ name: "agent-vault", version: "0.0.0" });

  server.registerTool(
    "vault_budget",
    {
      title: "Check the vault budget",
      description:
        `The budget of vault ${name}: what is left to spend this period and when the period ends, what the float ` +
        "holds, the co-sign amount, when the key expires, and whether the owner has frozen the fleet. Amounts are in " +
        "the budget asset's smallest unit (lovelace for ADA).",
      inputSchema: {},
    },
    async () =>
      guarded(async () => {
        const c = await client();
        const s = await c.status();
        return {
          ...s,
          cosignAbove: c.vault.deployment.cosignAbove,
          periodEndsAt: new Date(s.periodEndsAt).toISOString(),
          expiresAt: new Date(s.expiresAt).toISOString(),
        };
      }),
  );

  server.registerTool(
    "vault_refill",
    {
      title: "Refill the float",
      description:
        "Move an amount of the budget asset from the vault to the agent's float, paying the protocol fee. The vault " +
        "refuses more than the budget left; above the co-sign amount the refill waits for the owner's approval. A " +
        "refill sent returns once it is in a block.",
      inputSchema: args({ amount: units }),
    },
    async ({ amount }) =>
      guarded(async () => {
        const c = await client();
        const r = await c.requestRefill(BigInt(amount));
        // The refill pays its network fee from the float: until it is in a
        // block, a vault_pay built from the float can pick the same input and
        // the ledger refuses one of them, and vault_budget reads the old state.
        if (r.status === "submitted") {
          try {
            await wait(r.txHash, c.vault);
          } catch (err) {
            return { ...refillView(r), ready: "unknown", note: UNCONFIRMED, reason: err instanceof Error ? err.message : String(err) };
          }
        }
        return refillView(r);
      }),
  );

  server.registerTool(
    "vault_pay",
    {
      title: "Pay a seller",
      description:
        "Pay one of the vault's approved sellers an amount of the budget asset from the float, refilling the float " +
        "from the vault first when it holds too little. A payee the owner did not approve, a payment while the fleet " +
        "is frozen, and a payment the budget left cannot cover are refused before any refill. Only an address " +
        "whose payment part is a key is paid: the payment carries no datum, so at a script address (another app's " +
        "contract) the funds could be locked for good, and such an address is refused before anything moves.",
      inputSchema: args({ to: z.string().min(1).describe("The seller's key address on this network (not a script address)"), amount: units }),
    },
    async ({ to, amount }) =>
      guarded(async () => {
        const c = await client();
        return payView(await c.pay(to, BigInt(amount), (h) => wait(h, c.vault)));
      }),
  );

  server.registerTool(
    "vault_pending",
    {
      title: "List refills waiting for the owner",
      description:
        `The refills of vault ${name} waiting for the owner's co-sign: each one's id, amount, protocol fee and ` +
        "the time it stays valid until. An expired one is never sent; ask again with vault_refill. Queue files " +
        "that cannot be read or name another transaction are listed apart, by file name, and are never co-signed.",
      inputSchema: {},
    },
    async () =>
      guarded(async () => {
        const at = await now();
        const rows = (await pending()).filter((r) => r.vault === undefined || r.vault === name);
        return {
          pending: rows.flatMap(({ id, request: p }) =>
            p
              ? [
                  {
                    pendingId: id,
                    amount: p.amount,
                    protocolFee: p.fee,
                    unit: p.unit,
                    to: p.to,
                    validUntil: new Date(p.validUntil).toISOString(),
                    expired: at >= p.validUntil,
                  },
                ]
              : [],
          ),
          unusable: rows.filter((r) => !r.request).map(({ id, problem }) => ({ file: id, problem })),
        };
      }),
  );

  if (tools) {
    server.registerTool(
      "tools_list",
      {
        title: "List the tools you can rent",
        description:
          "The tool gateway's free catalog: each tool's name, what it does, its input, its price in lovelace, the " +
          "address it is paid at and its network. Renting one costs one payment from the float (tool_rent).",
        inputSchema: {},
      },
      async () => guarded(async () => ({ gateway: tools.gatewayUrl, tools: await listTools(tools.gatewayUrl) })),
    );

    server.registerTool(
      "tool_rent",
      {
        title: "Rent one call of a tool",
        description:
          "Rent one call of a gateway tool, paid from the float like vault_pay. A refill when the float is short " +
          "obeys every vault rule; a payment from a funded float is bounded by this tool's own checks (gateway " +
          "address, preprod, this request, price cap). trail: payments out of an address, as CSV and JSON (address, optional limit). " +
          "read: an address's UTxOs, ADA and assets (address). tx-check: whether an unsigned transaction's scripts " +
          "accept it, and which script refuses it (tx, CBOR hex; not for one spending or reading an output with a native " +
          "reference script, which it cannot answer). The payment carries a memo naming this request's " +
          "invoice, so it buys this one answer only. If the answer is paid-not-served, call again with paymentTx " +
          "to claim it without paying twice.",
        inputSchema: {
          tool: z.enum(TOOL_NAMES),
          address: z.string().optional().describe("trail and read: a bech32 address on this network"),
          limit: z.number().int().min(1).max(50).optional().describe("trail: how many of the latest transactions to read"),
          tx: z.string().optional().describe("tx-check: the unsigned transaction's CBOR in hex"),
          paymentTx: z.string().optional().describe("A payment already made for this same request, to claim it"),
        },
      },
      async ({ tool, address, limit, tx, paymentTx }) =>
        guarded(async () => {
          const c = await client();
          return rentTool(c, { ...tools, wait: (h) => wait(h, c.vault) }, tool, { address, limit, tx }, paymentTx);
        }),
    );
  }

  return server;
}
