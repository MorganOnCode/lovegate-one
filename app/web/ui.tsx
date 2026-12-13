import { useEffect, useState } from "react";

import { lovelaceToAda } from "../src/shared/loss";
import { Icon } from "./brand";
import type { Step } from "./chain";

export function installedWallets(): string[] {
  const cardano = (window as unknown as { cardano?: Record<string, { enable?: unknown }> }).cardano ?? {};
  return Object.entries(cardano).filter(([, w]) => typeof w?.enable === "function").map(([name]) => name);
}

/** tADA to at most two decimals, as the prototypes print amounts: 959.5, 40, 1.1. */
export function tada(lovelace: bigint | string | number | null | undefined): string {
  if (lovelace === null || lovelace === undefined || lovelace === "") return "—";
  const n = typeof lovelace === "bigint" ? lovelace : BigInt(lovelace);
  const hundredths = (n < 0n ? n - 5_000n : n + 5_000n) / 10_000n;
  return lovelaceToAda(hundredths * 10_000n);
}

export function short(address: string): string {
  return address.length > 18 ? `${address.slice(0, 12)}…${address.slice(-4)}` : address;
}

export function periodWord(ms: number): string {
  const h = ms / 3_600_000;
  if (h === 1) return "hour";
  if (h === 24) return "day";
  if (h === 168) return "week";
  return `${h} hours`;
}

export function day(ms: number): string {
  return new Date(ms).toISOString().slice(0, 16).replace("T", " ") + " UTC";
}

// Mesh's BrowserWallet and CIP-30 wallets reject with plain objects such as
// { code, info }, not Error instances, so their words would otherwise be lost.
export function errorText(e: unknown, fallback: string): string {
  if (e instanceof Error) return e.message;
  if (typeof e === "string" && e) return e;
  if (e && typeof e === "object") {
    const o = e as { info?: unknown; message?: unknown };
    if (typeof o.info === "string" && o.info) return o.info;
    if (typeof o.message === "string" && o.message) return o.message;
    try { return `${fallback}: ${JSON.stringify(e)}`; } catch { /* circular */ }
  }
  return fallback;
}

export function Copy({ text, label = "Copy" }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button className="btn sm raised" type="button" onClick={async () => {
      try { await navigator.clipboard.writeText(text); setCopied(true); window.setTimeout(() => setCopied(false), 1500); } catch { setCopied(false); }
    }}><Icon name="copy" size={14} />{copied ? "Copied" : label}</button>
  );
}

export function Download({ text, file, label = "Download", type = "application/json" }: { text: string; file: string; label?: string; type?: string }) {
  return (
    <button className="btn sm raised" type="button" onClick={() => {
      const url = URL.createObjectURL(new Blob([text], { type }));
      const a = document.createElement("a");
      a.href = url;
      a.download = file;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    }}>{label}</button>
  );
}

const stateWords: Record<Step["state"], string> = { waiting: "Waiting", signing: "Sign in your wallet", done: "Done", error: "Stopped" };

/** Each wallet signature as it happens: waiting, signing, done, with its transaction. */
export function Steps({ steps }: { steps: Step[] }) {
  if (steps.length === 0) return null;
  return (
    <ol className="steps" aria-live="polite">
      {steps.map((s, i) => (
        <li className={s.state} key={s.id}>
          <span className="dot">{s.state === "done" ? <Icon name="check" size={14} /> : i + 1}</span>
          <span className="what">
            <b>{s.label}</b>
            <small>{stateWords[s.state]}{s.detail ? ` · ${s.detail.length > 40 ? `${s.detail.slice(0, 20)}…` : s.detail}` : ""}</small>
          </span>
        </li>
      ))}
    </ol>
  );
}

export function upsert(prev: Step[], s: Step): Step[] {
  return prev.some((p) => p.id === s.id) ? prev.map((p) => (p.id === s.id ? s : p)) : [...prev, s];
}

export function useNow(everyMs: number): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), everyMs);
    return () => window.clearInterval(t);
  }, [everyMs]);
  return now;
}

/** Names the owner gave payee addresses, kept in this browser only. */
export function payeeNames(): Record<string, string> {
  try { return JSON.parse(localStorage.getItem("lg1.payees") ?? "{}") as Record<string, string>; } catch { return {}; }
}

export function savePayeeNames(names: Record<string, string>): void {
  try { localStorage.setItem("lg1.payees", JSON.stringify({ ...payeeNames(), ...names })); } catch { /* storage blocked */ }
}
