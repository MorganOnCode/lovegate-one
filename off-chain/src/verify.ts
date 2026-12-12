import { resolveScriptHash, type PlutusScript } from "@meshsdk/core";

import { contextOf, type DeploymentRecord } from "./deployment.js";
import { dripForwarderScriptOf } from "./drip.js";
import {
  agentRuleScriptOf,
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

const DRIP_LABEL = /^drip forwarder for (.+) registered \((.*)\)$/;
const CREATED_LABEL = /^vault (.+) created$/;

export function verifyDeployment(d: DeploymentRecord): Verification {
  const net = networkIdOf(d.network);
  const checks: Check[] = [];
  const pin = (subject: string, field: string, recorded: string | undefined, derived: string) =>
    checks.push({ subject, field, recorded, derived, ok: recorded === derived });
  const cannot = (subject: string, field: string, recorded: string | undefined, reason: string) =>
    checks.push({ subject, field, recorded, derived: `cannot derive: ${reason}`, ok: false });

  const settings: [string, SettingsDeployment & { pinned?: SettingsPins }][] = [["protocol Settings", d.protocol]];
  if (d.fleet) settings.push(["fleet Settings", d.fleet]);
  for (const [subject, s] of settings) {
    const derived = settingsPinsOf(s, net);
    pin(subject, "policy", s.pinned?.policy, derived.policy);
    pin(subject, "address", s.pinned?.address, derived.address);
  }

  // The transaction log names each vault created and each drip forwarder
  // registered; an entry the vault list lacks would otherwise go unchecked.
  const names = new Set(d.vaults.map((v) => v.name));
  for (const t of d.txs) {
    const created = CREATED_LABEL.exec(t.label)?.[1];
    if (created !== undefined && !names.has(created)) cannot(`vault ${created}`, "entry for its creation", t.txHash, "the record lists no such vault");
  }
  const registrations = new Map<string, string[]>();
  for (const t of d.txs) {
    if (!t.label.startsWith("drip forwarder for ")) continue;
    const m = DRIP_LABEL.exec(t.label);
    if (!m || !names.has(m[1]!)) {
      cannot("drip registration", "label", t.label, "names no recorded vault and forwarder hash");
      continue;
    }
    registrations.set(m[1]!, [...(registrations.get(m[1]!) ?? []), m[2]!]);
  }
  if (d.vaults.length === 0) return { checks, ok: checks.every((c) => c.ok) };

  const ctx = contextOf(d);
  for (const v of d.vaults) {
    const subject = `vault ${v.name}`;
    const registered = registrations.get(v.name) ?? [];
    let derived: VaultPins;
    try {
      derived = vaultPinsOf(v, ctx, net, registered.length > 0 || v.pinned?.dripForwarder !== undefined);
    } catch (e) {
      // A recorded address that is not valid bech32 (a typo or a tamper)
      // stops the derivation; it is a mismatch, not a reason to stop checking.
      cannot(subject, "derivation", undefined, e instanceof Error ? e.message : String(e));
      continue;
    }
    pin(subject, "address", v.pinned?.address, derived.address);
    pin(subject, "wallet script", v.pinned?.wallet, derived.wallet);
    pin(subject, "agent_rule script", v.pinned?.rule, derived.rule);
    pin(subject, "allow-list script", v.pinned?.allowList, derived.allowList);
    pin(subject, "fee-cap script", v.pinned?.feeCap, derived.feeCap);
    if (derived.dripForwarder) {
      pin(subject, "drip forwarder", v.pinned?.dripForwarder, derived.dripForwarder);
      for (const hash of registered) pin(subject, "drip forwarder in its registration", hash, derived.dripForwarder);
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

    // Each rule instance used before a limits change, from its own agent key,
    // period and limits; every other parameter stays across a change.
    for (const e of v.earlier ?? []) {
      const field = "earlier agent_rule script";
      if (e.expiresAt === undefined || e.interval === undefined || e.maxSpend === undefined || e.cosignAbove === undefined) {
        cannot(subject, field, e.rule, "the record keeps no limits from before the change");
        continue;
      }
      const before: VaultDeployment = {
        ...v,
        agent: e.agent,
        float: e.float,
        expiresAt: e.expiresAt,
        interval: e.interval,
        maxSpend: e.maxSpend,
        cosignAbove: e.cosignAbove,
        maxTokenFloor: e.maxTokenFloor ?? 0n,
      };
      pin(subject, field, e.rule, hashOf(agentRuleScriptOf(before, ctx)));
    }
  }
  return { checks, ok: checks.every((c) => c.ok) };
}
