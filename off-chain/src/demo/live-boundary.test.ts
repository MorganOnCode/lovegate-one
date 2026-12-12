import { afterEach, describe, expect, it } from "vitest";

import { loadEnv } from "../node.js";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { blockfrostAt } from "../providers.js";
import { genesisFailure, type GenesisReader, recordOffOriginal, recordOffTarget, requirePublicPreprod } from "./live-boundary.js";
import type { DeploymentRecord } from "../deployment.js";

// The live demo signs on public preprod only (the brief: preprod only). A Yaci
// devnet keeps the "preprod" label and a Blockfrost key or URL picks its own
// network, so the label alone must not pass.

const keys = [
  "CARDANO_NETWORK",
  "INDEXER_URL",
  "YACI_ADMIN_URL",
  "DEMETER_API_KEY",
  "BLOCKFROST_PROJECT_ID",
  "BLOCKFROST_URL",
  "BLOCKFROST_NETWORK",
  "KOIOS_API_KEY",
  "CARDANO_INIT_EXPECT_CONNECTION",
];
const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
afterEach(() => {
  for (const k of keys) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

function connect(vars: Record<string, string>) {
  for (const k of keys) delete process.env[k];
  Object.assign(process.env, vars);
  return loadEnv([]);
}

// /genesis as a Demeter-hosted Blockfrost preprod endpoint answered it.
const preprodGenesis = {
  active_slots_coefficient: 0.05,
  update_quorum: 5,
  max_lovelace_supply: "45000000000000000",
  network_magic: 1,
  epoch_length: 432000,
  system_start: 1654041600,
  slots_per_kes_period: 129600,
  slot_length: 1,
  max_kes_evolutions: 62,
  security_param: 2160,
};
// Preview's genesis: network magic 2, started 2022-10-25T00:00:00Z.
const previewGenesis = { ...preprodGenesis, network_magic: 2, system_start: 1666656000, epoch_length: 86400 };

const demeter = { CARDANO_NETWORK: "preprod", BLOCKFROST_URL: "https://preprod-blockfrost.example.dmtr.host", BLOCKFROST_PROJECT_ID: "dmtrKeyForTests" };
const answering = (genesis: unknown): GenesisReader => async () => genesis;

describe("the live demo's network gate", () => {
  it("lets Koios preprod through", async () => {
    await expect(requirePublicPreprod(connect({ CARDANO_NETWORK: "preprod" }), "The signer")).resolves.toBeUndefined();
  });

  it("lets through a Blockfrost-compatible API whose genesis is preprod's, asking that endpoint with its own key", async () => {
    const asked: string[][] = [];
    const reader: GenesisReader = async (url, key) => {
      asked.push([url, key]);
      return preprodGenesis;
    };
    await expect(requirePublicPreprod(connect(demeter), "The signer", reader)).resolves.toBeUndefined();
    expect(asked).toEqual([["https://preprod-blockfrost.example.dmtr.host", "dmtrKeyForTests"]]);
  });

  it("stops a Blockfrost-compatible API labelled preprod that serves preview", async () => {
    await expect(requirePublicPreprod(connect(demeter), "The signer", answering(previewGenesis))).rejects.toThrow(
      "the API at BLOCKFROST_URL serves network magic 2 started at 1666656000, not preprod",
    );
  });

  // Each genesis field is checked on its own: a chain that shares one of them
  // with preprod is still another chain.
  it("stops an API whose network magic is preprod's but whose chain started at another time", async () => {
    await expect(
      requirePublicPreprod(connect(demeter), "The signer", answering({ ...preprodGenesis, system_start: 1666656000 })),
    ).rejects.toThrow("the API at BLOCKFROST_URL serves network magic 1 started at 1666656000, not preprod");
  });

  it("stops an API that started when preprod did but carries another network magic", async () => {
    await expect(requirePublicPreprod(connect(demeter), "The signer", answering({ ...preprodGenesis, network_magic: 42 }))).rejects.toThrow(
      "the API at BLOCKFROST_URL serves network magic 42 started at 1654041600, not preprod",
    );
  });

  // A malformed answer's fields are the provider's own text, which must not
  // reach a journal or the top-up's output.
  it("names a malformed genesis field without repeating it", async () => {
    const malformed = { network_magic: "1 DIAGMARKER-7f3a", system_start: { note: "DIAGMARKER-7f3a" } };
    const refusal = requirePublicPreprod(connect(demeter), "The signer", answering(malformed));
    await expect(refusal).rejects.toThrow("serves network magic an unreadable value started at an unreadable value, not preprod");
    await expect(refusal).rejects.not.toThrow(/DIAGMARKER/);
  });

  it("stops when the API cannot show its chain", async () => {
    const refusing: GenesisReader = async () => {
      throw new Error("its /genesis answered HTTP 403");
    };
    await expect(requirePublicPreprod(connect(demeter), "The signer", refusing)).rejects.toThrow(
      "the API at BLOCKFROST_URL could not show its chain: its /genesis answered HTTP 403",
    );
  });

  it("stops a devnet that carries the preprod label", async () => {
    const env = connect({ CARDANO_NETWORK: "preprod", INDEXER_URL: "http://localhost:8080/api/v1/" });
    await expect(requirePublicPreprod(env, "The signer")).rejects.toThrow("this connection is preprod via yaci");
  });

  it("stops a blockfrost.io project under the preprod label", async () => {
    const env = connect({ CARDANO_NETWORK: "preprod", BLOCKFROST_PROJECT_ID: "mainnetAbCdEf0123456789" });
    await expect(requirePublicPreprod(env, "The signer")).rejects.toThrow("this connection is preprod via blockfrost-key");
  });

  it("stops preview", async () => {
    await expect(requirePublicPreprod(connect({ CARDANO_NETWORK: "preview" }), "The signer")).rejects.toThrow(
      "this connection is preview via koios",
    );
  });
});

describe("a failed genesis read", () => {
  it("reports only the HTTP status, never the provider's body or headers", async () => {
    const MARKER = "disposable-marker-7f3a";
    const server: Server = await new Promise((done) => {
      const s = createServer((_req, res) => res.writeHead(403, { "x-debug": MARKER, "content-type": "application/json" }).end(`{"error":"${MARKER}"}`));
      s.listen(0, "127.0.0.1", () => done(s));
    });
    try {
      const provider = blockfrostAt("https://genesis-test.example-port.dmtr.host", "dmtrKeyForTests", 1);
      (provider as unknown as { _axiosInstance: { defaults: { baseURL: string } } })._axiosInstance.defaults.baseURL =
        `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const raw = await provider.get("genesis").catch((e: unknown) => e);
      expect(String(raw)).toContain(MARKER); // Mesh's own error does carry it
      const reported = genesisFailure(raw);
      expect(reported.message).toBe("its /genesis answered HTTP 403");
      expect(JSON.stringify({ message: reported.message, stack: reported.stack })).not.toContain(MARKER);
    } finally {
      server.close();
    }
  });
});

// An owner press acts only on the fleet and vault the console showed: the
// command checks the record it signs from, and writes into, against them.
describe("the record an owner press was made for", () => {
  // The fleet and agent-3 seeds of the preprod demo record.
  const record = {
    network: "preprod",
    fleet: { seedUtxo: { txHash: "7ebfe491" + "0".repeat(56), outputIndex: 1 } },
    vaults: [{ name: "agent-3", seedUtxo: { txHash: "4a31fb905f131a5f30afc3eb0c226a28f85bcb0b5837db3748294ecaaa198c6f", outputIndex: 0 } }],
  } as unknown as DeploymentRecord;
  const fleet = `preprod:7ebfe491${"0".repeat(56)}#1`;
  const vault = "agent-3@4a31fb905f131a5f30afc3eb0c226a28f85bcb0b5837db3748294ecaaa198c6f#0";

  it("accepts the same fleet and vault, and checks nothing when none is named", () => {
    expect(recordOffTarget(record, { fleet, vault })).toBeNull();
    expect(recordOffTarget(record, {})).toBeNull();
  });

  it("refuses another fleet, and a vault of the same name created from another output", () => {
    expect(recordOffTarget(record, { fleet: `preprod:${"b".repeat(64)}#1` })).toMatch(/no longer the fleet/);
    expect(recordOffTarget(record, { fleet, vault: `agent-3@${"c".repeat(64)}#0` })).toMatch(/no longer holds the vault/);
  });

  // A confirmed owner transaction is not written into a record made anew
  // after the one it was checked against was removed.
  it("refuses a missing record when a fleet is named, and allows it when none is", () => {
    expect(recordOffTarget(null, { fleet, vault })).toMatch(/is gone/);
    expect(recordOffTarget(null, {})).toBeNull();
  });

  // Review finding: a command run with no press's target (the CLI by hand,
  // or the buyer's own queue cleanup) still cleans the network's shared
  // queue only for the fleet it read.
  it("refuses queue cleanup when the record became another fleet or went away since the command read it", () => {
    const other = { ...record, fleet: { ...record.fleet!, seedUtxo: { txHash: "b".repeat(64), outputIndex: 1 } } } as DeploymentRecord;
    expect(recordOffOriginal(record, record, {})).toBeNull();
    expect(recordOffOriginal(other, record, {})).toMatch(/no longer the fleet this command read/);
    expect(recordOffOriginal(null, record, {})).toMatch(/no longer the fleet this command read/);
    expect(recordOffOriginal(other, record, { fleet })).toMatch(/no longer the fleet this press was made for/);
  });
});
