import { contextOf, parseDeployment, unitOf, Vault, vaultHistory, type ChainInput, type DeploymentRecord, type VaultHistory } from "agentic-defi-off-chain";

import { describeFailure, Plain, safeGap, STOPPED } from "./redact.js";
import type { FleetReading, Spend, VaultReading, VaultTerms } from "./model.js";

// Reads a fleet from the chain through the off-chain history reader, and
// moves readings to and from JSON so a reading recorded on preprod can be
// replayed in tests. The guardian adds no chain reader of its own.

/** The limits changes the deployment record lists for a vault, POSIX ms. */
export function limitsChanges(d: DeploymentRecord, vault: string): number[] {
  return d.txs.filter((t) => t.label === `vault ${vault} limits changed`).map((t) => Date.parse(t.at));
}

type VaultEntry = DeploymentRecord["vaults"][number];

/** The terms of one vault entry of the record, with the owner's job description from the trusted jobs file. */
export function termsOf(d: DeploymentRecord, v: VaultEntry, jobs: Record<string, string> = {}): VaultTerms {
  return {
    name: v.name,
    unit: unitOf(v.budget),
    maxSpend: v.maxSpend,
    interval: v.interval,
    expiresAt: v.expiresAt,
    float: v.float,
    knownPayees: [v.float, ...v.sellers],
    limitsChangedAt: limitsChanges(d, v.name),
    ...(jobFor(jobs, v.name) ? { job: jobFor(jobs, v.name) } : {}),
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
 * The owner's job descriptions as the guardian uses them: only the file's own
 * entries whose value is text, in an object with no inherited keys.
 */
export function ownerJobs(raw: unknown): Record<string, string> {
  const jobs: Record<string, string> = Object.create(null);
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Plain("the jobs file is not an object of vault names to job descriptions");
  for (const [name, job] of Object.entries(raw)) if (typeof job === "string" && job.trim() !== "") jobs[name] = job;
  return jobs;
}

/** The owner's job description of one vault, if their jobs file has one of its own. */
export function jobFor(jobs: Record<string, string>, name: string): string | undefined {
  return Object.hasOwn(jobs, name) && typeof jobs[name] === "string" ? jobs[name] : undefined;
}

/** A vault entry the record holds but the guardian cannot use, by its name or place, and why. */
export type BrokenEntry = { name: string; error: string };

/**
 * A deployment record read entry by entry: the record's own fields as one
 * whole, each vault on its own, so one malformed vault entry (a budget that
 * is not a number, a null, a missing seed) is that vault's failure and the
 * other vaults are still watched.
 */
export function parseFleetRecord(text: string): { record: DeploymentRecord; broken: BrokenEntry[] } {
  const raw = JSON.parse(text) as { vaults?: unknown } | null;
  if (typeof raw !== "object" || raw === null || !Array.isArray(raw.vaults)) throw new Plain("the record holds no list of vaults");
  const record = parseDeployment(JSON.stringify({ ...raw, vaults: [] }));
  const read = raw.vaults.map((entry: unknown, i: number) => {
    const named = (entry as { name?: unknown } | null)?.name;
    const name = typeof named === "string" && named !== "" ? named : undefined;
    // "entry 3 (agent-1)": by place, so it never stands for a vault's own name.
    const label = `entry ${i + 1}${name === undefined ? "" : ` (${name})`}`;
    try {
      // Checked before the record's reviver turns it into a number: it would read "" as 0.
      const budget = (entry as { maxSpend?: unknown } | null)?.maxSpend;
      if (typeof budget !== "string" || !DECIMAL.test(budget)) throw new Plain("its budget is not a whole number of zero or more");
      const v = parseDeployment(JSON.stringify({ vaults: [entry] })).vaults[0];
      checkEntry(v);
      return { name, label, v };
    } catch (e) {
      return { name, label, error: describeFailure("reading the vault's entry in the record", e) };
    }
  });
  // Decisions are keyed by vault name, so a name two entries share could
  // judge one vault by another's terms. Place labels never reach decisions
  // (unusable readings), so they need not be unique.
  const uses = new Map<string, number>();
  for (const r of read) if (r.name !== undefined) uses.set(r.name, (uses.get(r.name) ?? 0) + 1);
  const broken: BrokenEntry[] = [];
  for (const r of read) {
    if (r.v && uses.get(r.v.name) === 1) record.vaults.push(r.v);
    else broken.push({ name: r.label, error: r.error ?? "reading the vault's entry in the record failed: another entry has the same name" });
  }
  return { record, broken };
}

/** Throws unless `v` has the fields the guardian reads. */
function checkEntry(v: VaultEntry): void {
  const ok =
    typeof v === "object" && v !== null &&
    typeof v.name === "string" && v.name !== "" &&
    typeof v.seedUtxo?.txHash === "string" && Number.isInteger(v.seedUtxo?.outputIndex) &&
    typeof v.maxSpend === "bigint" && Number.isFinite(v.interval) && v.interval > 0 &&
    Number.isFinite(v.expiresAt) && typeof v.float === "string" &&
    Array.isArray(v.sellers) && v.sellers.every((x) => typeof x === "string");
  if (!ok) throw new Plain("its fields are not a whole vault entry");
  unitOf(v.budget);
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
  /** Entries parseFleetRecord could not use: each is listed as a vault that could not be read. */
  broken: BrokenEntry[] = [],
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
      terms = termsOf(d, v, jobs);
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
      vaults.push({ terms: terms ?? unreadableTerms(name), spends: last && terms ? spendsOf(name, last) : [], complete: false, gaps: [error], error, ...(terms ? {} : { unusable: true }) });
    }
  }
  for (const b of broken) vaults.push({ terms: unreadableTerms(b.name), spends: [], complete: false, gaps: [b.error], error: b.error, unusable: true });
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
    // Unusable entries hold nothing to replay; a recording is the usable vaults' chain data.
    vaults: r.vaults.filter((v) => !v.unusable).map(({ terms: { job: _job, ...terms }, unusable: _unusable, ...v }) => ({
      // The owner's job descriptions stay in their own file: a recording is chain data, never owner words.
      terms: { ...terms, maxSpend: terms.maxSpend.toString() },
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

/** What record wrote, from the recording itself, and the record's entries it could not use and so left out. */
export function recordSummary(recording: Recording, reading: FleetReading, out: string): string {
  const kept = recording.vaults.map((v) => `${v.terms.name}: ${v.spends.length} spend${v.spends.length === 1 ? "" : "s"}${v.complete ? "" : " (incomplete)"}`);
  const skipped = reading.vaults.filter((v) => v.unusable).map((v) => v.terms.name);
  return `Recorded ${kept.length} vault${kept.length === 1 ? "" : "s"} to ${out}${kept.length ? `: ${kept.join(", ")}` : ""}` +
    (skipped.length ? `. Left out ${skipped.length} unusable entr${skipped.length === 1 ? "y" : "ies"}, which replay will not watch: ${skipped.join(", ")}` : "");
}

const ROLES = new Set(["agent", "owner", "other"]);
/** The latest time a Date can hold, in ms. */
const LAST_TIME = 8.64e15;
const DECIMAL = /^\d+$/;

/**
 * A recording read back, checked field by field first: a recording is a file
 * anyone can edit, and its figures go into the paid judge's request. Signer
 * roles must be the fixed ones, amounts whole decimal numbers, and a job
 * description in it is dropped (the owner's come from their jobs file).
 */
export function fromRecording(input: unknown): FleetReading {
  const bad = (what: string): never => {
    throw new Plain(`the recording is not one LG1 Guardian wrote: ${what}`);
  };
  const isStrings = (x: unknown) => Array.isArray(x) && x.every((y) => typeof y === "string");
  const isNumber = (x: unknown) => typeof x === "number" && Number.isFinite(x);
  // Every spend time is checked before the first poll: a replay rounds it up to a poll and
  // writes it as a date, which past the Date range would fail after earlier batches were judged.
  const isTime = (x: unknown) => isNumber(x) && (x as number) > 0 && (x as number) <= LAST_TIME - 60_000;
  const rec = input as Recording;
  if (typeof rec !== "object" || rec === null || !Array.isArray(rec.vaults)) bad("no list of vaults");
  const at = Date.parse(rec.recordedAt);
  if (!Number.isFinite(at)) bad("no recording time");
  return {
    at,
    vaults: rec.vaults.map((v, i) => {
      const t = v?.terms;
      if (typeof t !== "object" || t === null || typeof t.name !== "string" || typeof t.unit !== "string" || typeof t.maxSpend !== "string" || !DECIMAL.test(t.maxSpend) ||
        !isNumber(t.interval) || t.interval <= 0 || !isNumber(t.expiresAt) || typeof t.float !== "string" || !isStrings(t.knownPayees) ||
        !Array.isArray(t.limitsChangedAt) || !t.limitsChangedAt.every(isNumber)) bad(`vault ${i + 1} has terms it cannot read`);
      if (typeof v.complete !== "boolean" || !isStrings(v.gaps) || !Array.isArray(v.spends)) bad(`vault ${i + 1} has no history it can read`);
      // Verdicts are keyed by vault name: two vaults of one name could be judged by each other's terms.
      if (rec.vaults.some((w, k) => k < i && w?.terms?.name === t.name)) bad(`two vaults are named ${JSON.stringify(t.name)}`);
      return {
        terms: { name: t.name, unit: t.unit, maxSpend: BigInt(t.maxSpend), interval: t.interval, expiresAt: t.expiresAt, float: t.float, knownPayees: t.knownPayees, limitsChangedAt: t.limitsChangedAt },
        complete: v.complete,
        gaps: v.gaps.map(safeGap),
        spends: v.spends.map((s, j) => {
          const amount = (x: unknown) => x === null || x === undefined || (typeof x === "string" && DECIMAL.test(x));
          const signers = s?.signedBy === "unknown" || (Array.isArray(s?.signedBy) && s.signedBy.every((r) => ROLES.has(r)));
          if (typeof s !== "object" || s === null || typeof s.txHash !== "string" || !isTime(s.time) || !amount(s.outflow) || !amount(s.payout) || !isStrings(s.recipients) || !signers) {
            bad(`spend ${j + 1} of vault ${i + 1} has fields it cannot read`);
          }
          return {
            vault: t.name,
            txHash: s.txHash,
            time: s.time,
            outflow: s.outflow === null || s.outflow === undefined ? undefined : BigInt(s.outflow),
            payout: s.payout === null || s.payout === undefined ? undefined : BigInt(s.payout),
            recipients: s.recipients,
            signedBy: s.signedBy === "unknown" ? "unknown" : [...s.signedBy],
          };
        }),
      };
    }),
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
