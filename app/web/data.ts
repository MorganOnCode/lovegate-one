import { useCallback, useEffect, useState } from "react";

import type { VaultDeployment } from "agentic-defi-off-chain";

import { api, type Account, type Agent, type Approval, type Config } from "./api";
import { fleetFrozen, readFee, readVaults, type VaultView } from "./chain";
import { payeeNames, short, tada } from "./ui";

export type Clock = { name: string; magic?: number; systemStart: number; slotLengthMs: number; epochLength: number };

export type Overview = {
  account: Account;
  chainWrites: boolean;
  reason: string;
  protocol: ({ treasury: string } & Record<string, unknown>) | null;
  fleet: ({ applyDelay: number } & Record<string, unknown>) | null;
  vaults: (VaultDeployment & Record<string, unknown>)[];
  openApprovals: number;
  agents: Agent[];
  networkClock: Clock | null;
  ownerLovelace: string | null;
};

export type ActivityRow = { id: string; label: string; txHash: string; at: string };

/** What the dashboard reads from the chain; null fields are unknown, never zero. */
export type ChainView = {
  vaults: VaultView[];
  frozen: boolean | null;
  fee: { rateBps: number; floor: bigint } | null;
};

export type Live = {
  overview: Overview | null;
  chain: ChainView | null;
  approvals: Approval[];
  activity: ActivityRow[];
  error: string;
  reload: () => Promise<void>;
};

/** The server's record and the chain's reading of it, reloaded on demand and every 20 seconds. */
export function useLive(config: Config | null, signedIn: boolean): Live {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [chain, setChain] = useState<ChainView | null>(null);
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [activity, setActivity] = useState<ActivityRow[]>([]);
  const [error, setError] = useState("");
  const reload = useCallback(async () => {
    if (!signedIn) {
      setOverview(null);
      setChain(null);
      setApprovals([]);
      setActivity([]);
      setError("");
      return;
    }
    try {
      const [o, a, act] = await Promise.all([
        api<Overview>("/api/overview"),
        api<{ approvals: Approval[] }>("/api/approvals"),
        api<{ activity: ActivityRow[] }>("/api/activity"),
      ]);
      setOverview(o);
      setApprovals(a.approvals);
      setActivity(act.activity);
      setError("");
      if (config?.indexerUrl && o.networkClock && o.protocol && o.fleet) {
        const [vaults, frozen, fee] = await Promise.all([
          readVaults(config.indexerUrl, o.networkClock, o.protocol as never, o.fleet as never, o.vaults).catch(() => []),
          fleetFrozen(config.indexerUrl, o.networkClock, o.fleet as never).catch(() => null),
          readFee(config.indexerUrl, o.networkClock, o.protocol as never).catch(() => null),
        ]);
        setChain({ vaults, frozen, fee });
      } else {
        setChain(null);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "The app server did not answer");
    }
  }, [config, signedIn]);
  useEffect(() => {
    void reload();
    const t = window.setInterval(() => void reload(), 20_000);
    return () => window.clearInterval(t);
  }, [reload]);
  return { overview, chain, approvals, activity, error, reload };
}

export type Role = "Owner" | "Agent" | "Anyone";

export type TrailRow = {
  key: string;
  at: number;
  role: Role;
  action: string;
  payee: string;
  /** Lovelace, or null where nothing moved. */
  amount: bigint | null;
  fee: bigint | null;
  used: string;
  txHash: string;
};

/**
 * The activity trail: transactions signed from LG1 (the server's record) and
 * the vaults' spends read from the chain, newest first. A spend LG1 also
 * recorded is one row, with LG1's label: those are owner co-signs. Any other
 * vault spend was signed by the agent key alone. Only transactions that
 * reached the chain are in either source, so a refused one never shows.
 */
export function trail(overview: Overview | null, chain: ChainView | null, activity: ActivityRow[]): TrailRow[] {
  const names = payeeNames();
  const rows = new Map<string, TrailRow>();
  for (const a of activity) {
    rows.set(a.txHash || a.id, {
      key: a.id,
      at: Date.parse(a.at),
      role: a.label.startsWith("Devnet funds") ? "Anyone" : "Owner",
      action: a.label,
      payee: payeeOfLabel(a.label),
      amount: null,
      fee: null,
      used: "",
      txHash: a.txHash,
    });
  }
  for (const v of chain?.vaults ?? []) {
    const d = overview?.vaults.find((x) => x.name === v.name);
    for (const s of v.history?.spends ?? []) {
      const known = rows.get(s.txHash);
      const payee = s.recipients.length === 0 ? "Undetermined" : s.recipients.map((r) => (r === d?.float ? "Agent float" : names[r] ?? short(r))).join(", ");
      const refill = s.recipients.length === 1 && s.recipients[0] === d?.float;
      rows.set(s.txHash, {
        key: s.txHash,
        at: s.time ?? known?.at ?? 0,
        role: known ? "Owner" : "Agent",
        action: known ? (known.action.startsWith("Co-signed") ? "Co-signed agent refill" : known.action) : refill ? "Agent refill" : "Agent payment",
        payee,
        amount: s.payout ?? null,
        fee: s.fee,
        used: s.budgetUsed !== undefined && d ? `${tada(s.budgetUsed)} / ${tada(d.maxSpend)}` : "",
        txHash: s.txHash,
      });
    }
  }
  return [...rows.values()].sort((a, b) => b.at - a.at);
}

function payeeOfLabel(label: string): string {
  if (label.startsWith("Devnet funds")) return "Owner wallet";
  if (label.startsWith("Fleet")) return "Fleet";
  const vault = /^(?:Vault|Deposit into) ([A-Za-z0-9-]+)/.exec(label);
  if (vault) return vault[1]!;
  return "—";
}

export const ROLE_COLOR: Record<Role, string> = { Owner: "var(--role-owner)", Agent: "var(--role-agent)", Anyone: "var(--role-anyone)" };

export function trailCsv(rows: TrailRow[]): string {
  const cell = (raw: string) => {
    const v = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
    return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
  };
  const lines = rows.map((r) => [
    r.at ? new Date(r.at).toISOString() : "",
    r.role,
    r.action,
    r.payee,
    r.amount === null ? "" : tada(r.amount),
    r.fee === null ? "" : tada(r.fee),
    r.used,
    r.txHash,
  ].map(cell).join(","));
  return ["time,role,action,payee,amount,fee,budget_used,transaction", ...lines].join("\r\n") + "\r\n";
}
