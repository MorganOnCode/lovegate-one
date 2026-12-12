import { contextOf, unitOf, Vault, vaultHistory, type ChainInput, type DeploymentRecord, type VaultHistory } from "agentic-defi-off-chain";

import type { FleetReading, Spend, VaultReading, VaultTerms } from "./model.js";

// Reads a fleet from the chain through the off-chain history reader, and
// moves readings to and from JSON so a reading recorded on preprod can be
// replayed in tests. The guardian adds no chain reader of its own.

/** The limits changes the deployment record lists for a vault, POSIX ms. */
export function limitsChanges(d: DeploymentRecord, vault: string): number[] {
  return d.txs.filter((t) => t.label === `vault ${vault} limits changed`).map((t) => Date.parse(t.at));
}

export function termsOf(d: DeploymentRecord, name: string, jobs: Record<string, string> = {}): VaultTerms {
  const v = d.vaults.find((x) => x.name === name)!;
  return {
    name: v.name,
    unit: unitOf(v.budget),
    maxSpend: v.maxSpend,
    interval: v.interval,
    expiresAt: v.expiresAt,
    float: v.float,
    knownPayees: [v.float, ...v.sellers],
    limitsChangedAt: limitsChanges(d, v.name),
    ...(jobs[v.name] ? { job: jobs[v.name] } : {}),
  };
}

export function spendsOf(name: string, h: VaultHistory): Spend[] {
  // A spend the provider gave no block time for cannot be placed in time;
  // the reader always gives one on Blockfrost, Koios and Yaci.
  return h.spends
    .filter((s) => s.time !== undefined)
    .map((s) => ({ vault: name, txHash: s.txHash, time: s.time!, outflow: s.outflow, recipients: s.recipients, signedBy: s.signedBy }));
}

/** Every vault in the record, read from the chain now. */
export async function readFleet(input: ChainInput, d: DeploymentRecord, jobs: Record<string, string> = {}): Promise<FleetReading> {
  const ctx = contextOf(d);
  const vaults: VaultReading[] = [];
  for (const v of d.vaults) {
    const h = await vaultHistory(new Vault(input, v, ctx), d.protocol.treasury);
    vaults.push({ terms: termsOf(d, v.name, jobs), spends: spendsOf(v.name, h), complete: h.complete, gaps: h.gaps });
  }
  return { at: Date.now(), vaults };
}

// ------------------------------------------------------------ recordings

/** A fleet reading as JSON: amounts as decimal strings. */
export type Recording = {
  network: string;
  recordedAt: string;
  source: string;
  vaults: {
    terms: Omit<VaultTerms, "maxSpend"> & { maxSpend: string };
    complete: boolean;
    gaps: string[];
    spends: (Omit<Spend, "outflow"> & { outflow: string | null })[];
  }[];
};

export function toRecording(r: FleetReading, network: string, source: string): Recording {
  return {
    network,
    recordedAt: new Date(r.at).toISOString(),
    source,
    vaults: r.vaults.map((v) => ({
      terms: { ...v.terms, maxSpend: v.terms.maxSpend.toString() },
      complete: v.complete,
      gaps: v.gaps,
      spends: v.spends.map((s) => ({ ...s, outflow: s.outflow === undefined ? null : s.outflow.toString() })),
    })),
  };
}

export function fromRecording(rec: Recording): FleetReading {
  return {
    at: Date.parse(rec.recordedAt),
    vaults: rec.vaults.map((v) => ({
      terms: { ...v.terms, maxSpend: BigInt(v.terms.maxSpend) },
      complete: v.complete,
      gaps: v.gaps,
      spends: v.spends.map((s) => ({ ...s, outflow: s.outflow === null ? undefined : BigInt(s.outflow) })),
    })),
  };
}

/**
 * The reading as it stood at `at`: only spends at or before that time. A
 * replay steps this forward to show the guardian a recorded history the way
 * its polls would have seen it.
 */
export function readingAt(r: FleetReading, at: number): FleetReading {
  return { at, vaults: r.vaults.map((v) => ({ ...v, spends: v.spends.filter((s) => s.time <= at) })) };
}
