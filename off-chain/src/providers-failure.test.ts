import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";

import { KoiosProvider } from "@meshsdk/core";
import { afterEach, describe, expect, it } from "vitest";

import { readAddressUTxOs, readFailure } from "./providers.js";
import { chainTime } from "./vault.js";

// The operator console printed "Could not load: undefined" when Koios's public
// preprod API answered 429 to its first read: Mesh throws an HTTP failure as
// JSON text, which has no message. The console must name the cause and the
// way out instead. The real KoiosProvider reads here, through the same base
// URL swap the console's dev-server relay uses, from a local server answering
// as preprod.koios.rest did (429 to /tip), as a Koios outage does (503) and as
// the dev server's relay does when Koios cannot be reached (500, empty body).

const KEYLESS = { name: "Koios public API", keyed: false };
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
    const err = await failureOf(chainTime(await koiosAnswering(429, "")));
    expect(readFailure(err, KEYLESS)).toEqual({
      kind: "rate-limit",
      cause: "Koios public API answered 429 Too Many Requests: its free request limit for this computer's internet address is used up for now.",
      recovery:
        "Wait a few minutes and reload, or read through your own provider key: set DEMETER_API_KEY or BLOCKFROST_PROJECT_ID (or KOIOS_API_KEY for a higher Koios limit) in .env.local at the project root, as .env.example shows, and restart just frontend.",
    });
  });

  it("names an outage, not a rate limit, when Koios answers 503 or the relay cannot reach it", async () => {
    const outage = readFailure(await failureOf(chainTime(await koiosAnswering(503, "Service Unavailable"))), KEYLESS);
    expect(outage.kind).toBe("down");
    expect(outage.cause).toBe("Koios public API answered 503: the provider is down or cannot be reached from this computer.");
    const relay = readFailure(await failureOf(chainTime(await koiosAnswering(500, ""))), KEYLESS);
    expect(relay.kind).toBe("down");
    expect(relay.cause).toContain("answered 500");
    expect(relay.recovery).toContain("Reload once it answers again");
  });

  it("finds the 429 inside the error a panel's address read wraps it in", async () => {
    const err = await failureOf(readAddressUTxOs(await koiosAnswering(429, ""), "addr_test1wr4pwc9qesdek4nqk5d7tyntwqsy6w5f4kvc5hw5xcl2kjg304uph"));
    expect((err as Error).message).toMatch(/^Could not read addr_test1wr4pwc9q/);
    expect(readFailure(err, KEYLESS).kind).toBe("rate-limit");
  });

  it("reads a browser's no-answer error by its code, and keeps any other error's own words", () => {
    // What Mesh's provider throws in a browser when the request gets no answer.
    const noAnswer = readFailure('{"code":"ERR_NETWORK","message":"Network Error"}', KEYLESS);
    expect(noAnswer).toEqual({
      kind: "unreachable",
      cause: "Koios public API did not answer (ERR_NETWORK).",
      recovery: "Check this computer's network connection and that the console's server is still running, then reload.",
    });
    expect(readFailure(new Error("deployment record: vaults missing"), KEYLESS)).toEqual({
      kind: "other",
      cause: "deployment record: vaults missing",
      recovery: null,
    });
  });
});
