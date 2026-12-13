import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";

import { KoiosProvider } from "@meshsdk/core";
import { afterEach, describe, expect, it } from "vitest";

import { hasBundledBlueprint } from "./blueprint.js";
import { vaultHistory } from "./history.js";
import { readAddressUTxOs, readFailure } from "./providers.js";
import { ADA_BUDGET, chainTime, Vault, type VaultContext, type VaultDeployment } from "./vault.js";

// The operator console printed "Could not load: undefined" when Koios's public
// preprod API answered 429 to its first read: Mesh throws an HTTP failure as
// JSON text, which has no message. The console must name the cause and the
// way out instead. The real KoiosProvider reads here, through the same base
// URL swap the console's dev-server relay uses, from a local server answering
// as preprod.koios.rest did (429 to /tip), as a Koios outage does (503) and as
// the dev server's relay does when Koios cannot be reached (500, empty body).

const KEYLESS = { name: "Koios public API", keyed: false };

// A vault in the spec's example shape (spec/agent-vault.md: 50 ADA a day,
// 7-day key, co-sign above 20 ADA), so the history read needs no deployment record.
const ADA = 1_000_000n;
const DAY = 86_400_000;
const TREASURY = "addr_test1vz42424242424242424242424242424242424242424242s7p3w6y";
const CONTEXT: VaultContext = {
  fleet: { seedUtxo: { txHash: "11".repeat(32), outputIndex: 0 }, authKeyHash: "0e".repeat(28), applyDelay: 0 },
  protocol: { seedUtxo: { txHash: "22".repeat(32), outputIndex: 1 }, authKeyHash: "7e".repeat(28), applyDelay: DAY },
};
const VAULT: VaultDeployment = {
  name: "example",
  seedUtxo: { txHash: "33".repeat(32), outputIndex: 2 },
  owner: "0e".repeat(28),
  agent: "a1".repeat(28),
  float: TREASURY,
  expiresAt: 1_796_860_800_000 + 7 * DAY,
  budget: ADA_BUDGET,
  interval: DAY,
  maxSpend: 50n * ADA,
  cosignAbove: 20n * ADA,
  sellers: [],
  treasury: TREASURY,
  maxTxFee: 3n * ADA,
};
const servers: { close(): void }[] = [];

async function koiosAnswering(status: number, body: string): Promise<KoiosProvider> {
  const handler: RequestListener = (_req, res) => res.writeHead(status, { "content-type": "text/plain" }).end(body);
  const server = createServer(handler);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  servers.push(server);
  const provider = new KoiosProvider("preprod");
  (provider as unknown as { _axiosInstance: { defaults: { baseURL: string } } })._axiosInstance.defaults.baseURL =
    `http://127.0.0.1:${(server.address() as AddressInfo).port}/koios/api/v1`;
  return provider;
}

const failureOf = (p: Promise<unknown>) => p.then(() => { throw new Error("the read succeeded"); }, (e: unknown) => e);

afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

describe("a failed chain read as the console shows it", () => {
  it("names Koios's rate limit and the way out when the keyless console's first read is refused with 429", async () => {
    const f = readFailure(await failureOf(chainTime(await koiosAnswering(429, ""))), KEYLESS);
    expect(f.cause).toMatch(/^Koios public API answered 429 Too Many Requests: .*request limit/);
    expect(f.recovery).toMatch(/^Wait a few minutes and reload/);
    for (const key of ["DEMETER_API_KEY", "BLOCKFROST_PROJECT_ID", "KOIOS_API_KEY", ".env.local", "restart just frontend"]) expect(f.recovery).toContain(key);
  });

  it("names an outage, not a rate limit, and offers only another provider, when Koios answers 503 or the relay cannot reach it", async () => {
    for (const [status, body] of [[503, "Service Unavailable"], [500, ""]] as const) {
      const f = readFailure(await failureOf(chainTime(await koiosAnswering(status, body))), KEYLESS);
      expect(f.cause).toMatch(new RegExp(`^The read through Koios public API failed with ${status}: .*down`));
      expect(f.cause).not.toContain("429");
      expect(f.recovery).toMatch(/^Reload once it answers again/);
      expect(f.recovery).toContain("DEMETER_API_KEY");
      // A Koios key reads through the same Koios, so it is no way around an outage.
      expect(f.recovery).not.toContain("KOIOS_API_KEY");
    }
  });

  it("gives a next step for any other refused read", async () => {
    const f = readFailure(await failureOf(chainTime(await koiosAnswering(404, ""))), KEYLESS);
    expect(f.cause).toBe("Koios public API answered 404 to a chain read.");
    expect(f.recovery).toContain("CARDANO_NETWORK");
  });

  it("finds the 429 inside the error a panel's address read wraps it in", async () => {
    const err = await failureOf(readAddressUTxOs(await koiosAnswering(429, ""), "addr_test1wr4pwc9qesdek4nqk5d7tyntwqsy6w5f4kvc5hw5xcl2kjg304uph"));
    expect((err as Error).message).toMatch(/^Could not read addr_test1wr4pwc9q/);
    expect(readFailure(err, KEYLESS).cause).toContain("answered 429");
  });

  // A vault's address comes from its scripts, which the blueprint holds.
  it.runIf(hasBundledBlueprint())("keeps the refusal that cut a vault's history short, so the console can name it beside what was read", async () => {
    const provider = await koiosAnswering(429, "");
    const vault = new Vault({ provider: provider as never, network: "preprod" }, VAULT, CONTEXT);
    const history = await vaultHistory(vault, TREASURY);
    expect(history.complete).toBe(false);
    expect(history.gaps.at(-1)).toMatch(/^the history could not be read to the end/);
    expect(readFailure(history.failure, KEYLESS).cause).toContain("answered 429");
  });

  it("reads a browser's no-answer error by its code, and keeps any other error's own words", () => {
    // What Mesh's provider throws in a browser when the request gets no answer.
    const noAnswer = readFailure('{"code":"ERR_NETWORK","message":"Network Error"}', KEYLESS);
    expect(noAnswer.cause).toBe("Koios public API did not answer (ERR_NETWORK).");
    expect(noAnswer.recovery).toContain("network connection");
    expect(readFailure(new Error("deployment record: vaults missing"), KEYLESS)).toEqual({ cause: "deployment record: vaults missing", recovery: null });
  });
});
