import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { hasBundledBlueprint } from "./blueprint.js";
import { type DeploymentRecord, parseDeployment } from "./deployment.js";
import { verifyDeployment } from "./verify.js";

// `just verify-deployment`: an offline check of deployments/preprod.json
// against the blueprint, which must fail on a tampered address (the ask
// behind the recipe). The fixture is the committed preprod record; the typed
// values are the ones the README's preprod table links on the explorer.

const RECORD = new URL("../../deployments/preprod.json", import.meta.url);
const AGENT_1_VAULT = "addr_test1wr4pwc9qesdek4nqk5d7tyntwqsy6w5f4kvc5hw5xcl2kjg304uph";
const AGENT_1_RULE = "72020c2790037c38be2bad57591b60589d31cb903d733009aeee4f1f";
const AGENT_2_VAULT = "addr_test1wq7mqjg79fm0p9xg8wv7lhq29023mu99l4qtysm33jy2nggj8dd5w";
// The rule agent-1 used before its limits change, as its spends on the chain name it.
const AGENT_1_EARLIER_RULE = "0f4257575cc4223aee2271c7993d17899a11731f56c48c364191e30d";

function record(): DeploymentRecord {
  return parseDeployment(readFileSync(RECORD, "utf8"));
}

/** Change the last character before the checksum's end, keeping it bech32-shaped. */
function tamper(address: string): string {
  const i = address.length - 8;
  return address.slice(0, i) + (address[i] === "q" ? "p" : "q") + address.slice(i + 1);
}

function failures(d: DeploymentRecord) {
  return verifyDeployment(d).checks.filter((c) => !c.ok);
}

// Deriving needs the blueprint: before the on-chain build these are skipped.
describe.runIf(hasBundledBlueprint())("verifyDeployment on the preprod record", () => {
  it("matches every pinned address and script, the explorer's values among them", () => {
    const v = verifyDeployment(record());
    expect(v.checks.filter((c) => !c.ok)).toEqual([]);
    expect(v.ok).toBe(true);
    const value = (subject: string, field: string) => v.checks.find((c) => c.subject === subject && c.field === field)?.recorded;
    expect(value("vault agent-1", "address")).toBe(AGENT_1_VAULT);
    expect(value("vault agent-1", "agent_rule script")).toBe(AGENT_1_RULE);
    expect(value("vault agent-2", "address")).toBe(AGENT_2_VAULT);
    expect(value("vault agent-1", "earlier agent_rule script")).toBe(AGENT_1_EARLIER_RULE);
    for (const name of ["agent-1", "agent-2"]) {
      for (const field of ["address", "wallet script", "agent_rule script", "allow-list script", "fee-cap script"]) {
        expect(value(`vault ${name}`, field), `${name} ${field}`).toMatch(/^[0-9a-f]{56}$|^addr_test1/);
      }
    }
  });

  it("fails on a tampered vault address and names it", () => {
    const d = record();
    const bad = tamper(AGENT_1_VAULT);
    d.vaults[0]!.pinned!.address = bad;
    expect(failures(d)).toEqual([
      { subject: "vault agent-1", field: "address", recorded: bad, derived: AGENT_1_VAULT, ok: false },
    ]);
  });

  it("fails when one vault's address is swapped for another real vault's", () => {
    const d = record();
    d.vaults[0]!.pinned!.address = AGENT_2_VAULT;
    expect(failures(d).map((c) => `${c.subject}: ${c.field}`)).toEqual(["vault agent-1: address"]);
  });

  it("fails on a seller swapped for another real address: the allow-list script and its published reference no longer match", () => {
    const d = record();
    d.vaults[0]!.sellers[0] = d.vaults[1]!.float;
    const failed = failures(d).map((c) => `${c.subject}: ${c.field}`);
    expect(failed).toEqual([
      "vault agent-1: allow-list script",
      "vault agent-1: reference script (none of this vault's scripts)",
    ]);
  });

  it("reports a seller address that is not valid bech32 as a mismatch and still checks the other vaults", () => {
    const d = record();
    d.vaults[0]!.sellers[0] = tamper(d.vaults[0]!.sellers[0]!);
    const failed = failures(d);
    expect(failed.map((c) => `${c.subject}: ${c.field}`)).toEqual(["vault agent-1: derivation"]);
    expect(failed[0]!.derived).toMatch(/Invalid checksum/);
    expect(verifyDeployment(d).checks.filter((c) => c.subject === "vault agent-2" && c.ok)).toHaveLength(9);
  });

  it("fails on a tampered Settings address", () => {
    const d = record();
    d.protocol.pinned!.address = tamper(d.protocol.pinned!.address);
    expect(failures(d).map((c) => `${c.subject}: ${c.field}`)).toEqual(["protocol Settings: address"]);
  });

  it("fails on a tampered earlier agent_rule hash, period or limits", () => {
    const d = record();
    d.vaults[0]!.earlier![0]!.rule = d.vaults[1]!.pinned!.rule;
    expect(failures(d).map((c) => `${c.subject}: ${c.field}`)).toEqual(["vault agent-1: earlier agent_rule script"]);
    for (const change of [
      (x: NonNullable<DeploymentRecord["vaults"][0]["earlier"]>[0]) => (x.maxSpend = 60_000_000n),
      (x: NonNullable<DeploymentRecord["vaults"][0]["earlier"]>[0]) => (x.interval = 3_600_000),
      (x: NonNullable<DeploymentRecord["vaults"][0]["earlier"]>[0]) => (x.maxTokenFloor = 1n),
    ]) {
      const e = record();
      change(e.vaults[0]!.earlier![0]!);
      expect(failures(e).map((c) => `${c.subject}: ${c.field}`)).toEqual(["vault agent-1: earlier agent_rule script"]);
    }
  });

  it("fails on an earlier agent_rule whose limits the record lacks", () => {
    for (const field of ["maxSpend", "interval"] as const) {
      const d = record();
      delete d.vaults[0]!.earlier![0]![field];
      const failed = failures(d);
      expect(failed.map((c) => `${c.subject}: ${c.field}`)).toEqual(["vault agent-1: earlier agent_rule script"]);
      expect(failed[0]!.derived).toMatch(/^cannot derive/);
    }
  });

  it("fails on a drip registration whose hash or vault name was altered", () => {
    const at = (d: DeploymentRecord) => d.txs.findIndex((t) => t.label.startsWith("drip forwarder for agent-1"));
    const d = record();
    d.txs[at(d)]!.label = "drip forwarder for agent-1 registered (c2405082)";
    expect(failures(d).map((c) => `${c.subject}: ${c.field}`)).toEqual(["vault agent-1: drip forwarder in its registration"]);
    const e = record();
    e.txs[at(e)]!.label = e.txs[at(e)]!.label.replace("agent-1", "agent-9");
    expect(failures(e).map((c) => `${c.subject}: ${c.field}`)).toEqual(["drip registration: label"]);
  });

  it("fails when a created vault's entry is removed, or all of them", () => {
    const d = record();
    d.vaults = d.vaults.filter((v) => v.name !== "agent-2");
    expect(failures(d).map((c) => `${c.subject}: ${c.field}`)).toEqual(["vault agent-2: entry for its creation"]);
    const e = record();
    e.vaults = [];
    expect(failures(e).map((c) => `${c.subject}: ${c.field}`)).toEqual([
      "vault agent-1: entry for its creation",
      "vault agent-2: entry for its creation",
      "drip registration: label",
    ]);
  });

  it("fails on a vault whose values are not pinned", () => {
    const d = record();
    delete d.vaults[1]!.pinned;
    const failed = failures(d);
    expect(failed.map((c) => c.field)).toEqual(["address", "wallet script", "agent_rule script", "allow-list script", "fee-cap script"]);
    expect(failed.every((c) => c.subject === "vault agent-2" && c.recorded === undefined)).toBe(true);
  });
});
