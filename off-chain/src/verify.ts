import { resolveScriptHash, type PlutusScript } from "@meshsdk/core";

import { contextOf, type DeploymentRecord } from "./deployment.js";
import { dripForwarderScriptOf } from "./drip.js";
import {
  type SettingsDeployment,
  type SettingsPins,
  settingsAddressOf,
  settingsPolicyOf,
  spenderScriptsOf,
  type VaultContext,
  type VaultDeployment,
  vaultAddressOf,
  type VaultPins,
  walletHashOf,
} from "./vault.js";

// Offline check of a deployment record against the bundled blueprint: every
// address and script hash the record pins is derived again from the record's
// own parameters, the library's precompiled scripts and this project's
// blueprint, and compared. No provider, no key. See spec/agent-vault.md.

export type Check = {
  subject: string;
  field: string;
  /** The value the record holds; undefined when it holds none. */
  recorded: string | undefined;
  derived: string;
  ok: boolean;
};

export type Verification = {
  checks: Check[];
  /** What the record holds that cannot be derived again, and why. */
  notes: string[];
  ok: boolean;
};

export function networkIdOf(network: string): 0 | 1 {
  return network === "mainnet" ? 1 : 0;
}

function hashOf(s: PlutusScript): string {
  return resolveScriptHash(s.code, s.version);
}

export function settingsPinsOf(d: SettingsDeployment, networkId: number): SettingsPins {
  return { policy: settingsPolicyOf(d), address: settingsAddressOf(d, networkId) };
}

/** A vault's pins; `drip` adds its drip forwarder, once drip-init registered it. */
export function vaultPinsOf(v: VaultDeployment, ctx: VaultContext, networkId: number, drip: boolean): VaultPins {
  const s = spenderScriptsOf(v, ctx);
  const wallet = walletHashOf(v, ctx);
  return {
    address: vaultAddressOf(v, ctx, networkId),
    wallet,
    rule: hashOf(s.rule),
    allowList: hashOf(s.allowList),
    feeCap: hashOf(s.feeCap),
    ...(drip ? { dripForwarder: hashOf(dripForwarderScriptOf(wallet)) } : {}),
  };
}

/** The label drip-init logs; the hash in it is the forwarder it registered. */
export function dripRegisteredLabel(vault: string, forwarder: string): string {
  return `drip forwarder for ${vault} registered (${forwarder})`;
}

const DRIP_LABEL = /^drip forwarder for (.+) registered \(([0-9a-f]{56})\)$/;

export function verifyDeployment(d: DeploymentRecord): Verification {
  const net = networkIdOf(d.network);
  const checks: Check[] = [];
  const notes: string[] = [];
  const pin = (subject: string, field: string, recorded: string | undefined, derived: string) =>
    checks.push({ subject, field, recorded, derived, ok: recorded === derived });

  const settings: [string, SettingsDeployment & { pinned?: SettingsPins }][] = [["protocol Settings", d.protocol]];
  if (d.fleet) settings.push(["fleet Settings", d.fleet]);
  for (const [subject, s] of settings) {
    const derived = settingsPinsOf(s, net);
    pin(subject, "policy", s.pinned?.policy, derived.policy);
    pin(subject, "address", s.pinned?.address, derived.address);
  }
  if (d.vaults.length === 0) return { checks, notes, ok: checks.every((c) => c.ok) };

  const ctx = contextOf(d);
  const dripLabels = d.txs.flatMap((t) => {
    const m = DRIP_LABEL.exec(t.label);
    return m ? [{ vault: m[1]!, hash: m[2]! }] : [];
  });
  for (const v of d.vaults) {
    const subject = `vault ${v.name}`;
    const labels = dripLabels.filter((l) => l.vault === v.name);
    let derived: VaultPins;
    try {
      derived = vaultPinsOf(v, ctx, net, labels.length > 0 || v.pinned?.dripForwarder !== undefined);
    } catch (e) {
      // A recorded address that is not valid bech32 (a typo or a tamper)
      // stops the derivation; it is a mismatch, not a reason to stop checking.
      const reason = e instanceof Error ? e.message : String(e);
      checks.push({ subject, field: "derivation", recorded: undefined, derived: `cannot derive: ${reason}`, ok: false });
      continue;
    }
    pin(subject, "address", v.pinned?.address, derived.address);
    pin(subject, "wallet script", v.pinned?.wallet, derived.wallet);
    pin(subject, "agent_rule script", v.pinned?.rule, derived.rule);
    pin(subject, "allow-list script", v.pinned?.allowList, derived.allowList);
    pin(subject, "fee-cap script", v.pinned?.feeCap, derived.feeCap);
    if (derived.dripForwarder) {
      pin(subject, "drip forwarder", v.pinned?.dripForwarder, derived.dripForwarder);
      for (const l of labels) pin(subject, "drip forwarder in its registration", l.hash, derived.dripForwarder);
    }

    // Reference scripts were published by a transaction, keyed by the hash of
    // the script it carried: each must be one of this vault's current scripts
    // (a limits change keeps only those, see Vault.changeLimits).
    const known = new Map<string, string>([
      [derived.wallet, "wallet script"],
      [derived.rule, "agent_rule script"],
      [derived.allowList, "allow-list script"],
      [derived.feeCap, "fee-cap script"],
    ]);
    for (const hash of Object.keys(v.refs ?? {})) {
      const name = known.get(hash);
      checks.push({
        subject,
        field: `reference script ${name ?? "(none of this vault's scripts)"}`,
        recorded: hash,
        derived: name ? hash : "-",
        ok: name !== undefined,
      });
    }
    for (const e of v.earlier ?? []) {
      notes.push(`${subject}: earlier agent_rule ${e.rule} is not derived again; the record keeps no limits from before the change`);
    }
  }
  return { checks, notes, ok: checks.every((c) => c.ok) };
}
