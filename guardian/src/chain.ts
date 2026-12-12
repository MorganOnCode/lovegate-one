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
    .map((s) => ({ vault: name, txHash: s.txHash, time: s.time!, outflow: s.outflow, payout: s.payout, recipients: s.recipients, signedBy: s.signedBy }));
}

/**
 * The fleet a deployment record watches, as a short stable name for its log:
 * the fleet Settings seed. Two fleets on one network never share a log.
 */
export function fleetId(d: DeploymentRecord): string {
  if (!d.fleet) throw new Error("The deployment record has no fleet Settings yet: nothing to watch");
  return `${d.fleet.seedUtxo.txHash.slice(0, 16)}-${d.fleet.seedUtxo.outputIndex}`;
}

/** Each vault's last verified history, by vault, and the vault output it ended at. */
export type HistoryCache = Map<string, { tip: string; history: VaultHistory }>;

/**
 * Every vault in the record, read from the chain now. A vault whose current
 * output is the one its cached, complete history ended at is not read again:
 * an idle poll costs one lookup per vault, not its whole history.
 */
export async function readFleet(input: ChainInput, d: DeploymentRecord, jobs: Record<string, string> = {}, cache: HistoryCache = new Map()): Promise<FleetReading> {
  const ctx = contextOf(d);
  const vaults: VaultReading[] = [];
  for (const v of d.vaults) {
    const vault = new Vault(input, v, ctx);
    const key = `${v.name}:${v.seedUtxo.txHash}#${v.seedUtxo.outputIndex}:${vault.ruleHash}`;
    const terms = termsOf(d, v.name, jobs);
    try {
      const current = await vault.read();
      const tip = current ? `${current.utxo.input.txHash}#${current.utxo.input.outputIndex}` : "closed";
      const cached = cache.get(key);
      let h: VaultHistory;
      if (cached && cached.tip === tip && cached.history.complete) {
        h = cached.history;
      } else {
        h = await vaultHistory(vault, d.protocol.treasury);
        cache.set(key, { tip, history: h });
      }
      vaults.push({ terms, spends: spendsOf(v.name, h), complete: h.complete, gaps: h.gaps });
    } catch (e) {
      // One vault that cannot be read is a gap in what the guardian sees, not
      // a reason to stop watching the others.
      const error = e instanceof Error ? e.message : String(e);
      const last = cache.get(key)?.history;
      vaults.push({ terms, spends: last ? spendsOf(v.name, last) : [], complete: false, gaps: [`it could not be read: ${error}`], error });
    }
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
    spends: (Omit<Spend, "outflow" | "payout"> & { outflow: string | null; payout?: string | null })[];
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
      spends: v.spends.map((s) => ({
        ...s,
        outflow: s.outflow === undefined ? null : s.outflow.toString(),
        payout: s.payout === undefined ? null : s.payout.toString(),
      })),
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
      spends: v.spends.map((s) => ({
        ...s,
        outflow: s.outflow === null ? undefined : BigInt(s.outflow),
        payout: s.payout === null || s.payout === undefined ? undefined : BigInt(s.payout),
      })),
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
