import { core, pubKeyAddress, scriptAddress, serializeAddressObj } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { assertKeyPaymentAddress } from "./agent.js";

// Intent (task goal): the agent's pay path, CLI `pay` and MCP `vault_pay`,
// refuses an address whose payment part is a script, so a float payment, which
// carries no datum, cannot lock funds at another app's contract.

// A float address from deployments/preprod.json: key payment part, key stake part.
const FLOAT = "addr_test1qqxxp29fthrwj3xfx49tyzduxrwdr3r3w5ynaygs944vlef4supk404deq32gdyun7m9vxhgcd6q27pjv62q08y0heyqw9mzvv";
const FLOAT_KEY = "0c60a8a95dc6e944c9354ab209bc30dcd1c47175093e91102d6acfe5";
const FLOAT_STAKE = "3587036abeadc822a4349c9fb6561ae8c3740578326694079c8fbe48";
// Another hackathon app's stream contract on preprod (an enterprise script
// address); its validator starts with `expect Some(state) = datum`.
const STREAM_CONTRACT = "addr_test1wp0gn8zpzgfvavahyjds05cujc89dvxvc4r7t9fgtlpqfuc4rkaul";
// The agent rule's script hash, also from deployments/preprod.json.
const RULE = "0f4257575cc4223aee2271c7993d17899a11731f56c48c364191e30d";

const SCRIPT_REFUSAL = /is a script address.*carries no datum.*locked for good/;

describe("assertKeyPaymentAddress", () => {
  it("pays a key address", () => {
    expect(() => assertKeyPaymentAddress(FLOAT, 0)).not.toThrow();
  });

  it("pays a key address whose stake part is a script: its key can spend it", () => {
    const keyThenScript = serializeAddressObj(pubKeyAddress(FLOAT_KEY, RULE, true), 0);
    expect(() => assertKeyPaymentAddress(keyThenScript, 0)).not.toThrow();
  });

  it("refuses an enterprise script address and says why", () => {
    expect(() => assertKeyPaymentAddress(STREAM_CONTRACT, 0)).toThrow(SCRIPT_REFUSAL);
  });

  it("refuses a base address whose payment part is a script, even with a key stake part", () => {
    const scriptThenKey = serializeAddressObj(scriptAddress(RULE, FLOAT_STAKE, false), 0);
    expect(() => assertKeyPaymentAddress(scriptThenKey, 0)).toThrow(SCRIPT_REFUSAL);
  });

  it("refuses an address of another network, and one whose checksum is wrong", () => {
    expect(() => assertKeyPaymentAddress(FLOAT, 1)).toThrow(`${FLOAT} is not an address on this network`);
    const broken = `${FLOAT.slice(0, -1)}${FLOAT.endsWith("v") ? "w" : "v"}`;
    expect(() => assertKeyPaymentAddress(broken, 0)).toThrow(`${broken} is not a valid address`);
  });

  it("refuses an address whose header and printed prefix name different networks", () => {
    // The float's key as an enterprise address: header 0x60 is testnet, 0x61 mainnet.
    const testnet = core.hexToBech32("addr_test", `60${FLOAT_KEY}`);
    const mainnetBytes = core.hexToBech32("addr_test", `61${FLOAT_KEY}`);
    expect(() => assertKeyPaymentAddress(testnet, 0)).not.toThrow();
    expect(() => assertKeyPaymentAddress(mainnetBytes, 0)).toThrow(`${mainnetBytes} is not an address on this network`);
    const mainnetPrefix = core.hexToBech32("addr", `60${FLOAT_KEY}`);
    expect(() => assertKeyPaymentAddress(mainnetPrefix, 0)).toThrow(`${mainnetPrefix} is not an address on this network`);
  });

  it("refuses a reward address printed with a payment prefix", () => {
    // Header 0xe0: the float's stake key as a testnet reward address.
    const reward = core.hexToBech32("addr_test", `e0${FLOAT_STAKE}`);
    expect(() => assertKeyPaymentAddress(reward, 0)).toThrow(`${reward} is not a payment address`);
  });
});
