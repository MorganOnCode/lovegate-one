import { afterEach, describe, expect, it } from "vitest";

import { loadEnv } from "../node.js";
import { type GenesisReader, requirePublicPreprod } from "./live-boundary.js";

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
  // reach a journal or the top-up's output (review finding sanitize-float-funding-diagnostics).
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
