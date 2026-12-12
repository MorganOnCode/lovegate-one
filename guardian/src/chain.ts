import { contextOf, unitOf, Vault, vaultHistory, type ChainInput, type DeploymentRecord, type VaultHistory } from "agentic-defi-off-chain";

import { describeFailure, Plain, safeGap, STOPPED } from "./redact.js";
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
  if (!d.fleet) throw new Plain("The deployment record has no fleet Settings yet: nothing to watch");
  return `${d.fleet.seedUtxo.txHash.slice(0, 16)}-${d.fleet.seedUtxo.outputIndex}`;
}

/** Each vault's last verified history, by vault, and the vault output it ended at. */
export type HistoryCache = Map<string, { tip: string; history: VaultHistory }>;

/** One vault as the fleet reader sees it: a stable identity, its current output, its history. */
export type VaultSource = {
  key: string;
  /** The vault's current output as txHash#index, or "closed". */
  tip(): Promise<string>;
  history(): Promise<VaultHistory>;
};
/** Opens a vault of the record for reading; the default goes through the off-chain package. */
export type VaultOpener = (input: ChainInput, d: DeploymentRecord, v: DeploymentRecord["vaults"][number]) => VaultSource;

export const chainVault: VaultOpener = (input, d, v) => {
  const vault = new Vault(input, v, contextOf(d));
  return {
    key: `${v.name}:${v.seedUtxo.txHash}#${v.seedUtxo.outputIndex}:${vault.ruleHash}`,
    tip: async () => {
      const current = await vault.read();
      return current ? `${current.utxo.input.txHash}#${current.utxo.input.outputIndex}` : "closed";
    },
    history: () => vaultHistory(vault, d.protocol.treasury),
  };
};


/**
 * Every vault in the record, read from the chain now. A vault whose current
 * output is the one its cached, complete history ended at is not read again:
 * an idle poll costs one lookup per vault, not its whole history. Errors and
 * gaps leave here only in the safe forms of redact.ts, because provider
 * messages can carry the provider key.
 */
export async function readFleet(
  input: ChainInput,
  d: DeploymentRecord,
  jobs: Record<string, string> = {},
  cache: HistoryCache = new Map(),
  open: VaultOpener = chainVault,
): Promise<FleetReading> {
  const vaults: VaultReading[] = [];
  for (const [i, v] of d.vaults.entries()) {
    const name = typeof v?.name === "string" && v.name !== "" ? v.name : `vault ${i + 1}`;
    let key: string | undefined;
    let operation = "reading the vault's entry in the record";
    let terms: VaultTerms | undefined;
    // One vault that cannot be set up or read is a gap in what the guardian
    // sees, not a reason to stop watching the others. Everything taken from
    // the record entry is read in here too: the record parser does not check
    // every field.
    try {
      terms = termsOf(d, name, jobs);
      key = `${name}:${v.seedUtxo.txHash}#${v.seedUtxo.outputIndex}`;
      operation = "opening the vault";
      const source = open(input, d, v);
      key = source.key;
      operation = "reading the vault's current output";
      const tip = await source.tip();
      const cached = cache.get(key);
      let h: VaultHistory;
      if (cached && cached.tip === tip && cached.history.complete) {
        h = cached.history;
      } else {
        operation = "reading the vault's history";
        h = await source.history();
        cache.set(key, { tip, history: h });
      }
      const gaps = h.gaps.map(safeGap);
      const stopped = gaps.includes(STOPPED);
      vaults.push({ terms, spends: spendsOf(name, h), complete: h.complete, gaps, reused: h === cached?.history, ...(stopped ? { error: `reading the vault's history failed: ${STOPPED}` } : {}) });
    } catch (e) {
      const error = describeFailure(operation, e);
      const last = key === undefined ? undefined : cache.get(key)?.history;
      // Terms that cannot be read leave the vault with no budget to judge by.
      vaults.push({ terms: terms ?? unreadableTerms(name), spends: last && terms ? spendsOf(name, last) : [], complete: false, gaps: [error], error });
    }
  }
  return { at: Date.now(), vaults };
}

/** Terms for a vault whose record entry cannot be read: no budget, nothing known, so nothing is judged by them. */
function unreadableTerms(name: string): VaultTerms {
  return { name, unit: "lovelace", maxSpend: 0n, interval: 1, expiresAt: 0, float: "", knownPayees: [], limitsChangedAt: [] };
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
