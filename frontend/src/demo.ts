import "./globals";
import "@fontsource-variable/inter";
import "./demo.css";

import { BlockfrostProvider, KoiosProvider, type IFetcher } from "@meshsdk/core";
import {
  blockfrostThrough,
  type BudgetState,
  budgetLeft,
  contextOf,
  type DeploymentRecord,
  Drip,
  dripSummary,
  failureText,
  Fleet,
  fleetIdentity,
  fleetOf,
  floatHoldings,
  lossLimit,
  parseDeployment,
  type PendingCosign,
  periodEnd,
  ProtocolFee,
  queueRow,
  trailCsv,
  trailFileName,
  trailRows,
  Vault,
  type VaultDeployment,
  type VaultHistory,
  unitOf,
  vaultHistory,
  vestingUtxos,
} from "agentic-defi-off-chain";
import type { LiveStatus } from "agentic-defi-off-chain/live-status";

import { connectWallet, installedWallets } from "./wallet";

// The hosted live demo's page (entry.ts loads it when the dev server relays
// an owner signer): the project's one-page homepage. It opens with the idea
// and a money-flow figure, then runs the live agent's console as three steps
// - the owner funds a vault, the agent spends inside its limits, the owner
// approves anything bigger - and goes on to the fleet, how it works, what it
// does and does not do, the transaction log and the economics.
//
// Every figure on it is read, never typed in:
// - the live agent's log, parsed by the dev server (/api/live-agent/status),
//   and the co-sign queue (/api/pending), every 5 seconds;
// - the deployment record (/api/deployment): vaults, limits and the owner's
//   transactions;
// - the chain, through the dev server's relay, every 90 seconds and after
//   each owner action: the fleet's freeze, each vault's balance, budget and
//   float, the protocol fee, and the live vault's spends.
// Owner actions go to the server's owner signer (/api/owner); the page holds
// no key of any kind. Motion runs only when a reading changes: a payment or
// refill the page has not seen before moves a coin; the first reading only
// draws.

declare const __NETWORK__: "preprod" | "preview" | "mainnet";
declare const __BLOCKFROST_RELAY__: boolean;
const network = __NETWORK__;

/** Koios through the dev server's relay, as main.ts does: Koios sends no CORS header. */
function koiosThroughDevServer(koios: KoiosProvider): KoiosProvider {
  (koios as unknown as { _axiosInstance: { defaults: { baseURL: string } } })._axiosInstance.defaults.baseURL = `${location.origin}/koios/api/v1`;
  return koios;
}
// The hosted demo never holds a provider key: it reads through the server's
// Blockfrost relay when the server has one, else Koios through the server.
const provider = __BLOCKFROST_RELAY__
  ? blockfrostThrough(`${location.origin}/blockfrost`, 1)
  : koiosThroughDevServer(new KoiosProvider(network === "mainnet" ? "api" : network));
const input = { provider: provider as unknown as IFetcher & BlockfrostProvider, network };

const REPO = "https://github.com/MorganOnCode/agentic-defi";

// The AI agents a vault can serve, as plain monochrome marks for the hero's
// orbit: Simple Icons (CC0) for Claude, OpenAI, Gemini, Meta (Llama) and
// Mistral, Lobe Icons (MIT) for Grok. Each mark is its owner's trademark; the
// footer says so. [name, 24x24 path, even-odd fill]
const AGENT_MARKS: [string, string, boolean?][] = [
  ["Claude", "m4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z"],
  ["ChatGPT", "M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z"],
  ["Gemini", "M11.04 19.32Q12 21.51 12 24q0-2.49.93-4.68.96-2.19 2.58-3.81t3.81-2.55Q21.51 12 24 12q-2.49 0-4.68-.93a12.3 12.3 0 0 1-3.81-2.58 12.3 12.3 0 0 1-2.58-3.81Q12 2.49 12 0q0 2.49-.96 4.68-.93 2.19-2.55 3.81a12.3 12.3 0 0 1-3.81 2.58Q2.49 12 0 12q2.49 0 4.68.96 2.19.93 3.81 2.55t2.55 3.81"],
  ["Grok", "M9.27 15.29l7.978-5.897c.391-.29.95-.177 1.137.272.98 2.369.542 5.215-1.41 7.169-1.951 1.954-4.667 2.382-7.149 1.406l-2.711 1.257c3.889 2.661 8.611 2.003 11.562-.953 2.341-2.344 3.066-5.539 2.388-8.42l.006.007c-.983-4.232.242-5.924 2.75-9.383.06-.082.12-.164.179-.248l-3.301 3.305v-.01L9.267 15.292M7.623 16.723c-2.792-2.67-2.31-6.801.071-9.184 1.761-1.763 4.647-2.483 7.166-1.425l2.705-1.25a7.808 7.808 0 00-1.829-1A8.975 8.975 0 005.984 5.83c-2.533 2.536-3.33 6.436-1.962 9.764 1.022 2.487-.653 4.246-2.34 6.022-.599.63-1.199 1.259-1.682 1.925l7.62-6.815", true],
  ["Llama", "M6.915 4.03c-1.968 0-3.683 1.28-4.871 3.113C.704 9.208 0 11.883 0 14.449c0 .706.07 1.369.21 1.973a6.624 6.624 0 0 0 .265.86 5.297 5.297 0 0 0 .371.761c.696 1.159 1.818 1.927 3.593 1.927 1.497 0 2.633-.671 3.965-2.444.76-1.012 1.144-1.626 2.663-4.32l.756-1.339.186-.325c.061.1.121.196.183.3l2.152 3.595c.724 1.21 1.665 2.556 2.47 3.314 1.046.987 1.992 1.22 3.06 1.22 1.075 0 1.876-.355 2.455-.843a3.743 3.743 0 0 0 .81-.973c.542-.939.861-2.127.861-3.745 0-2.72-.681-5.357-2.084-7.45-1.282-1.912-2.957-2.93-4.716-2.93-1.047 0-2.088.467-3.053 1.308-.652.57-1.257 1.29-1.82 2.05-.69-.875-1.335-1.547-1.958-2.056-1.182-.966-2.315-1.303-3.454-1.303zm10.16 2.053c1.147 0 2.188.758 2.992 1.999 1.132 1.748 1.647 4.195 1.647 6.4 0 1.548-.368 2.9-1.839 2.9-.58 0-1.027-.23-1.664-1.004-.496-.601-1.343-1.878-2.832-4.358l-.617-1.028a44.908 44.908 0 0 0-1.255-1.98c.07-.109.141-.224.211-.327 1.12-1.667 2.118-2.602 3.358-2.602zm-10.201.553c1.265 0 2.058.791 2.675 1.446.307.327.737.871 1.234 1.579l-1.02 1.566c-.757 1.163-1.882 3.017-2.837 4.338-1.191 1.649-1.81 1.817-2.486 1.817-.524 0-1.038-.237-1.383-.794-.263-.426-.464-1.13-.464-2.046 0-2.221.63-4.535 1.66-6.088.454-.687.964-1.226 1.533-1.533a2.264 2.264 0 0 1 1.088-.285z"],
  ["Mistral", "M17.143 3.429v3.428h-3.429v3.429h-3.428V6.857H6.857V3.43H3.43v13.714H0v3.428h10.286v-3.428H6.857v-3.429h3.429v3.429h3.429v-3.429h3.428v3.429h-3.428v3.428H24v-3.428h-3.43V3.429z"],
];

// Two tilted rings, as Infinitary's crew orbit moves: a slow outer ring and an
// inner one turning the other way, faster. Each mark keeps upright, grows and
// brightens on the near side of its ring, and blinks now and then on its own
// beat. Transforms and opacity only, so the browser composites it.
const RINGS = [
  { cls: "r1", marks: [0, 2, 5], period: 48, reverse: false },
  { cls: "r2", marks: [1, 3, 4], period: 28, reverse: true },
];
function orbitFigure(): string {
  return `<div class="orbit" aria-hidden="true">${RINGS.map((ring) => {
    const n = ring.marks.length;
    const seats = ring.marks.map((m, k) => {
      const [, d, evenOdd] = AGENT_MARKS[m]!;
      const turn = (k + (ring.reverse ? 0.5 : 0)) / n;
      // The depth cue starts at this seat's place on its ring (see .depth in demo.css).
      const delay = -(ring.reverse ? 1 - turn : turn) * ring.period;
      const blink = 5.2 + ((m * 7) % 5) * 0.55;
      return `<div class="seat" style="--a:${(turn * 360).toFixed(1)}deg"><div class="upright"><div class="flat"><div class="depth" style="animation-delay:${delay.toFixed(2)}s"><svg class="mark" viewBox="0 0 24 24" style="animation-duration:${blink.toFixed(2)}s;animation-delay:${(-m * 1.37).toFixed(2)}s"><path d="${d}"${evenOdd ? ' fill-rule="evenodd"' : ""}/></svg></div></div></div></div>`;
    });
    return `<div class="ring ${ring.cls}${ring.reverse ? " rev" : ""}" style="--period:${ring.period}s"><div class="spin">${seats.join("")}</div></div>`;
  }).join("")}</div>`;
}
const EXPLORER_HOST = `${network === "mainnet" ? "" : `${network}.`}cardanoscan.io`;
const ADA = 1_000_000;
const toAda = (l: bigint) => Number(l) / ADA;
const fmt = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtShort = (n: number) => (Number.isInteger(n) ? n.toLocaleString("en-US") : fmt(n));
/** A quantity of a vault's budget asset: test ADA for lovelace, else token units by the asset's name. */
function amountOf(unit: string, quantity: bigint): string {
  if (unit === "lovelace") return `${fmt(toAda(quantity))} test ADA`;
  const name = unit.slice(56);
  const label = /^([0-9a-f]{2})+$/.test(name) ? new TextDecoder().decode(Uint8Array.from(name.match(/../g)!.map((b) => parseInt(b, 16)))) : "";
  return `${quantity.toLocaleString("en-US")} ${label || `${unit.slice(0, 8)}…`}`;
}
const hhmm = (t: number) => new Date(t).toISOString().slice(11, 16);
const mmss = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};
const shortHash = (h: string) => `${h.slice(0, 8)}…`;
const explorer = (hash: string) => `https://${EXPLORER_HOST}/transaction/${hash}`;
const addressUrl = (address: string) => `https://${EXPLORER_HOST}/address/${address}`;
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
const per = (interval: number) => (interval === 3_600_000 ? "hour" : interval === 86_400_000 ? "day" : `${interval / 3_600_000} h`);
const perShort = (interval: number) => (interval === 3_600_000 ? "hr" : interval === 86_400_000 ? "day" : `${interval / 3_600_000} h`);
const thisPer = (interval: number) => (interval === 3_600_000 ? "this hour" : interval === 86_400_000 ? "today" : "this period");
const day = (t: number) => new Date(t).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const capital = (s: string) => s.replace(/^./, (c) => c.toUpperCase());

/** How long ago, as the log and the fleet cards say it. */
function ago(t: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} ${m === 1 ? "min" : "mins"} ago`;
  const hr = Math.floor(m / 60);
  if (hr < 48) return `${hr} ${hr === 1 ? "hr" : "hrs"} ago`;
  return `${Math.floor(hr / 24)} days ago`;
}

function h(tag: string, attrs: Record<string, string> = {}, ...children: (Node | string)[]): HTMLElement {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  for (const c of children) el.append(c);
  return el;
}
const $ = <T extends Element = HTMLElement>(sel: string) => document.querySelector(sel) as T;
const $$ = <T extends Element = HTMLElement>(sel: string) => [...document.querySelectorAll(sel)] as T[];
/** The money-flow figure exists twice (wide and tall): a value goes to every copy. */
const setText = (sel: string, text: string) => $$(sel).forEach((el) => (el.textContent = text));
const ext = (href: string, text: string, cls = "") => h("a", { href, target: "_blank", rel: "noreferrer", ...(cls ? { class: cls } : {}) }, text);

// ---------------------------------------------------------------- state

/** A vault as the chain last showed it, in its budget asset's own units; the float is the agent key's wallet, which outlives the vault. */
type ChainVault = { open: boolean; balance: bigint; used: bigint; state: BudgetState | null; float: { budget: bigint; lovelace: bigint } | null; at: number };
type Job = {
  id?: string;
  action?: string;
  state?: string;
  log?: string[];
  error?: string;
};
type OwnerPlace = "s1" | "s3" | "stop" | "limits";
/** What a press did, kept at its control: every transaction it sent, named. */
type Receipt = { ok: boolean; text: string; hashes?: { label: string; hash: string }[]; at: number };

const S = {
  d: null as DeploymentRecord | null,
  hero: null as VaultDeployment | null,
  live: null as LiveStatus | null,
  pending: [] as { file: string; request: PendingCosign }[],
  frozen: null as boolean | null,
  vaults: new Map<string, ChainVault>(),
  wallet: null as { ada: number; at: number } | null,
  feeFloor: null as number | null,
  feeRate: null as number | null,
  history: null as VaultHistory | null,
  /** The owner signer answers and acts on this page's deployment. */
  signer: false,
  signerWhy: "",
  job: null as (Job & { place: OwnerPlace; kind: string; path?: string }) | null,
  /** An owner action whose outcome the page could not read: owner controls stay off. */
  unresolved: null as string | null,
  /** Why the fleet's record cannot be read now; empty once it reads again. */
  dataError: "",
  /** The request id of the press this tab is following, whose kept record it clears once settled. */
  pressId: null as string | null,
  /** Hashes already drawn, so each payment or refill moves a coin once. */
  seen: new Set<string>(),
  /** Spends the hero's history has read; a refill it has not read asks for a new reading. */
  seenHistory: new Set<string>(),
  firstLive: true,
  liveError: false,
  /** The last queue read failed: the requests shown are from the reading before. */
  pendingError: false,
  /** The one vault the signer's "Add 50 test ADA" funds. */
  depositVault: null as string | null,
  /** The last finished action at each control, kept until the next press there. */
  receipts: {} as Partial<Record<OwnerPlace, Receipt>>,
  /** Requests the owner co-signed or declined: a queue read begun before that does not offer them again. */
  consumed: new Set<string>(),
  /** When a confirmed freeze or unfreeze set `frozen`: a fleet read begun earlier does not undo it. */
  fleetSettledAt: 0,
  /** The request a decline is under way for: its controls stay off until it answers. */
  declining: null as string | null,
  /** Requests declined from this page: a decline leaves no record on chain. */
  declined: [] as { vault: string; at: number }[],
  /**
   * A limits change that is on chain but missing from the server's record,
   * as the owner signer keeps it for every page: the record's budget and
   * approval amount are the old ones, so the page shows no budget and offers
   * nothing that relies on it (funding, approving, another change) until the
   * record holds this hash. Freeze and decline stay on, as neither relies on
   * the limits.
   */
  limitsStale: null as { vault: string; hash: string } | null,
  /** When this page itself last set `limitsStale`: a signer read begun earlier does not undo it. */
  limitsStaleAt: 0,
  /** A request the owner signer reports co-signed on chain while its queue file stays. */
  cosignOnChain: null as string | null,
};

// ---------------------------------------------------------------- skeleton

const NAV: [string, string][] = [
  ["#demo", "Live Demo"],
  ["#how", "How It Works"],
  ["#security", "Security"],
  ["#ledger", "On-Chain Ledger"],
  ["#economics", "Token Economics"],
  ["#mcp", "MCP Tools"],
];

// The devnet integration test (off-chain/test/vault.integration.test.ts)
// signs and sends each of these; the node refused every one for a failing script.
const ATTACKS = [
  "Over budget",
  "Backdated period",
  "Expired key",
  "Wrong key",
  "Frozen fleet",
  "Missing co-sign",
  "Non-budget asset",
  "Fee underpaid",
  "Fee to wrong address",
  "One fee for two vaults",
  "Fee above ceiling",
  "Fee change before delay",
];

/** The wide figure (desktop) and the tall one (phone) draw the same money flow. */
function flowFigure(): string {
  const coin = (x: number, y: number) => `<g class="ico-coin" transform="translate(${x} ${y})"><circle r="9"/><circle r="5.5" class="in"/></g>`;
  const box = (x: number, y: number, w: number, hgt: number, title: string, valueCls: string, value: string, titleCls = "") =>
    `<g class="fbox"><rect x="${x}" y="${y}" width="${w}" height="${hgt}" rx="6"/><text x="${x + w / 2}" y="${y + hgt / 2 - 4}" class="t ${titleCls}">${title}</text><text x="${x + w / 2}" y="${y + hgt / 2 + 13}" class="v ${valueCls}">${value}</text></g>`;
  const gate = (x: number, y: number) => `<g class="gate" transform="translate(${x} ${y})">
      <rect x="-26" y="-30" width="7" height="58" rx="2"/><rect x="19" y="-38" width="7" height="66" rx="2"/>
      <path d="M-22 -14 L22 -24" class="arm"/><path d="M-22 -4 L22 -14" class="arm"/>
      <path d="M0 6 v12 m-5 -5 l5 5 l5 -5" class="down"/></g>`;
  const wide = `
<svg class="flowfig wide" viewBox="0 14 860 184" role="img" aria-labelledby="flow-h">
  <defs><marker id="ah" viewBox="0 0 10 10" refX="9" refY="5" markerUnits="userSpaceOnUse" markerWidth="9" markerHeight="9" orient="auto-start-reverse"><path d="M0 1 L9 5 L0 9" class="ahead"/></marker></defs>
  ${box(20, 70, 104, 54, "Owner", "", "(demo key)")}
  <path d="M126 97 H210" class="edge" marker-end="url(#ah)"/><text x="168" y="86" class="lbl">Fund deposit</text>
  ${box(214, 70, 134, 54, "Vault:", "f-vault", "–", "f-vault-t")}
  <path d="M350 97 H378" class="edge dash"/>
  ${gate(410, 92)}
  <text x="410" y="146" class="t">Limits Gate</text>
  <text x="410" y="161" class="lbl f-gate1"></text><text x="410" y="174" class="lbl f-gate2"></text>
  <path d="M442 97 H498" class="edge dash" marker-end="url(#ah)"/>
  ${coin(468, 97)}
  ${box(502, 70, 136, 54, "Agent Wallet (Float):", "f-wallet", "–")}
  <path d="M640 92 C 676 92, 682 50, 722 50" class="edge thick" marker-end="url(#ah)"/>
  ${coin(683, 66)}<text x="682" y="32" class="lbl f-price"></text>
  ${box(726, 24, 118, 54, "Data Seller", "", "(HTTP 402 API)")}
  <path d="M452 112 C 470 160, 520 168, 600 168 S 700 156, 722 150" class="edge dash" marker-end="url(#ah)"/>
  ${coin(600, 168)}<text x="600" y="190" class="lbl f-fee"></text>
  ${box(726, 124, 118, 46, "Protocol Treasury", "", "fee per refill")}
  <g class="mcoins"></g>
</svg>`;
  const tall = `
<svg class="flowfig tall" viewBox="0 0 340 500" role="img" aria-labelledby="flow-h">
  <defs><marker id="ah2" viewBox="0 0 10 10" refX="9" refY="5" markerUnits="userSpaceOnUse" markerWidth="9" markerHeight="9" orient="auto-start-reverse"><path d="M0 1 L9 5 L0 9" class="ahead"/></marker></defs>
  ${box(100, 6, 140, 52, "Owner", "", "(demo key)")}
  <path d="M170 60 V100" class="edge" marker-end="url(#ah2)"/><text x="182" y="84" class="lbl" text-anchor="start">Fund deposit</text>
  ${box(90, 104, 160, 54, "Vault:", "f-vault", "–", "f-vault-t")}
  <path d="M170 160 V180" class="edge dash"/>
  ${gate(170, 210)}
  <text x="206" y="196" class="t" text-anchor="start">Limits Gate</text>
  <text x="206" y="211" class="lbl" text-anchor="start">agent_rule:</text>
  <text x="206" y="224" class="lbl f-gate1t" text-anchor="start"></text><text x="206" y="237" class="lbl f-gate2t" text-anchor="start"></text>
  <path d="M170 244 V296" class="edge dash" marker-end="url(#ah2)"/>
  ${coin(170, 268)}
  ${box(90, 300, 160, 54, "Agent Wallet (Float):", "f-wallet", "–")}
  <path d="M150 356 C 150 392, 90 392, 90 422" class="edge thick" marker-end="url(#ah2)"/>
  ${coin(119, 388)}<text x="60" y="384" class="lbl f-price" text-anchor="middle"></text>
  ${box(14, 426, 148, 54, "Data Seller", "", "(HTTP 402 API)")}
  <path d="M190 246 C 300 262, 306 390, 254 422" class="edge dash" marker-end="url(#ah2)"/>
  ${coin(293, 330)}<text x="292" y="364" class="lbl f-fee" text-anchor="middle"></text>
  ${box(178, 426, 148, 54, "Protocol Treasury", "", "fee per refill")}
  <g class="mcoins"></g>
</svg>`;
  return wide + tall;
}

/** Waypoints a moving coin follows in each figure, in that figure's own units. */
const ROUTES: Record<"wide" | "tall", Record<"deposit" | "refill" | "pay" | "fee", [number, number][]>> = {
  wide: {
    deposit: [[72, 97], [168, 97], [280, 97]],
    refill: [[280, 97], [410, 97], [468, 97], [570, 97]],
    pay: [[570, 97], [660, 84], [690, 58], [785, 51]],
    fee: [[410, 104], [470, 150], [600, 168], [700, 158], [785, 147]],
  },
  tall: {
    deposit: [[170, 32], [170, 80], [170, 131]],
    refill: [[170, 131], [170, 210], [170, 268], [170, 327]],
    pay: [[170, 327], [140, 384], [100, 410], [88, 453]],
    fee: [[170, 230], [270, 262], [293, 330], [252, 453]],
  },
};

function skeleton(): void {
  const nav = NAV.map(([href, text]) => `<a href="${href}">${text}</a>`).join("") + `<a href="${REPO}#readme" target="_blank" rel="noreferrer">Docs</a>`;
  const attacks = ATTACKS.map((a) => `<span class="tag">${a}</span>`).join("");
  const net = `${network[0]!.toUpperCase()}${network.slice(1)}`;
  $("#app").outerHTML = `
<header class="site">
  <div class="wrap bar">
    <div class="brand">
      <a class="name" href="#top">devex-hackathon</a>
      <span class="netbadge">${network.toUpperCase()} TESTNET</span>
    </div>
    <nav class="nav" aria-label="Sections">${nav}</nav>
    <div class="tools">
      <label class="theme"><span>Light</span><input type="checkbox" role="switch" id="theme" aria-label="Dark theme"><i aria-hidden="true"></i><span>Dark</span></label>
      <a class="gh" href="${REPO}" target="_blank" rel="noreferrer"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"/></svg>GitHub</a>
      <div class="cta">
        <a class="btn primary sm" id="open-explorer" target="_blank" rel="noreferrer" href="https://${EXPLORER_HOST}">Open ${net} Explorer</a>
        <span class="entry">Cardano Hackathon Entry</span>
      </div>
    </div>
  </div>
</header>

<main class="wrap" id="top">
  <section class="hero">
    ${orbitFigure()}
    <span class="eyebrow">CARDANO ${network.toUpperCase()} TESTNET · AN AGENT WALLET WITH ON-CHAIN LIMITS</span>
    <h1>Give the agent a budget, <br>not the treasury.</h1>
    <p>Each AI agent gets a vault on Cardano with a budget, an approval limit and an off switch that the chain enforces, so a stolen agent key can take only so much.</p>
    <div class="ctas">
      <a class="btn primary lg" href="#demo">Watch the demo <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3v10M4 9l4 4 4-4"/></svg></a>
      <a class="btn outline lg" id="see-chain" target="_blank" rel="noreferrer" href="https://${EXPLORER_HOST}">See it on chain <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 11l6-6M6 5h5v5"/></svg></a>
    </div>
  </section>

  <section class="sec" aria-labelledby="flow-h">
    <h2 id="flow-h">Live Money-Flow Visualization Figure</h2>
    <div class="flowrow">
      <figure class="card flowcard">${flowFigure()}</figure>
      <aside class="card loss" aria-labelledby="loss-h">
        <span class="pilltag">Enforced by the agent_rule script</span>
        <div class="lossnum" id="loss-num">–</div>
        <h3 id="loss-h">Maximum loss limit for <span class="hero-name">the live agent</span></h3>
        <p id="loss-say">Reading the vault…</p>
        <p class="sub" id="loss-cap"></p>
      </aside>
    </div>
  </section>

  <div class="strip" role="status">
    <span><i class="dot ok"></i>Running on Cardano ${network}</span><span class="sep">·</span>
    <span id="st-agents">Reading the agents…</span><span class="sep">·</span>
    <span><i class="dot" id="st-live-dot"></i><span id="st-live">Reading the live agent…</span></span><span class="sep">·</span>
    <span>Every transaction links to <a href="https://${EXPLORER_HOST}" target="_blank" rel="noreferrer">${EXPLORER_HOST}</a></span>
  </div>

  <section class="sec" aria-labelledby="problem-h">
    <h2 id="problem-h">The Problem: How AI Agents Pay Today</h2>
    <div class="grid4">
      <article class="card prob">
        <svg class="pico" viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 018 0v3"/><circle cx="12" cy="15.5" r="1.4"/></svg>
        <h3>Native Multisig</h3>
        <p>Safe, but paralyzed. A human signs every single payment, so the agent cannot run on its own.</p>
      </article>
      <article class="card prob">
        <svg class="pico" viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8" r="4"/><path d="M3 21c0-4 3-6 6-6"/><path d="M14 21l4-8 4 8z"/><path d="M18 16v2"/></svg>
        <h3>Hot Wallet Refilled by Hand</h3>
        <p>Autonomous, but unsafe. The agent holds the private key directly, and whoever takes the key takes the whole balance.</p>
      </article>
      <article class="card prob">
        <svg class="pico" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 10l8-6 8 6"/><rect x="5" y="10" width="14" height="10" rx="1.5"/><path d="M9 14h6M9 17h6"/></svg>
        <h3>Custodial Service</h3>
        <p>Limits off-chain. A service applies the limits and holds a key, so you take on its custody and counterparty risk.</p>
      </article>
      <figure class="card quote">
        <svg class="qico" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 18v-5c0-4 2-6.5 5.5-7.5l.8 1.6C8 8 7.2 9.6 7.1 11.5H10V18zm9 0v-5c0-4 2-6.5 5.5-7.5l.8 1.6C17 8 16.2 9.6 16.1 11.5H19V18z"/></svg>
        <blockquote>an agentic wallet with policy-bounded keys ... were not identified</blockquote>
        <figcaption>AlphaGrowth Cardano DeFi Ecosystem Audit, Section 2.20, page 21</figcaption>
      </figure>
    </div>
  </section>

  <section class="sec" id="demo" aria-labelledby="demo-h">
    <div class="sechead">
      <h2 id="demo-h">Interactive Demo: <span class="hero-name">the live agent</span> Live Console</h2>
      <div class="jump">
        <span class="jl">Jump to:</span>
        <button type="button" class="chip" data-jump="#track" id="j-pay"><i class="dot"></i>Active Payment</button>
        <button type="button" class="chip" data-jump="#step3" id="j-wait"><i class="dot"></i>Waiting for Approval</button>
        <button type="button" class="chip" data-jump="#budget" id="j-held"><i class="dot"></i>Limit Held (Over Budget)</button>
        <button type="button" class="chip danger" id="btn-freeze">Freeze All Agents</button>
      </div>
    </div>
    <div class="notice" id="data-error" role="status" hidden></div>
    <div class="notice" id="notice" role="alert" hidden></div>
    <div id="stop-job"></div>

    <div class="grid3 steps">
      <article class="card step" id="step1">
        <div class="shead"><h3><span class="n">01</span> You fund</h3><span class="badge" id="s1-badge"></span></div>
        <p class="muted"><span class="hero-name">the agent</span>'s vault</p>
        <div class="big" id="s1-big">–</div>
        <div class="act" id="s1-act"></div>
      </article>
      <article class="card step" id="step2">
        <div class="shead"><h3><span class="n">02</span> The agent spends</h3><span class="badge" id="s2-badge"></span></div>
        <p id="s2-say"></p>
        <p id="s2-now" class="now">Reading the agent…</p>
      </article>
      <article class="card step" id="step3">
        <div class="shead"><h3><span class="n">03</span> You approve</h3><span class="badge" id="s3-badge"></span></div>
        <p id="s3-say"></p>
        <p class="warnline" id="s3-warn" hidden></p>
        <div class="act" id="s3-act"></div>
      </article>
    </div>

    <div class="card fstrip" id="fstrip" aria-label="Where the money goes">
      <div class="fn" id="n-owner"><b>Owner</b></div>
      <div class="fa"><span>Deposit</span></div>
      <div class="fn" id="n-vault"><b>Vault</b><small id="sv-vault">–</small></div>
      <div class="fa"></div>
      <div class="fn" id="n-gate"><b>Limits Gate</b><small id="sv-gate">–</small></div>
      <div class="fa"></div>
      <div class="fn" id="n-wallet"><b>Agent Float</b><small id="sv-wallet">–</small></div>
      <div class="fa"></div>
      <div class="fn" id="n-seller"><b>Data Seller</b><small id="sv-price">–</small></div>
      <div class="fsep" aria-hidden="true"></div>
      <div class="fn" id="n-fee"><b>Protocol Treasury</b><small id="sv-fee">–</small></div>
      <div class="coins" id="coins"></div>
    </div>

    <div class="card budget" id="budget">
      <div class="brow">
        <b id="b-line">Budget: reading…</b>
        <span class="muted" id="b-reset"></span>
      </div>
      <div class="bbar" id="bbar" role="meter" aria-label="Budget used this period" aria-valuemin="0"><i id="bfill"></i></div>
      <div class="track" id="track">
        <b>Transaction Track:</b>
        <span id="tr-stages"></span>
        <span id="tr-hash"></span>
        <span class="spacer"></span>
        <span id="tr-link"></span>
      </div>
    </div>

    <details class="card tools-more">
      <summary>More owner tools: limits, fees, raw log, spending trail, drips, wallet check</summary>
      <div class="moregrid">
        <details class="more"><summary>Fees the protocol earned</summary><div class="in kv" id="m-fees"></div></details>
        <details class="more"><summary id="m-limits-h">Change the agent's limits</summary><div class="in" id="m-limits"></div></details>
        <details class="more" id="m-log-d"><summary>The agent's raw log</summary><div class="in"><pre id="rawlog">Opening…</pre></div></details>
        <details class="more"><summary>Download the spending trail</summary><div class="in" id="m-trail">Reading the vault's history…</div></details>
        <details class="more" id="m-drip-d"><summary>Vesting drips into the vaults</summary><div class="in" id="m-drip">Opens a read of the vesting locks.</div></details>
        <details class="more"><summary>Check my wallet</summary><div class="in" id="m-wallet"></div></details>
      </div>
    </details>
  </section>

  <section class="sec" aria-labelledby="fleet-h">
    <h2 id="fleet-h">Your Agents: Fleet Status</h2>
    <div class="grid3" id="fleet"><p class="muted">Reading the fleet…</p></div>
  </section>

  <section class="sec" id="how" aria-labelledby="how-h">
    <h2 id="how-h">How It Works: On-Chain Rules &amp; Off-Chain Tools</h2>
    <div class="how">
      <div class="card hcol">
        <h3>Keys</h3>
        <div class="hb">Owner (admin key)</div><div class="hb">AI Agent (vault key)</div><div class="hb">Protocol (fee key)</div>
      </div>
      <div class="harrow" aria-hidden="true"></div>
      <div class="card hcol">
        <h3>Off-Chain Tools</h3>
        <div class="hb">Treasury Console</div><div class="hb">CLI</div><div class="hb">MCP Server</div>
      </div>
      <div class="harrow" aria-hidden="true"></div>
      <div class="card hchain">
        <h3>Cardano ${net}: ContractsLibrary Smart Wallet (Unmodified)</h3>
        <div class="hr"><span><code>agent_rule</code> withdraw script:</span><small>key &amp; expiry · budget per period · owner co-sign · protocol fee</small></div>
        <div class="hr"><code>full_recipient_allow_list</code><small>float, treasury and approved sellers only</small></div>
        <div class="hr"><span><code>fee_cap</code> <span id="how-feecap"></span></span></div>
        <div class="hr"><span><b>M-of-N floor reads Fleet Settings</b> (freeze switch)</span></div>
      </div>
      <div class="hfork" aria-hidden="true"><svg viewBox="0 0 40 120" preserveAspectRatio="none"><path d="M0 60 H14 C 20 60, 20 30, 26 30 H38 M14 60 C 20 60, 20 90, 26 90 H38"/><path d="M33 25 L38 30 L33 35 M33 85 L38 90 L33 95" class="tip"/></svg></div>
      <div class="hends">
        <div class="hpath">
          <div class="card hbox"><b>Agent Float</b><small id="how-float">–</small></div>
          <div class="harrow" aria-hidden="true"></div>
          <div class="card hbox"><b>Data Seller</b><small id="how-price">–</small></div>
        </div>
        <div class="hpath">
          <div class="card hbox"><b>Protocol Treasury</b><small id="how-fee">–</small></div>
          <small class="hnote">paid from the vault with each refill</small>
        </div>
      </div>
    </div>
  </section>

  <section class="sec" id="security" aria-labelledby="sec-h">
    <h2 id="sec-h">Security, Stated Plainly: What It Does &amp; Does Not Do</h2>
    <div class="card sectable">
      <div class="scol">
        <h3>IT DOES</h3>
        <ul>
          <li>Caps a hijacked agent key at its float plus the budget each period, until the key expires or the owner freezes the fleet</li>
          <li>Enforces the limits on chain, in the vault's own scripts, whoever holds the keys</li>
          <li>Lets the owner always close a vault and take 100% of its funds back</li>
          <li>Restricts every spend from the vault to allow-listed recipients</li>
        </ul>
      </div>
      <div class="scol">
        <h3>IT DOES NOT</h3>
        <ul>
          <li>Check each payment from the float on chain (the float is an ordinary key-held address)</li>
          <li>Protect a compromised owner key; in this demo the owner and agent keys sit on its server, which signs for the buttons</li>
          <li>Claim to be audited (not audited; experimental preprod preview)</li>
        </ul>
      </div>
      <div class="attacks"><b>Devnet Attack Tests (All Rejected On-Chain):</b> ${attacks}</div>
    </div>
  </section>

  <section class="sec" id="ledger" aria-labelledby="ledger-h">
    <h2 id="ledger-h">Live on ${net} Test Network: Transaction Log</h2>
    <ol class="txlog" id="txlog"><li class="muted">Reading the record…</li></ol>
  </section>

  <section class="sec" id="economics" aria-labelledby="econ-h">
    <h2 id="econ-h" class="caps">Protocol Economics &amp; MCP Tools</h2>
    <div class="grid3">
      <article class="card econ"><h3>Protocol Fee Rule</h3><p id="econ-fee">Reading the fee on chain…</p></article>
      <article class="card econ"><h3>Hosted Console (Proposed)</h3><p>A $49 a month hosted console per fleet is proposed in the pitch. It is not built, and nothing is charged.</p></article>
      <article class="card econ" id="mcp"><h3>Model Context Protocol (MCP)</h3><p>Built-in tools for the agent: <code>vault_budget</code>, <code>vault_refill</code>, <code>vault_pay</code>, <code>vault_pending</code>.</p></article>
    </div>
  </section>
</main>

<footer class="site">
  <div class="wrap">
    <div class="stack"><span class="tag">cardano-init</span><span class="tag">ContractsLibrary v0.2.0</span><span class="tag">Aiken</span><span class="tag">MeshJS</span><span class="tag">Yaci DevKit</span></div>
    <hr>
    <nav class="links" aria-label="Project links">
      <a href="${REPO}" target="_blank" rel="noreferrer">GitHub Repository</a><span>·</span>
      <a href="${REPO}#readme" target="_blank" rel="noreferrer">Documentation</a><span>·</span>
      <a href="${REPO}/blob/main/pitch/pitch.pdf" target="_blank" rel="noreferrer">Pitch Deck PDF</a><span>·</span>
      <a href="${REPO}/blob/main/spec/agent-vault.md" target="_blank" rel="noreferrer">Smart Contract Spec</a>
    </nav>
    <p class="fine">devex-hackathon is a working name. ${net} test network only; test ADA has no value. Not audited.<br>Built by Morgan as a Cardano hackathon entry, 2026.</p>
    <p class="fine marks-credit">The marks orbiting the headline stand for AI agents a vault can serve: Claude, ChatGPT, Gemini, Grok, Llama and Mistral are trademarks of their owners, shown without endorsement.</p>
  </div>
</footer>

<dialog id="dlg-freeze" aria-labelledby="dlg-h">
  <h2 id="dlg-h">Freeze all agents?</h2>
  <p>Every agent stops taking money from its vault until you unfreeze. Money already in an agent's float stays spendable.</p>
  <p>It takes two transactions on chain: a proposal, then the change after the fleet's waiting time. Allow a few minutes.</p>
  <p id="dlg-waiting" hidden>A refill request is waiting for you: after a freeze it can no longer be signed, and the agent asks again later.</p>
  <div class="row"><button class="btn" type="button" id="dlg-cancel">Cancel</button><button class="btn danger" type="button" id="dlg-ok">Freeze all agents</button></div>
</dialog>`;
}

// ---------------------------------------------------------------- theme

/** Light or dark: the system's choice until the switch is used, then the viewer's, kept in this browser. */
function theme(): void {
  const box = $<HTMLInputElement>("#theme");
  let saved: string | null = null;
  try {
    saved = localStorage.getItem("devex-theme");
  } catch {
    saved = null;
  }
  const apply = (t: string | null) => {
    if (t === "light" || t === "dark") document.documentElement.dataset.theme = t;
    else delete document.documentElement.dataset.theme;
    box.checked = t === "dark" || (t === null && matchMedia("(prefers-color-scheme: dark)").matches);
  };
  apply(saved);
  box.addEventListener("change", () => {
    const t = box.checked ? "dark" : "light";
    apply(t);
    try {
      localStorage.setItem("devex-theme", t);
    } catch {
      // Storage off: the choice lasts for this visit.
    }
  });
}

// ---------------------------------------------------------------- owner actions

/** Owner actions go to the server's signer only, and only while it acts on this page's deployment. */
function ownerOff(): string {
  if (S.unresolved) return `Owner actions are off until the outcome of ${S.unresolved} is known.`;
  if (S.dataError || !S.hero) return "Owner actions are off until the page can read this server's live agent and its record.";
  if (S.declining) return "Declining the waiting request…";
  if (!S.signer) return S.signerWhy || "Reaching the owner signer…";
  return "";
}

async function readSigner(d: DeploymentRecord): Promise<void> {
  type Unreconciled = { kind: "limits" | "cosign"; vault: string | null; hash: string };
  let info: { connection?: string; fleet?: string | null; depositVault?: string | null; unreconciled?: Unreconciled | null } | null = null;
  const asked = Date.now();
  try {
    const res = await fetch("/api/owner/info");
    info = res.ok && (res.headers.get("content-type") ?? "").includes("json") ? await res.json() : null;
  } catch {
    info = null;
  }
  S.signer = Boolean(info?.fleet && info.fleet === fleetIdentity(d) && info.connection?.startsWith(`${network} via `));
  S.depositVault = S.signer ? (info?.depositVault ?? null) : null;
  // The signer's word on a confirmed step its files missed holds for every
  // page and survives a reload; without the signer, the last word stands.
  const open = S.signer ? (info?.unreconciled ?? null) : undefined;
  if (open !== undefined && asked >= S.limitsStaleAt) S.limitsStale = open?.kind === "limits" && open.vault ? { vault: open.vault, hash: open.hash } : null;
  if (open !== undefined) S.cosignOnChain = open?.kind === "cosign" ? open.hash : null;
  if (open?.kind === "cosign") {
    S.consumed.add(open.hash);
    S.pending = S.pending.filter((p) => p.file !== open.hash);
  }
  S.signerWhy = S.signer
    ? ""
    : info
      ? "This server's owner signer acts on another deployment or network than this page shows, so owner actions are off."
      : "This server's owner signer is not answering, so owner actions are off until it does.";
}

const randomId = () => [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, "0")).join("");

// Each press, kept in this browser before it is sent, under its own request
// id: a reload finds it again instead of losing an action whose outcome is not
// known yet, and a press from another tab is never overwritten or cleared by
// this one.
type Pressed = { requestId: string; kind: string; place: OwnerPlace; path: string };
const PRESSED = "devex-demo-owner-press";
const pressKey = (id: string) => `${PRESSED}:${id}`;
/** False when this browser cannot keep the press: it is then not sent. */
function remember(p: Pressed): boolean {
  try {
    localStorage.setItem(pressKey(p.requestId), JSON.stringify(p));
    S.pressId = p.requestId;
    return true;
  } catch {
    return false;
  }
}
/** The press this tab follows is settled: only its own record goes. */
function forget(): void {
  const id = S.pressId;
  S.pressId = null;
  if (!id) return;
  try {
    localStorage.removeItem(pressKey(id));
    // A record kept under the single key earlier versions of the page used.
    if ((JSON.parse(localStorage.getItem(PRESSED) ?? "null") as Pressed | null)?.requestId === id) localStorage.removeItem(PRESSED);
  } catch {
    // Storage went away: nothing is left to clear.
  }
}
/** Every press kept in this browser whose outcome no tab has settled yet. */
function remembered(): Pressed[] {
  const out: Pressed[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key !== PRESSED && !key?.startsWith(`${PRESSED}:`)) continue;
      try {
        const p = JSON.parse(localStorage.getItem(key) ?? "null") as Pressed | null;
        if (p && /^[0-9a-f]{16}$/.test(p.requestId) && !out.some((x) => x.requestId === p.requestId)) out.push(p);
      } catch {
        // An unreadable record is not a press.
      }
    }
  } catch {
    // No storage: no press could have been sent from this browser.
  }
  return out;
}

const DONE_TEXT: Record<string, string> = {
  deposit: "Added 50 test ADA to the vault",
  approve: "Approved and signed: the refill is on chain",
  freeze: "Froze all agents",
  unfreeze: "Unfroze all agents",
  limits: "Changed the limits",
};

/**
 * Start one owner action and follow it to its end. A request whose answer
 * was lost, or a job whose status stops answering, is never sent again: the
 * owner controls stay off until the server's record or the operator's own
 * check of the chain settles it.
 */
async function runOwner(place: OwnerPlace, kind: string, path: string, body?: unknown): Promise<void> {
  if (S.job || ownerOff()) return;
  const requestId = randomId();
  if (!remember({ requestId, kind, place, path })) {
    // Without it a reload could not find this press again, and an unknown
    // outcome could be pressed a second time.
    S.receipts[place] = { ok: false, text: "Not started: this browser cannot store a record of the press (site storage is off), so it is not sent", at: Date.now() };
    draw();
    return;
  }
  S.job = { place, kind, path, state: "starting", log: [] };
  S.receipts[place] = undefined;
  draw();
  let res: Response;
  let job: Job;
  try {
    res = await fetch(`/api/owner${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-owner-request": requestId },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    job = await res.json();
  } catch {
    return recoverRequest({ requestId, kind, place, path });
  }
  if (res.status >= 400 && res.status < 500 && job.error) {
    // Refused before anything ran: nothing to reconcile.
    forget();
    S.job = null;
    S.receipts[place] = { ok: false, text: `Not started: ${job.error}.`, at: Date.now() };
    draw();
    return;
  }
  if (!res.ok || !job.id) return recoverRequest({ requestId, kind, place, path });
  await followJob({ ...job, place, kind, path });
}

type PageJob = Job & { place: OwnerPlace; kind: string; path?: string };
async function followJob(job: PageJob): Promise<void> {
  let done = job;
  S.job = done;
  draw();
  while (done.state === "running") {
    await new Promise((r) => setTimeout(r, 3000));
    try {
      const res = await fetch(`/api/owner/jobs/${job.id}`);
      if (res.status === 404) return lockUnknown(`"${job.action}"`, true, () => void followJob(job));
      if (!res.ok) throw new Error(`status ${res.status}`);
      done = { ...(await res.json()), place: job.place, kind: job.kind, path: job.path };
      S.job = done;
      draw();
    } catch {
      return lockUnknown(`"${job.action}"`, false, () => void followJob(job));
    }
  }
  const hashes = txHashes(done.log ?? [], job.kind);
  const failure = (done.log ?? []).find((l) => l.startsWith("failed: "))?.slice(8) ?? "";
  // The track steps through every stage the job reached before its receipt replaces it.
  S.job = done;
  await trackSettled(done);
  S.job = null;
  if (done.state === "done") {
    forget();
    S.unresolved = null;
    settled(job.kind, job.path);
    S.receipts[job.place] = { ok: true, text: DONE_TEXT[job.kind] ?? "Done", hashes, at: Date.now() };
    ownerLanded(done, hashes);
  } else if (chainDone(job.kind, hashes)) {
    // Every transaction the action needed is on chain; only the server's own
    // bookkeeping after it failed. Nothing is left to sign, so owner actions
    // come back, but the receipt says what failed instead of claiming success.
    forget();
    S.unresolved = null;
    settled(job.kind, job.path);
    S.receipts[job.place] = { ok: false, text: `${DONE_TEXT[job.kind] ?? "Done"}: on chain, but the server's own records were not all updated afterwards`, hashes, at: Date.now() };
    const changed = hashes.filter((x) => x.onChain).at(-1);
    if (job.kind === "limits" && changed && S.hero) {
      S.limitsStale = { vault: S.hero.name, hash: changed.hash };
      S.limitsStaleAt = Date.now();
    }
    ownerLanded(done, hashes);
  } else if (failure.startsWith("refused before signing")) {
    forget();
    S.unresolved = null;
    S.receipts[job.place] = { ok: false, text: `Not signed: ${failure.replace(/^refused before signing: /, "")}.`, at: Date.now() };
  } else {
    // It may have sent a transaction: owner actions stay off until the
    // operator has checked the chain, never offering another signature first.
    S.receipts[job.place] = { ok: false, text: `Stopped: ${failure || "no reason given"}.`, hashes, at: Date.now() };
    lockUnknown(`"${done.action}"`, true, () => void followJob(done), failure);
    return;
  }
  resumeRecovery();
  draw();
  void refreshAfterOwner();
}

/**
 * What a confirmed owner action has changed, applied before its controls are
 * drawn again: a co-signed request is no longer waiting, and an applied
 * freeze or unfreeze is the fleet's state. The next reads confirm it.
 */
function settled(kind: string, path: string | undefined): void {
  const cosigned = /^\/cosign\/([0-9a-f]{64})$/.exec(path ?? "")?.[1];
  if (kind === "approve" && cosigned) {
    S.consumed.add(cosigned);
    S.pending = S.pending.filter((p) => p.file !== cosigned);
  }
  if (kind === "freeze" || kind === "unfreeze") {
    S.frozen = kind === "freeze";
    S.fleetSettledAt = Date.now();
  }
}

// Presses kept from before this page loaded, followed one at a time and
// never resent. The head stays first until its outcome is known; owner
// actions come back only once every one is settled.
let recovering: Pressed[] = [];
let draining = false;

async function drainRecovered(): Promise<void> {
  draining = true;
  try {
    while (recovering.length) {
      const p = recovering[0]!;
      S.unresolved = `the "${p.kind}" press from before this page loaded`;
      $("#notice").textContent = `Finding what happened to ${S.unresolved}; owner actions are off until then.`;
      $("#notice").hidden = false;
      await recoverRequest(p);
      // Unknown: its Check again, or the operator's own check of the chain, resumes the rest.
      if (S.unresolved) return;
      recovering.shift();
    }
  } finally {
    draining = false;
  }
}

/** The head press settled outside the loop: follow the ones after it. */
function resumeRecovery(): void {
  if (draining || !recovering.length) return;
  recovering.shift();
  void drainRecovered();
}

async function recoverRequest(p: Pressed): Promise<void> {
  S.pressId = p.requestId;
  try {
    const res = await fetch(`/api/owner/requests/${p.requestId}`);
    if (res.status === 404) return lockUnknown(`the "${p.kind}" press`, true, () => void recoverRequest(p));
    if (!res.ok) throw new Error(`status ${res.status}`);
    return await followJob({ ...(await res.json()), place: p.place, kind: p.kind, path: p.path });
  } catch {
    lockUnknown(`the "${p.kind}" press`, false, () => void recoverRequest(p));
  }
}

/**
 * Turn owner actions off and say what is known. `missing` (no record, or a
 * failure after which a transaction may be on chain) offers the operator's
 * own check of the chain as the only way out.
 */
function lockUnknown(what: string, missing: boolean, retry: () => void, failure = ""): void {
  S.job = null;
  S.unresolved = what;
  const box = $("#notice");
  const again = h("button", { class: "btn", type: "button" }, "Check again");
  again.addEventListener("click", () => {
    box.replaceChildren("Checking its status…");
    retry();
  });
  const parts: (Node | string)[] = [
    failure
      ? `${what} stopped: ${failure}. `
      : missing
        ? `The server keeps no record of ${what}; it may have restarted, so whether it ran is unknown. Check the vault and the fleet on chain before pressing again. `
        : `The status of ${what} could not be read; it may still finish. Do not start it again. `,
  ];
  if (!failure) parts.push(again);
  if (missing) {
    const ok = h("button", { class: "btn quiet", type: "button" }, "I checked the chain: turn owner actions back on");
    ok.addEventListener("click", () => {
      forget();
      S.unresolved = null;
      box.hidden = true;
      resumeRecovery();
      draw();
      void refreshAfterOwner();
    });
    parts.push(" ", ok);
  }
  box.replaceChildren(...parts);
  box.hidden = false;
  draw();
}

/**
 * Every transaction a job's receipt names, in the order first seen, with the
 * last thing known of it: confirmed on chain, sent and not confirmed, or
 * signed with its submission unverified (the signer submits right after
 * signing, so a signed transaction may be on chain). A freeze's transactions
 * are its proposal, before the wait, and its change, after it. A partial job
 * so names the transaction to check on chain before acting again.
 */
function txHashes(log: string[], kind: string): { label: string; hash: string; onChain: boolean }[] {
  const twoStep = kind === "freeze" || kind === "unfreeze";
  const txs = new Map<string, { status: "signed" | "sent" | "confirmed"; what: string }>();
  let waited = false;
  for (const l of log) {
    if (l.startsWith("waiting until")) waited = true;
    const what = twoStep ? (waited ? "Change" : "Proposal") : "";
    const stage = /^stage: (signed|sent|confirmed) ([0-9a-f]{64})$/.exec(l);
    const step = stage ? null : /^(.*): ([0-9a-f]{64})$/.exec(l);
    const hash = stage?.[2] ?? step?.[2];
    if (!hash) continue;
    const status = step ? "confirmed" : (stage![1] as "signed" | "sent" | "confirmed");
    if (txs.get(hash)?.status === "confirmed") continue;
    txs.set(hash, { status, what: txs.get(hash)?.what ?? what });
  }
  return [...txs].map(([hash, t]) => {
    const state = t.status === "confirmed" ? "on chain" : t.status === "signed" ? "signed; submission unverified" : "sent, not confirmed";
    const label = [t.what, state].filter(Boolean).join(", ");
    return { label: label.charAt(0).toUpperCase() + label.slice(1), hash, onChain: t.status === "confirmed" };
  });
}

/** Whether every transaction an action needs is on chain: a freeze's change, or the one transaction of any other. */
function chainDone(kind: string, hashes: { label: string; onChain: boolean }[]): boolean {
  if (kind === "freeze" || kind === "unfreeze") return hashes.some((x) => x.onChain && x.label.startsWith("Change"));
  return hashes.length > 0 && hashes.every((x) => x.onChain);
}

/** A finished owner action's money, drawn moving once. */
function ownerLanded(job: Job & { kind: string }, hashes: { hash: string }[]): void {
  for (const x of hashes) S.seen.add(x.hash);
  if (job.kind === "deposit") moveMoney("deposit", "50");
  else if (job.kind === "approve") {
    moveMoney("refill", "refill");
    moveMoney("fee", "fee");
  }
}

const TX_STAGES = ["Built", "Signed", "Sent", "On chain"];

/**
 * The live status names the stage a transaction last reached (0 while it is
 * built, 1 once signed, 2 once sent, 4 on chain); the track counts stages
 * done, as owner receipts do: a signed transaction has Built and Signed done.
 */
function stagesDone(stage: number): number {
  return stage <= 0 ? 0 : Math.min(4, stage + 1);
}

/** How many of a transaction's stages the signer's receipt lines show done: 4 once on chain. */
function txStage(lines: string[]): number {
  const last = [...lines].reverse().find((l) => l.startsWith("stage: "));
  return last?.startsWith("stage: confirmed") ? 4 : last?.startsWith("stage: sent") ? 3 : last?.startsWith("stage: signed") ? 2 : last?.startsWith("stage: built") ? 1 : 0;
}

type Track = { labels: string[]; key: string; target: number };

/**
 * The job's tracks: one transaction's Built, Signed, Sent and On chain; or a
 * freeze's Proposed, Waiting to apply and Applied, with each of its two
 * transactions (the proposal, then the change) on a track of its own, shown
 * one after the other so both replay in order. `target` is how many steps
 * are done.
 */
function jobTrack(job: Job & { kind: string }): { main: Track; txs: (Track & { name: string })[]; sub: string } {
  const log = job.log ?? [];
  if (job.kind === "freeze" || job.kind === "unfreeze") {
    const w = log.findIndex((l) => l.startsWith("waiting until"));
    const before = w >= 0 ? log.slice(0, w) : log;
    const after = w >= 0 ? log.slice(w + 1) : [];
    const proposedAt = txStage(before) === 4 || before.some((l) => /\(propose\)/.test(l)) ? 4 : txStage(before);
    const appliedAt = txStage(after) === 4 || after.some((l) => /\(apply\)/.test(l)) ? 4 : txStage(after);
    const changing = after.some((l) => l.startsWith("stage: "));
    const target = appliedAt === 4 ? 3 : changing ? 2 : proposedAt === 4 || w >= 0 ? 1 : 0;
    const until = w >= 0 ? /waiting until (\S+) to apply/.exec(log[w]!)?.[1] : undefined;
    const id = job.id ?? "new";
    const txs = [{ name: "Proposal", labels: TX_STAGES, key: `job-${id}-proposal`, target: proposedAt }];
    if (changing || appliedAt > 0) txs.push({ name: "Change", labels: TX_STAGES, key: `job-${id}-change`, target: appliedAt });
    const sub = target === 1 && until ? `Applies after ${hhmm(Date.parse(until))} UTC` : "";
    return { main: { labels: ["Proposed", "Waiting to apply", "Applied"], key: `job-${id}-${job.kind}`, target }, txs, sub };
  }
  return { main: { labels: TX_STAGES, key: `job-${job.id ?? "new"}`, target: job.state === "done" ? 4 : txStage(log) }, txs: [], sub: "" };
}

/** Resolves once a finished job's tracks have stepped to the last stage each reached. */
async function trackSettled(job: Job & { kind: string }): Promise<void> {
  const t = jobTrack(job);
  const behind = () => [t.main, ...t.txs].some((x) => (shownStage.get(x.key)?.i ?? 0) < x.target);
  for (let i = 0; i < 24 && behind(); i++) {
    draw();
    await new Promise((r) => setTimeout(r, STEP_MS));
  }
  // The last stage stays on screen for one step before the receipt replaces it.
  draw();
  await new Promise((r) => setTimeout(r, STEP_MS * 2));
}

/**
 * Of transactions drawn one after another, the first whose stages are not all
 * drawn yet, or whose last stage was drawn less than a step ago; else the last.
 */
function nextTrack<T extends { key: string; target: number }>(tracks: T[]): T | undefined {
  return (
    tracks.find((x) => {
      const shown = shownStage.get(x.key);
      return !shown || shown.i < x.target || performance.now() - shown.at < STEP_MS;
    }) ?? tracks.at(-1)
  );
}

// A step is taken by time, not by redraw: several redraws close together
// must not skip a stage.
const STEP_MS = 450;
const shownStage = new Map<string, { i: number; at: number }>();
let stepTimer: ReturnType<typeof setTimeout> | undefined;
function smooth(key: string, target: number): number {
  const now = performance.now();
  const shown = shownStage.get(key) ?? { i: 0, at: now };
  const next = target <= shown.i ? target : now - shown.at >= STEP_MS ? shown.i + 1 : shown.i;
  shownStage.set(key, next === shown.i ? shown : { i: next, at: now });
  if (next < target && !stepTimer) {
    stepTimer = setTimeout(() => {
      stepTimer = undefined;
      draw();
    }, STEP_MS);
  }
  return next;
}

// ---------------------------------------------------------------- reading

async function readDeployment(): Promise<void> {
  try {
    const res = await fetch("/api/deployment");
    if (!res.ok) throw new Error(`no deployment record for ${network} on this server (HTTP ${res.status})`);
    S.d = parseDeployment(await res.text());
    S.dataError = "";
    if (S.limitsStale && S.d.txs.some((t) => t.txHash === S.limitsStale!.hash)) S.limitsStale = null;
  } catch (err) {
    // The page stays up and says so; the next read tries again.
    S.dataError = `Cannot read the fleet's record right now: ${err instanceof TypeError ? "the server is not answering" : (err as Error).message}. Owner actions are off; the page tries again on its own.`;
    throw err;
  } finally {
    const box = document.getElementById("data-error");
    if (box) {
      box.textContent = S.dataError;
      box.hidden = !S.dataError;
    }
  }
  pickHero();
}

/** The vault the page follows: the live agent's, else the one the signer funds; never a guess. */
function pickHero(): void {
  const name = S.live?.vault ?? S.depositVault;
  S.hero = S.d?.vaults.find((v) => v.name === name) ?? null;
}

let liveRun: Promise<void> | null = null;
/**
 * The live status and the queue. One read runs at a time; a poll while one
 * runs shares it, and `fresh` waits for it and reads again, so a caller that
 * needs the queue as it stands after its own action never gets an older one.
 */
async function readLive(fresh = false): Promise<void> {
  if (liveRun && !fresh) return liveRun;
  while (liveRun) await liveRun.catch(() => {});
  liveRun = readLiveOnce();
  try {
    await liveRun;
  } finally {
    liveRun = null;
  }
}
async function readLiveOnce(): Promise<void> {
  const [live, pending] = await Promise.all([
    fetch("/api/live-agent/status").then((r) => (r.ok ? (r.json() as Promise<LiveStatus>) : null)).catch(() => null),
    fetch("/api/pending").then((r) => (r.ok ? (r.json() as Promise<{ file: string; request?: PendingCosign }[]>) : null)).catch(() => null),
  ]);
  const before = S.live;
  // A failed read keeps the last good reading, and the page says it is old.
  S.liveError = live === null;
  if (live) S.live = live;
  S.pendingError = pending === null;
  if (pending) {
    S.pending = pending.flatMap((item) => {
      // The same per-row check the CLI applies; a malformed row is not offered for signing.
      const row = item.request === undefined ? undefined : queueRow(item.file, JSON.stringify(item.request));
      return row?.request && item.file === row.request.id && !S.consumed.has(item.file) ? [{ file: item.file, request: row.request }] : [];
    });
  }
  if (S.d && S.hero?.name !== (S.live?.vault ?? S.depositVault)) pickHero();
  if (live) animateLive(before, live);
  if (live?.events.some((e) => e.kind === "refill" && e.hash && !S.seenHistory.has(e.hash))) scheduleHistory();
  draw();
}

/** The chain's own figures: fleet, each vault, the fee, and the hero's wallet. */
async function readChain(): Promise<void> {
  const d = S.d;
  if (!d) return;
  await readSigner(d);
  pickHero();
  draw();
  try {
    const asked = Date.now();
    const fleet = await new Fleet(input, fleetOf(d)).read();
    if (asked >= S.fleetSettledAt) S.frozen = fleet.frozen;
  } catch {
    // Left as last read: the stop panel says so through the agent's own log too.
  }
  // The live agent's vault first: the reads are paced, and the figure, the loss card and the console wait on it.
  for (const v of [...d.vaults].sort((a, b) => Number(b.name === S.hero?.name) - Number(a.name === S.hero?.name))) {
    try {
      const vault = new Vault(input, v, contextOf(d));
      const state = await vault.read();
      const now = Date.now();
      // Each vault's float too, a closed one's included: closing the vault
      // returns only the vault's funds, and the agent key still holds its float.
      let float = S.vaults.get(v.name)?.float ?? null;
      try {
        float = await floatHoldings(vault);
        if (v.name === S.hero?.name) S.wallet = { ada: toAda(float.lovelace), at: Date.now() };
      } catch {
        // The float keeps its last reading.
      }
      if (!state) {
        S.vaults.set(v.name, { open: false, balance: 0n, used: 0n, state: null, float, at: now });
        continue;
      }
      S.vaults.set(v.name, { open: true, balance: state.balance, used: v.maxSpend - budgetLeft(v, state.state, now), state: state.state, float, at: now });
    } catch {
      // One unreadable vault keeps its last reading.
    }
  }
  try {
    const fee = await new ProtocolFee(input, d.protocol).read();
    S.feeFloor = toAda(fee.current.floor);
    S.feeRate = fee.current.rateBps / 100;
  } catch {
    // The fee line keeps its last reading.
  }
  draw();
}

// The chain reads are paced and slow: one runs at a time, and a call while
// one runs asks for one more run after it, never a queue of them.
let chainRun: Promise<void> | null = null;
let chainAgain = false;
function refreshChain(): void {
  if (chainRun) {
    chainAgain = true;
    return;
  }
  chainRun = readDeployment()
    .then(readChain)
    .catch(() => {})
    .finally(() => {
      chainRun = null;
      if (chainAgain) {
        chainAgain = false;
        refreshChain();
      }
    });
}

/** After an owner action: the record, the queue and the chain as they now stand. */
async function refreshAfterOwner(): Promise<void> {
  await readLive(true);
  refreshChain();
}

let historyTimer: ReturnType<typeof setTimeout> | undefined;
/** The hero's spends: the budget bar's segments. The heaviest read, so never two at once. */
function scheduleHistory(delay = 15_000): void {
  if (historyTimer) return;
  historyTimer = setTimeout(() => {
    void readHistory().finally(() => (historyTimer = undefined));
  }, delay);
}
async function readHistory(): Promise<void> {
  const d = S.d;
  const v = S.hero;
  if (!d || !v) return;
  try {
    S.history = await vaultHistory(new Vault(input, v, contextOf(d)), d.protocol.treasury);
    for (const sp of S.history.spends) S.seenHistory.add(sp.txHash);
  } catch {
    // The bar keeps its last segments, or one segment of what the chain says is used.
  }
  draw();
}

// ---------------------------------------------------------------- motion

/** New payments and refills in the log move a coin, once each; the first reading only draws. */
function animateLive(before: LiveStatus | null, live: LiveStatus): void {
  const fresh = (hash: string | undefined): boolean => {
    if (!hash || S.seen.has(hash)) return false;
    S.seen.add(hash);
    return true;
  };
  if (S.firstLive) {
    for (const p of live.payments) S.seen.add(p.hash);
    for (const e of live.events) if (e.hash) S.seen.add(e.hash);
    S.firstLive = false;
    return;
  }
  for (const e of live.events) {
    if (e.kind === "refill" && fresh(e.hash)) {
      moveMoney("refill", e.amount === undefined ? "refill" : fmtShort(e.amount));
      if (e.fee) moveMoney("fee", "fee");
    }
  }
  for (const p of live.payments) if (fresh(p.hash)) moveMoney("pay", fmtShort(p.amount));
  if (before?.state !== "held" && live.state === "held") flash("#bbar");
}

type Flow = "deposit" | "refill" | "pay" | "fee";
const STRIP: Record<Flow, [string, string]> = {
  deposit: ["#n-owner", "#n-vault"],
  refill: ["#n-vault", "#n-wallet"],
  pay: ["#n-wallet", "#n-seller"],
  fee: ["#n-gate", "#n-fee"],
};

/** One coin along the figure's route and along the console's strip; none when motion is reduced or the tab is hidden. */
function moveMoney(kind: Flow, label: string): void {
  if (reduceMotion || document.hidden) return;
  for (const svg of $$<SVGSVGElement>(".flowfig")) {
    if (svg.getBoundingClientRect().width === 0) continue;
    const pts = ROUTES[svg.classList.contains("tall") ? "tall" : "wide"][kind];
    const g = document.createElementNS("http://www.w3.org/2000/svg", "g");
    g.setAttribute("class", `mcoin${kind === "fee" ? " fee" : ""}`);
    g.innerHTML = `<circle r="10"/><circle r="6" class="in"/>`;
    svg.querySelector(".mcoins")!.append(g);
    const a = g.animate(
      pts.map(([x, y], i) => ({ transform: `translate(${x}px, ${y}px)`, opacity: i === 0 || i === pts.length - 1 ? 0 : 1, offset: i / (pts.length - 1) })),
      { duration: 1600, easing: "cubic-bezier(.4,0,.2,1)" },
    );
    a.onfinish = () => g.remove();
  }
  const [from, to] = STRIP[kind];
  const box = $("#fstrip").getBoundingClientRect();
  const centre = (sel: string): [number, number] => {
    const r = $(sel).getBoundingClientRect();
    return [r.left - box.left + r.width / 2, r.top - box.top + r.height / 2];
  };
  const [x1, y1] = centre(from);
  const [x2, y2] = centre(to);
  const c = h("div", { class: `coin${kind === "fee" ? " fee" : ""}` }, label);
  $("#coins").append(c);
  const a = c.animate(
    [
      { transform: `translate(${x1}px, ${y1}px) scale(.6)`, opacity: 0 },
      { transform: `translate(${x1 + (x2 - x1) * 0.15}px, ${y1 + (y2 - y1) * 0.15}px) scale(1)`, opacity: 1, offset: 0.15 },
      { transform: `translate(${x2}px, ${y2}px) scale(1)`, opacity: 1, offset: 0.9 },
      { transform: `translate(${x2}px, ${y2}px) scale(.6)`, opacity: 0 },
    ],
    { duration: 1300, easing: "cubic-bezier(.4,0,.2,1)" },
  );
  a.onfinish = () => c.remove();
  flash(to);
}

function flash(sel: string): void {
  const n = $(sel);
  n.classList.remove("flash");
  void n.offsetWidth;
  n.classList.add("flash");
}

const shown: Record<string, number> = {};
/** A figure counts to its new value instead of jumping. */
function tween(sel: string, to: number | null, unit: string): void {
  const el = $(sel);
  if (to === null) {
    el.textContent = "–";
    return;
  }
  const from = shown[sel] ?? to;
  shown[sel] = to;
  if (reduceMotion || from === to) {
    el.textContent = `${fmt(to)} ${unit}`;
    return;
  }
  const t0 = performance.now();
  const step = (t: number) => {
    const k = Math.min(1, (t - t0) / 900);
    el.textContent = `${fmt(from + (to - from) * (1 - Math.pow(1 - k, 3)))} ${unit}`;
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

// ---------------------------------------------------------------- drawing

/** What the hero agent is doing, all things read together. */
function heroState(): string {
  const live = S.live;
  if (S.hero && S.vaults.get(S.hero.name)?.open === false) return "closed";
  if (!live || !live.running) return "idle";
  if (S.frozen && live.state !== "paying") return "frozen";
  return live.state;
}

/** The request step 3 offers: the displayed vault's own, in ADA, still valid. */
function waitingRequest(): { file: string; request: PendingCosign } | null {
  const now = Date.now();
  return S.pending.find((p) => p.request.vault === S.hero?.name && p.request.unit === "lovelace" && p.request.validUntil > now) ?? null;
}

/** When the hero's budget count started: this period, or a later limits change, which starts a fresh count. */
function counterStart(d: DeploymentRecord, v: VaultDeployment, now: number): number {
  const period0 = periodEnd(now, v.interval) - v.interval;
  const changed = [...d.txs].reverse().find((t) => t.label === `vault ${v.name} limits changed`);
  return Math.max(period0, changed ? Date.parse(changed.at) : 0);
}

/** Budget figures for the hero: the newer of the agent's round and the chain's reading, from this count only. */
function heroFigures(d: DeploymentRecord): { vault: number | null; wallet: number | null; left: number | null; used: number | null } {
  const v = S.hero;
  if (!v) return { vault: null, wallet: null, left: null, used: null };
  const stale = staleLimits() !== "";
  const max = toAda(v.maxSpend);
  const since = counterStart(d, v, Date.now());
  const chain = S.vaults.get(v.name);
  const f = S.live?.vault === v.name ? S.live.figures : null;
  // A reading from before the count began says nothing of this count's budget.
  const fNow = f && f.at >= since ? f : null;
  const cNow = chain?.open && chain.at >= since ? chain : null;
  const useChain = cNow && (!fNow || cNow.at > fNow.at);
  const left = useChain ? max - toAda(cNow.used) : fNow ? fNow.budgetLeft : null;
  const chainAda = chain ? toAda(chain.balance) : null;
  const vaultAda = useChain ? toAda(cNow.balance) : f && (!chain || f.at > chain.at) ? f.vault : (chainAda ?? f?.vault ?? null);
  const wallet = S.wallet && (!f || S.wallet.at > f.at) ? S.wallet.ada : f ? f.wallet : null;
  if (stale) return { vault: vaultAda, wallet, left: null, used: null };
  return { vault: vaultAda, wallet, left, used: left === null ? null : max - left };
}

/**
 * Why funding, approving and a limits change wait while the server's files
 * miss a confirmed owner step (the signer refuses them then), or "".
 */
function ownerHeld(): string {
  if (staleLimits()) return staleLimits();
  return S.cosignOnChain ? "A refill you approved is on chain, but this server's queue still lists it, so funding, approving and limits changes wait until it is cleared." : "";
}

/** Why the hero's limits cannot be read from the record, or "" when they can. */
function staleLimits(): string {
  return S.limitsStale && S.limitsStale.vault === S.hero?.name
    ? "The new limits are on chain, but this server has not recorded them yet, so the budget is unavailable."
    : "";
}

/** The price per call the agent pays, from its latest confirmed payment. */
function pricePerCall(): number | null {
  return S.live?.payments.at(-1)?.amount ?? null;
}

/** The fee of the waiting request or the newest refill, else the fee rule. */
function feeText(): string {
  const p = waitingRequest();
  const lastRefill = [...(S.live?.events ?? [])].reverse().find((e) => e.kind === "refill" && e.fee !== undefined);
  const fee = p ? toAda(BigInt(p.request.fee)) : (lastRefill?.fee ?? null);
  if (fee !== null) return `${fmt(fee)} ADA fee`;
  return S.feeFloor === null ? "fee per refill" : `${S.feeRate}%, min ${fmtShort(S.feeFloor)} ADA`;
}

/** Stages as the console's track draws them: ticked when done, a pulsing dot while under way. */
function trackEl(labels: readonly string[], done: number, running: boolean): HTMLElement {
  return h(
    "span",
    { class: "stages" },
    ...labels.flatMap((l, k) => {
      const st = k < done ? "done" : k === done && running ? "run" : "todo";
      const item = h("span", { class: `stg ${st}` }, h("i", { "aria-hidden": "true" }), l);
      return k === 0 ? [item] : [h("span", { class: "sep", "aria-hidden": "true" }, "·"), item];
    }),
  );
}

/** A finished action's receipt, kept beside its control until the next press there. */
function receiptEl(place: OwnerPlace): HTMLElement | "" {
  const r = S.receipts[place];
  if (!r) return "";
  return h(
    "p",
    { class: `receipt ${r.ok ? "ok" : "bad"}`, role: "status" },
    `${r.text} · ${hhmm(r.at)} UTC`,
    ...(r.hashes ?? []).flatMap((x) => [" ", ext(explorer(x.hash), `${x.label ? `${x.label} ` : ""}${shortHash(x.hash)} ↗`, "mono")]),
  );
}

/**
 * Replaces an action area only when what it shows changed, so a button that
 * has keyboard focus keeps it across the five-second redraws. A null key
 * (a job's moving track, nothing to focus) redraws every time.
 */
function redraw(el: HTMLElement, key: string | null, build: () => (Node | string)[]): void {
  if (key !== null && el.dataset.drawn === key) return;
  if (key === null) delete el.dataset.drawn;
  else el.dataset.drawn = key;
  el.replaceChildren(...build());
}

function jobBox(text: string, j: Job & { kind: string }): HTMLElement {
  const t = jobTrack(j);
  const i = smooth(t.main.key, t.main.target);
  const parts: (Node | string)[] = [h("b", {}, text), " ", trackEl(t.main.labels, i, i < t.main.labels.length)];
  if (t.sub) parts.push(h("span", { class: "muted mono" }, ` ${t.sub}`));
  const tx = nextTrack(t.txs);
  if (tx) {
    const k = smooth(tx.key, tx.target);
    parts.push(h("div", { class: "jobline sub" }, h("span", { class: "muted mono" }, `${tx.name} transaction`), " ", trackEl(tx.labels, k, k < tx.labels.length)));
  }
  return h("div", { class: "jobline" }, ...parts);
}

type Badge = [cls: string, text: string];
const STEP2_BADGE: Record<string, Badge> = {
  paying: ["blue", "RUNNING"],
  refilling: ["blue", "REFILLING"],
  confirming: ["blue", "CHECKING THE CHAIN"],
  between: ["blue", "RUNNING"],
  waiting: ["amber", "PAUSED"],
  frozen: ["red", "FROZEN"],
  held: ["red", "LIMIT HELD"],
  closed: ["grey", "CLOSED"],
  error: ["amber", "ERROR"],
  idle: ["grey", "NOT RUNNING"],
};
function badge(el: HTMLElement, [cls, text]: Badge): void {
  el.className = `badge ${cls}`;
  el.textContent = text;
}

function draw(): void {
  const d = S.d;
  const v = S.hero;
  if (!d) {
    if (S.dataError) for (const id of ["#s1-badge", "#s2-badge", "#s3-badge"]) badge($(id), ["amber", "NO READING"]);
    return;
  }
  if (!v) {
    $("#s2-now").textContent = S.live === null && !S.liveError ? "Reading the agent…" : "No live agent runs on this server.";
    // Controls drawn for a vault the page no longer follows go away with it.
    const why = h("p", { class: "hint" }, ownerOff());
    redraw($("#s1-act"), "no-hero", () => [why.cloneNode(true)]);
    redraw($("#s3-act"), "no-hero", () => [why]);
    return;
  }
  const now = Date.now();
  const live = S.live?.vault === v.name ? S.live : null;
  const st = heroState();
  const fig = heroFigures(d);
  const max = toAda(v.maxSpend);
  const cosign = toAda(v.cosignAbove);
  const p = waitingRequest();
  const j = S.job;
  const off = ownerOff();
  const name = v.name;
  const price = pricePerCall();
  const chain = S.vaults.get(v.name);

  setText(".hero-name", name);
  const vaultAddress = new Vault(input, v, contextOf(d)).address;
  $<HTMLAnchorElement>("#open-explorer").href = addressUrl(vaultAddress);
  $<HTMLAnchorElement>("#see-chain").href = addressUrl(vaultAddress);

  // Notice: what stops owner actions.
  if (!S.unresolved) {
    const msg = off && off !== "Reaching the owner signer…" ? off : "";
    $("#notice").hidden = !msg;
    if (msg) $("#notice").textContent = msg;
  }

  // Money-flow figure
  setText(".f-vault-t", `Vault (${name}):`);
  setText(".f-vault", fig.vault === null ? "–" : `${fmt(fig.vault)} test ADA`);
  setText(".f-wallet", fig.wallet === null ? "–" : `${fmt(fig.wallet)} ADA`);
  const staleWhy = staleLimits();
  setText(".f-gate1", staleWhy ? "agent_rule: new limits ·" : `agent_rule: ${fmtShort(max)} ADA/${perShort(v.interval)} limit ·`);
  setText(".f-gate2", staleWhy ? "not recorded yet" : `owner co-sign > ${fmtShort(cosign)} ADA`);
  setText(".f-gate1t", staleWhy ? "new limits" : `${fmtShort(max)} ADA/${perShort(v.interval)} limit`);
  setText(".f-gate2t", staleWhy ? "not recorded yet" : `co-sign > ${fmtShort(cosign)} ADA`);
  setText(".f-price", price === null ? "per call" : `${fmtShort(price)} ADA coin`);
  setText(".f-fee", feeText().replace(/ fee$/, " protocol fee"));

  // Maximum loss: what the rule lets a stolen agent key take before the key expires.
  if (staleWhy && chain?.open) {
    // The bound needs the vault's limits, which the record does not hold yet.
    $("#loss-num").textContent = "unavailable";
    $("#loss-say").textContent = `${staleWhy.replace(", so the budget is unavailable", "")} The bound returns once it has.`;
    $("#loss-cap").textContent = "";
  } else if (chain?.open && chain.state && chain.float !== null) {
    const bound = toAda(lossLimit(v, chain.state, now, chain.float.budget));
    const floatAda = toAda(chain.float.budget);
    const balance = toAda(chain.balance);
    tween("#loss-num", bound, "test ADA");
    $("#loss-say").textContent =
      now >= v.expiresAt
        ? `${name}'s key expired on ${day(v.expiresAt)}, so only its ${fmt(floatAda)} ADA float can still move.`
        : `At most ${fmt(bound)} test ADA can ever be taken with ${name}'s key before it expires on ${day(v.expiresAt)} (${fmt(floatAda)} ADA float + ${fmtShort(max)} ADA/${per(v.interval)} limit for the remaining time).`;
    $("#loss-cap").textContent = `The vault holds ${fmt(balance)} test ADA now, so today a stolen key could take at most ${fmt(Math.min(bound, balance + floatAda))}.`;
  } else if (chain?.open === false) {
    const floatAda = chain.float === null ? null : toAda(chain.float.budget);
    $("#loss-num").textContent = floatAda === null ? "reading…" : `${fmt(floatAda)} test ADA`;
    $("#loss-say").textContent =
      floatAda === null
        ? `${name}'s vault is closed. Its float, which the key still holds, is not read yet.`
        : `${name}'s vault is closed, so only the ${fmt(floatAda)} ADA float its key still holds can move.`;
    $("#loss-cap").textContent = "";
  }

  // Status strip
  const read = d.vaults.filter((x) => S.vaults.has(x.name));
  const open = read.filter((x) => S.vaults.get(x.name)!.open).length;
  $("#st-agents").textContent = read.length < d.vaults.length ? `${d.vaults.length} agents, reading their vaults…` : `${open} active ${open === 1 ? "agent" : "agents"}`;
  const LIVE_LINE: Record<string, [string, string]> = {
    paying: ["ok", "1 live agent paying now"],
    refilling: ["ok", "1 live agent refilling now"],
    confirming: ["ok", "1 live agent checking the chain"],
    between: ["ok", "1 live agent running"],
    waiting: ["warn", "1 live agent waiting for your approval"],
    held: ["warn", "1 live agent held by its budget"],
    frozen: ["warn", "All agents frozen"],
    error: ["warn", "1 live agent stopped by an error"],
    closed: ["", "The live agent's vault is closed"],
    idle: ["", "No live agent running now"],
  };
  const [dotCls, liveText] = S.liveError ? ["warn", "The live agent's log is not answering"] : (LIVE_LINE[st] ?? LIVE_LINE.idle!);
  $("#st-live-dot").className = `dot ${dotCls}`;
  $("#st-live").textContent = liveText;

  // Jump chips: the one happening now is lit.
  $("#j-pay").classList.toggle("on", st === "paying" || st === "refilling");
  $("#j-wait").classList.toggle("on", Boolean(p));
  $("#j-held").classList.toggle("on", st === "held");
  drawStop(Boolean(p));

  // 01 You fund: funds go only to the vault the signer is bound to, and wait while a request waits.
  badge($("#s1-badge"), chain?.open === false ? ["grey", "CLOSED"] : j?.place === "s1" ? ["blue", "ADDING"] : ["green", "ACTIVE"]);
  tween("#s1-big", fig.vault, "test ADA");
  const fundWhy = off
    ? off
    : ownerHeld()
      ? ownerHeld()
      : S.depositVault !== name || live === null
      ? "Add 50 test ADA works only for the live agent's own vault."
      : p
        ? "Answer the waiting request first: adding funds now would void it."
        : "";
  if (j?.place === "s1") {
    redraw($("#s1-act"), null, () => [jobBox("Adding 50 test ADA", j)]);
  } else {
    const fundOff = Boolean(j || fundWhy);
    redraw($("#s1-act"), `fund:${fundOff}:${fundWhy}:${Boolean(p && !off)}:${S.receipts.s1?.at ?? ""}`, () => {
      const b = h("button", { class: "btn primary sm", type: "button", id: "btn-fund" }, h("span", { class: "plus", "aria-hidden": "true" }, "+"), " Add 50 test ADA") as HTMLButtonElement;
      b.disabled = fundOff;
      if (fundWhy) b.title = fundWhy;
      const why = p && !off ? h("p", { class: "hint" }, "Paused while a request waits: adding funds now would void it.") : !off && ownerHeld() ? h("p", { class: "hint" }, ownerHeld()) : "";
      return [b, why, receiptEl("s1")];
    });
  }

  // 02 The agent spends
  badge($("#s2-badge"), S.liveError ? ["amber", "NO READING"] : (STEP2_BADGE[st] ?? STEP2_BADGE.idle!));
  $("#s2-say").textContent = `Inside its limits: ${price === null ? "a fixed price" : `${fmtShort(price)} ADA`} per call, refills ${staleWhy ? "within its new limits" : `up to ${fmtShort(max)} ADA/${per(v.interval)}`} from vault.`;

  // 03 You approve
  const stale = S.pendingError ? " Cannot read the queue right now: this is the last reading." : "";
  if (p) {
    const amt = toAda(BigInt(p.request.amount));
    const fee = toAda(BigInt(p.request.fee));
    const fits = fig.left === null || amt + fee <= fig.left + 1e-9;
    badge($("#s3-badge"), ["amber", "WAITING ON YOU"]);
    $("#s3-say").textContent = staleWhy
      ? `Refill of ${fmtShort(amt)} test ADA (${fmt(amt + fee)} with its fee). You can decline it; approving waits until this server records the new limits.${stale}`
      : `Refill of ${fmtShort(amt)} test ADA (${fmt(amt + fee)} with its fee) exceeds ${fmtShort(cosign)} ADA approval limit.${fits ? "" : ` Only ${fmt(Math.max(0, fig.left ?? 0))} ADA of budget is left, too little.`}${stale}`;
    const warn = $("#s3-warn");
    warn.hidden = false;
    warn.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.5l7 12.5H1z"/><path d="M8 6v4M8 12v.5" class="mk"/></svg>`;
    warn.append(h("b", {}, "Waiting for co-sign: "), `${p.request.vault} asks for ${fmtShort(amt)} ADA refill · `, h("span", { id: "s3-count", class: "countdown" }, mmss(p.request.validUntil - now)), " remaining");
  } else {
    badge($("#s3-badge"), j?.place === "s3" ? ["blue", "SIGNING"] : S.pendingError ? ["amber", "NO READING"] : ["grey", "NOTHING WAITING"]);
    $("#s3-say").textContent = S.pendingError
      ? "Cannot read the queue right now. It will be read again in a few seconds."
      : `A refill that takes more than ${staleWhy ? "your new approval amount" : `${fmtShort(cosign)} ADA`} from the vault, fee included, needs your signature. Nothing waits now${live ? "; it asks every few rounds" : ""}.`;
    $("#s3-warn").hidden = true;
  }
  if (j?.place === "s3") {
    redraw($("#s3-act"), null, () => [jobBox("Signing on the server", j)]);
  } else {
    const reqOff = Boolean(!p || j || off);
    const held = ownerHeld();
    redraw($("#s3-act"), `req:${p?.file ?? ""}:${reqOff}:${off}:${held}:${S.declining ?? ""}:${S.receipts.s3?.at ?? ""}`, () => {
      const ok = h("button", { class: "btn primary sm", type: "button", id: "btn-approve", ...(p ? { "data-id": p.file } : {}) }, "Approve & Sign") as HTMLButtonElement;
      const no = h("button", { class: "btn sm", type: "button", id: "btn-decline", ...(p ? { "data-id": p.file } : {}) }, p && S.declining === p.file ? "Declining…" : "Decline") as HTMLButtonElement;
      ok.disabled = no.disabled = reqOff;
      if (off) ok.title = no.title = off;
      // Approving checks the refill against the limits and needs the queue
      // settled; declining needs neither.
      if (held && !reqOff) {
        ok.disabled = true;
        ok.title = held;
      }
      return [ok, no, receiptEl("s3")];
    });
  }
  $("#step3").classList.toggle("waiting", Boolean(p));
  $("#step1").classList.toggle("now", j?.place === "s1");

  // Flow strip
  $("#sv-vault").textContent = fig.vault === null ? "–" : `${fmt(fig.vault)} test ADA`;
  $("#sv-gate").textContent = staleWhy ? "new limits, not recorded yet" : `${fmtShort(max)} ADA/${perShort(v.interval)}, co-sign > ${fmtShort(cosign)} ADA`;
  $("#sv-wallet").textContent = fig.wallet === null ? "–" : `${fmt(fig.wallet)} ADA`;
  $("#sv-price").textContent = price === null ? "paid per call" : `${fmtShort(price)} ADA per call`;
  $("#sv-fee").textContent = feeText();

  // Budget bar: what left the vault since this budget count began, refills and their fees.
  const period1 = periodEnd(now, v.interval);
  const since = counterStart(d, v, now);
  const used = fig.used === null ? null : Math.max(0, fig.used);
  // Against superseded limits, used and left say nothing: the meter is empty.
  const pct = used === null || staleWhy ? 0 : Math.min(100, (used / max) * 100);
  const counted = since > period1 - v.interval ? ` since its limits changed at ${hhmm(since)} UTC` : ` ${thisPer(v.interval)}`;
  $("#b-line").textContent = staleWhy
    ? `Budget unavailable: ${staleWhy.replace(", so the budget is unavailable", "").replace(/^The/, "the")}`
    : used === null
      ? `Budget ${thisPer(v.interval)}: reading…`
      : `Budget${counted}: ${fmt(used)} / ${fmt(max)} test ADA (${Math.round(pct)}% consumed)`;
  $("#bfill").style.width = `${pct}%`;
  $("#bbar").classList.toggle("held", st === "held");
  if (staleWhy) {
    $("#bbar").removeAttribute("aria-valuemax");
    $("#bbar").removeAttribute("aria-valuenow");
    $("#bbar").setAttribute("aria-valuetext", "Budget unavailable until the server records the new limits");
  } else {
    $("#bbar").setAttribute("aria-valuemax", String(max));
    $("#bbar").setAttribute("aria-valuenow", used === null ? "0" : fmt(used));
    $("#bbar").removeAttribute("aria-valuetext");
  }

  // Transaction track: the payment under way, else the latest confirmed one.
  // A refill that landed on the way to this payment is drawn to its end first.
  const pay = nextTrack([live?.earlier, live?.payment].flatMap((x) => (x ? [{ ...x, key: `${x.kind}-${x.reached[0]}`, target: stagesDone(x.stage) }] : [])));
  const lastPaid = live?.payments.at(-1);
  const busy = pay && (st === "paying" || st === "refilling" || (pay.stage >= 4 && st === "between"));
  const tHash = busy ? pay.hash : lastPaid?.hash;
  let shownTx = 0;
  if (busy) {
    // Stages passed between two polls are still drawn, one step at a time.
    const at = smooth(pay.key, pay.target);
    $("#tr-stages").replaceChildren(trackEl(TX_STAGES, at, at < 4));
    shownTx = at;
  } else {
    $("#tr-stages").replaceChildren(lastPaid ? trackEl(TX_STAGES, 4, false) : h("span", { class: "muted" }, "No payment yet"));
  }
  const busyText = busy ? ` ${pay.kind === "refill" ? "refill" : "payment"}, ${shownTx >= 4 ? "on chain" : shownTx >= 3 ? "sent, waiting for the chain" : shownTx >= 2 ? "signed by the agent" : "being built"}` : "";
  $("#tr-hash").replaceChildren(
    ...(tHash ? [h("code", { class: "hashchip" }, shortHash(tHash))] : []),
    ...(busy ? [h("span", { class: "muted" }, busyText)] : !busy && lastPaid ? [h("span", { class: "muted" }, ` last payment, ${ago(lastPaid.at, now)}`)] : []),
  );
  $("#tr-link").replaceChildren(...(tHash ? [ext(explorer(tHash), "View on Explorer", "btn xs")] : []));

  const feesText = drawFees(v, since);
  drawFleet(d, st, live);
  drawHow(v, price, fig.wallet);
  drawLog(d);
  drawEconomics(d);
  drawMore(d, v, feesText, Boolean(p));
}

/** Protocol fees from the hero's vault since its budget count began, as the More panel says them. */
function drawFees(v: VaultDeployment, since: number): string {
  const spends = (S.history?.spends ?? []).filter((sp) => sp.time !== undefined && sp.time >= since);
  const fees = spends.reduce((a, sp) => a + toAda(sp.fee), 0);
  return !S.history ? "" : `${S.history.complete ? "" : "at least "}${fmt(fees)} ADA`;
}

function drawStop(waiting: boolean): void {
  const j = S.job;
  const frozen = Boolean(S.frozen);
  $("#dlg-waiting").hidden = !waiting;
  if (j?.place === "stop") redraw($("#stop-job"), null, () => [jobBox(j.kind === "freeze" ? "Freezing all agents" : "Unfreezing all agents", j)]);
  else redraw($("#stop-job"), `${S.receipts.stop?.at ?? ""}`, () => [receiptEl("stop")]);
  const fb = $<HTMLButtonElement>("#btn-freeze");
  fb.textContent = S.frozen === null ? "Freeze All Agents" : frozen ? "Unfreeze All Agents" : "Freeze All Agents";
  fb.classList.toggle("danger", !frozen);
  const off = ownerOff();
  fb.disabled = Boolean(j || off || S.frozen === null);
  fb.title = off;
}

function drawHow(v: VaultDeployment, price: number | null, wallet: number | null): void {
  $("#how-feecap").textContent = `(network fee at most ${fmtShort(toAda(v.maxTxFee))} ADA)`;
  $("#how-float").textContent = wallet === null ? "–" : `${fmt(wallet)} ADA`;
  $("#how-price").textContent = price === null ? "paid per call" : `${fmtShort(price)} ADA per call`;
  $("#how-fee").textContent = feeText();
}

/** A record label about a vault, as a fleet card says it; null for one it does not show. */
function labelText(label: string, name: string): string | null {
  const n = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  let m: RegExpExecArray | null;
  if (new RegExp(`^vault ${n} limits changed$`).test(label)) return "you changed its limits";
  if ((m = new RegExp(`^vault ${n} deposit of (\\d+) ADA$`).exec(label))) return `you added ${m[1]} test ADA`;
  if (new RegExp(`^vault ${n} closed by the owner$`).test(label)) return "vault closed by owner, funds recovered";
  if (new RegExp(`^vault ${n} created$`).test(label)) return "you created its vault";
  if ((m = new RegExp(`^agent ${n} refill (\\S+) ADA$`).exec(label))) return `refill ${m[1]} ADA`;
  if (new RegExp(`^agent ${n} refill \\(automatic\\)$`).test(label)) return "refilled its float from the vault";
  if ((m = new RegExp(`^agent ${n} paid (.+) from the float$`).exec(label))) return `paid ${m[1]} from its float`;
  if ((m = new RegExp(`^drip cranked (\\S+) ADA into ${n}$`).exec(label))) return `a drip moved ${m[1]} ADA into its vault`;
  if ((m = new RegExp(`^drip of (\\S+) ADA into ${n} until`).exec(label))) return `a ${m[1]} ADA drip began feeding its vault`;
  if (new RegExp(`^drip forwarder for ${n} registered`).test(label)) return "its drip forwarder was set up";
  if (new RegExp(`^fleet adds agent ${n} \\(apply\\)$`).test(label)) return "you added its key to the fleet";
  return null;
}

/** The newest thing an agent did or had done to it: its own log, or the record. */
function lastAction(d: DeploymentRecord, name: string, live: LiveStatus | null): { text: string; at: number; hash?: string } | null {
  let best: { text: string; at: number; hash?: string } | null = live?.vault === name && live.last ? live.last : null;
  for (const t of d.txs) {
    const text = labelText(t.label, name);
    const at = Date.parse(t.at);
    if (text && (!best || at > best.at)) best = { text, at, hash: t.txHash };
  }
  return best;
}

const FLEET_PILL: Record<string, [string, string]> = {
  paying: ["green", "Paying"],
  refilling: ["green", "Refilling"],
  confirming: ["green", "Checking the chain"],
  between: ["green", "Running"],
  waiting: ["amber", "Waiting for you"],
  held: ["red", "Limit held"],
  frozen: ["red", "Frozen"],
  error: ["amber", "Error"],
  closed: ["grey", "Closed"],
  idle: ["grey", "Idle"],
  reading: ["grey", "Reading…"],
};

function drawFleet(d: DeploymentRecord, heroSt: string, live: LiveStatus | null): void {
  const now = Date.now();
  // The live agent first: it is the one the page follows.
  const ordered = [...d.vaults].sort((a, b) => Number(b.name === S.hero?.name) - Number(a.name === S.hero?.name));
  const price = pricePerCall();
  const cards = ordered.map((v) => {
    const isHero = v.name === S.hero?.name;
    const chain = S.vaults.get(v.name);
    const closed = chain?.open === false;
    const st = isHero ? heroSt : !chain ? "reading" : closed ? "closed" : S.frozen ? "frozen" : "idle";
    const [cls, text] = FLEET_PILL[st] ?? FLEET_PILL.idle!;
    const drip = d.txs.some((t) => t.label.startsWith(`drip of `) && t.label.includes(` into ${v.name} `));
    const unit = unitOf(v.budget);
    const show = (q: bigint) => amountOf(unit, q);
    const role = closed
      ? "Closed by owner. Its vault funds went back to the owner; the agent key keeps its float."
      : isHero
        ? `Buying data from seller API (${price === null ? "paid per call" : `${fmtShort(price)} ADA/call`})`
        : `${unit === "lovelace" ? `${fmtShort(toAda(v.maxSpend))} ADA` : show(v.maxSpend)}/${per(v.interval)} limit${drip ? ", linear vesting drip" : ""} · no loop running`;
    const last = lastAction(d, v.name, isHero ? live : null);
    // A closed vault leaves the float alone, which its key can still move.
    const loss = !chain || chain.float === null ? null : closed ? chain.float.budget : chain.state ? lossLimit(v, chain.state, now, chain.float.budget) : null;
    return h(
      "article",
      { class: `card agent${isHero ? " live" : ""}` },
      h("div", { class: "ahead" }, h("h3", {}, v.name), h("span", { class: `apill ${cls}` }, text)),
      h("p", { class: "role" }, role),
      h("hr"),
      h("p", { class: "last" }, h("b", {}, "Last Action: "), last ? `${capital(last.text)}${last.hash ? ` (${shortHash(last.hash)})` : ""} · ${ago(last.at, now)}` : "Nothing recorded"),
      h(
        "p",
        { class: "nums" },
        h("span", {}, h("b", {}, "Loss limit: "), isHero && staleLimits() ? "unavailable until the new limits are recorded" : loss === null ? "reading…" : show(loss)),
        h("span", {}, h("b", {}, "Vault: "), chain ? show(chain.balance) : "reading…"),
      ),
    );
  });
  $("#fleet").replaceChildren(...cards);
}

/** One line of the transaction log. */
type Row = { at: number; hash: string; text: string };

/** The record's transactions as the log says them; proposals and set-up steps are left out. */
function recordRows(d: DeploymentRecord): Row[] {
  const spentBy = new Map((S.history?.spends ?? []).map((sp) => [sp.txHash, sp]));
  const proposed = new Map<string, number>();
  const rows: Row[] = [];
  for (const t of d.txs) {
    const at = Date.parse(t.at);
    let m: RegExpExecArray | null;
    let text: string | null = null;
    if ((m = /^fleet (frozen|unfrozen) \(propose\)$/.exec(t.label))) {
      proposed.set(m[1]!, at);
    } else if ((m = /^fleet (frozen|unfrozen) \(apply\)$/.exec(t.label))) {
      const from = proposed.get(m[1]!);
      text = `Fleet ${m[1]}${from === undefined ? "" : ` (took ${Math.round((at - from) / 1000)} seconds on ${network})`}`;
    } else if (/^owner co-signed refill /.test(t.label)) {
      const sp = spentBy.get(t.txHash);
      const out = sp?.outflow !== undefined ? toAda(sp.outflow) - toAda(sp.fee) : null;
      text = `Co-signed ${out === null ? "" : `${fmtShort(out)} test ADA `}refill (owner approved)`;
    } else if ((m = /^vault (\S+) deposit of (\d+) ADA$/.exec(t.label))) {
      text = `Owner added ${m[2]} test ADA to ${m[1]}'s vault`;
    } else if ((m = /^vault (\S+) limits changed$/.exec(t.label))) {
      text = `${capital(m[1]!)}'s limits changed (budget adjusted)`;
    } else if ((m = /^vault (\S+) closed by the owner$/.exec(t.label))) {
      text = `${capital(m[1]!)} vault closed by owner, funds recovered`;
    } else if ((m = /^vault (\S+) created$/.exec(t.label))) {
      text = `${capital(m[1]!)}'s vault created`;
    } else if ((m = /^drip of (\S+) ADA into (\S+) until (\S+)$/.exec(t.label))) {
      text = `Linear vesting drip of ${m[1]} ADA locked for ${m[2]}'s vault, until ${day(Date.parse(m[3]!))}`;
    } else if ((m = /^agent (\S+) refill (\S+) ADA$/.exec(t.label))) {
      text = `${capital(m[1]!)} refilled ${m[2]} test ADA from its vault`;
    } else if ((m = /^agent (\S+) refill \(automatic\)$/.exec(t.label))) {
      text = `${capital(m[1]!)} refilled its float from its vault`;
    } else if ((m = /^agent (\S+) paid (.+) from the float$/.exec(t.label))) {
      text = `${capital(m[1]!)} paid ${m[2]} from its float`;
    } else if ((m = /^drip cranked (\S+) ADA into (\S+)$/.exec(t.label))) {
      text = `Linear vesting drip moved ${m[1]} ADA into ${m[2]}'s vault`;
    }
    if (text) rows.push({ at, hash: t.txHash, text });
  }
  return rows;
}

/** The live agent's own transactions from its log. */
function liveRows(live: LiveStatus | null): Row[] {
  if (!live) return [];
  return live.events.flatMap((e): Row[] => {
    if (!e.hash) return [];
    if (e.kind === "pay") return [{ at: e.at, hash: e.hash, text: `Live ${live.vault ?? "agent"} payment, ${fmtShort(e.amount ?? 0)} ADA to seller` }];
    if (e.kind === "refill")
      return [{ at: e.at, hash: e.hash, text: e.amount === undefined ? e.text : `Refill of ${fmtShort(e.amount)} test ADA${e.fee ? ` (paid ${fmt(e.fee)} ADA fee)` : ""}` }];
    return [{ at: e.at, hash: e.hash, text: e.text }];
  });
}

let logKey = "";
function drawLog(d: DeploymentRecord): void {
  const now = Date.now();
  const byHash = new Map<string, Row>();
  // The record names an owner's co-sign; the log may carry the same refill too.
  for (const r of [...recordRows(d), ...liveRows(S.live)]) if (!byHash.has(r.hash)) byHash.set(r.hash, r);
  const rows = [...byHash.values()].sort((a, b) => b.at - a.at).slice(0, 8);
  const key = `${rows.map((r) => `${r.hash}${r.text}`).join("|")}#${Math.floor(now / 30_000)}`;
  if (key === logKey) return;
  const old = new Set(logKey.split("#")[0]!.split("|"));
  const fresh = logKey !== "";
  logKey = key;
  $("#txlog").replaceChildren(
    ...rows.map((r) =>
      h(
        "li",
        fresh && !old.has(`${r.hash}${r.text}`) ? { class: "enter" } : {},
        h("code", {}, shortHash(r.hash)),
        h("span", { class: "what" }, r.text, h("span", { class: "muted" }, ` · ${ago(r.at, now)}`)),
        ext(explorer(r.hash), "Explorer"),
      ),
    ),
  );
  if (rows.length === 0) $("#txlog").replaceChildren(h("li", { class: "muted" }, S.liveError ? "Cannot read the agent's log right now." : "No transactions recorded yet."));
}

let econKey = "";
function drawEconomics(d: DeploymentRecord): void {
  if (S.feeFloor === null) return;
  const key = `${S.feeRate}:${S.feeFloor}:${d.protocol.applyDelay}`;
  if (key === econKey) return;
  econKey = key;
  const delayH = d.protocol.applyDelay / 3_600_000;
  $("#econ-fee").textContent = `${S.feeRate}% or ${fmtShort(S.feeFloor)} ADA floor per refill, whichever is more. Ceilings in code: max 1% and 1 ADA. ${Number.isInteger(delayH) ? `${delayH}h` : `${fmt(delayH)} h`} public delay on updates.`;
}

let moreDrawn = "";
let trailDrawn: VaultHistory | null = null;
function drawMore(d: DeploymentRecord, v: VaultDeployment, feesText: string, waiting: boolean): void {
  $("#m-fees").replaceChildren(
    h("span", {}, `${v.name}, ${thisPer(v.interval)}`),
    h("b", {}, feesText || "reading…"),
    h("span", {}, "Fee rule"),
    h("b", {}, S.feeFloor === null ? "reading…" : `${S.feeRate}%, at least ${fmt(S.feeFloor)} ADA`),
  );
  const off = ownerOff();
  // The form is rebuilt only when what it offers changes, so typed values
  // survive the redraws; its job track and receipt are drawn every time below.
  const key = `${v.name}:${v.maxSpend}:${v.cosignAbove}:${off}:${waiting}:${Boolean(S.job)}:${ownerHeld()}`;
  if (key !== moreDrawn) {
    moreDrawn = key;
    drawLimitsForm(v, off, waiting);
  }
  // The trail follows each new history reading on its own, never the form's draft.
  if (S.history !== trailDrawn) {
    trailDrawn = S.history;
    drawTrail(v);
  }
  const lj = $("#limits-job");
  if (S.job?.place === "limits") redraw(lj, null, () => [jobBox("Changing the limits…", S.job!)]);
  else redraw(lj, `r:${S.receipts.limits?.at ?? ""}`, () => [receiptEl("limits")]);
  void d;
}

function drawLimitsForm(v: VaultDeployment, off: string, waiting: boolean): void {
  // Limits
  $("#m-limits-h").textContent = `Change ${v.name}'s limits`;
  const field = (label: string, name: string, value: bigint) =>
    h("label", { class: "field" }, `${label} `, h("input", { name, type: "number", min: "0", step: "any", value: staleLimits() ? "" : String(toAda(value)), required: "" }), " ADA");
  const submit = h("button", { class: "btn", type: "submit" }, "Sign the change on the server") as HTMLButtonElement;
  submit.disabled = Boolean(S.job || off || waiting || ownerHeld());
  if (ownerHeld()) submit.title = ownerHeld();
  const form = h(
    "form",
    { class: "limits" },
    h(
      "p",
      {},
      staleLimits()
        ? "Your last change is on chain, but this server has not recorded it yet. Another change waits until it has."
        : ownerHeld()
          ? ownerHeld()
        : `Budget ${fmtShort(toAda(v.maxSpend))} ADA a ${per(v.interval)}, approval above ${fmtShort(toAda(v.cosignAbove))} ADA. A change is signed on the server and starts a fresh budget count.`,
    ),
    ...(waiting ? [h("p", {}, "Answer the waiting refill request first: a change now would void it.")] : []),
    field(`Budget per ${per(v.interval)}`, "budget", v.maxSpend),
    field("Approval above", "cosign", v.cosignAbove),
    h("p", { style: "margin-top:8px" }, submit),
    h("div", { id: "limits-job" }),
  ) as HTMLFormElement;
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const data = new FormData(form);
    void runOwner("limits", "limits", "/limits", { name: v.name, budget: String(data.get("budget")), cosign: String(data.get("cosign")) });
  });
  $("#m-limits").replaceChildren(form);
}

function drawTrail(v: VaultDeployment): void {
  if (S.history) {
    const history = S.history;
    const b = h("button", { class: "btn", type: "button" }, "Download the trail (CSV)") as HTMLButtonElement;
    b.disabled = history.spends.length === 0;
    b.addEventListener("click", () => {
      const url = URL.createObjectURL(new Blob([trailCsv(trailRows(v.name, history))], { type: "text/csv" }));
      h("a", { href: url, download: `${trailFileName(v.name)}.csv` }).click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
    $("#m-trail").replaceChildren(
      h("p", {}, `Every spend from ${v.name}'s vault with its transaction hash, ${history.spends.length} in all.`),
      h("p", { style: "margin-top:8px" }, b),
      history.complete ? "" : h("p", {}, `Not checked as complete: ${history.gaps.join("; ")}.`),
    );
  }
}

/** The vesting drips, read only when their panel opens: no reads for a folded panel. */
let dripRead = false;
async function readDrips(): Promise<void> {
  const d = S.d;
  if (!d || dripRead) return;
  dripRead = true;
  const box = $("#m-drip");
  box.replaceChildren("Reading the vesting locks…");
  try {
    const vesting = await vestingUtxos(input, network === "mainnet" ? 1 : 0);
    const now = Date.now();
    const rows: HTMLElement[] = [];
    for (const v of d.vaults.filter((x) => x.budget.policyId === "" && S.vaults.get(x.name)?.open !== false)) {
      const locks = await new Drip(input, new Vault(input, v, contextOf(d))).locks(vesting);
      if (locks.length === 0) continue;
      const s = dripSummary(locks, now);
      rows.push(
        h(
          "p",
          {},
          `Into ${v.name}: ${s.locks} active lock${s.locks === 1 ? "" : "s"} holding ${fmt(toAda(s.locked))} ADA. ${fmt(toAda(s.ready))} ADA has vested and can move now; ${fmt(toAda(s.waiting))} ADA vests until ${new Date(s.lastEnd).toUTCString().slice(5, 22)} UTC.`,
        ),
      );
    }
    box.replaceChildren(
      ...(rows.length ? rows : [h("p", {}, "No vesting drip feeds a vault right now.")]),
      h("p", { style: "margin-top:8px" }, "Moving what has vested is a transaction anyone can send, paying only the network fee; this demo page does not send it."),
    );
  } catch (err) {
    dripRead = false;
    box.replaceChildren(`The vesting locks could not be read: ${failureText(err)}. Close and open this panel to try again.`);
  }
}

function drawWalletCheck(): void {
  const box = $("#m-wallet");
  const names = installedWallets();
  const result = h("p", { style: "margin-top:8px", role: "status" });
  const buttons = names.map((name) => {
    const b = h("button", { class: "btn", type: "button" }, `Check ${name}`);
    b.addEventListener("click", async () => {
      result.textContent = `Asking ${name} to connect…`;
      try {
        await connectWallet(name);
        result.textContent = `${name} connected. This page does not use it: the owner key on this server signs.`;
      } catch (err) {
        const e = err as { info?: string; message?: string; code?: number };
        result.textContent = `${name} refused: ${e.info ?? e.message ?? String(err)}${e.code !== undefined ? ` (code ${e.code})` : ""}.`;
      }
    });
    return b;
  });
  box.replaceChildren(
    h("p", {}, "Not needed for this demo: the owner key on this server signs. This check tells you whether your browser wallet would connect, and shows its exact answer if it refuses."),
    names.length === 0 ? h("p", { style: "margin-top:8px" }, "No Cardano browser wallet is installed in this browser.") : h("p", { style: "margin-top:8px;display:flex;gap:8px;flex-wrap:wrap" }, ...buttons),
    result,
  );
}

async function readRawLog(): Promise<void> {
  const res = await fetch("/api/live-agent").catch(() => null);
  $("#rawlog").textContent = res?.ok ? ((await res.json()) as string[]).join("\n") || "No rounds yet." : "No live agent runs on this server.";
}

/** The request's countdown, the next round and the budget's reset, every second. */
function clock(): void {
  const p = waitingRequest();
  const c = document.getElementById("s3-count");
  if (p && c) c.textContent = mmss(p.request.validUntil - Date.now());
  const v = S.hero;
  if (v) $("#b-reset").textContent = `Resets at ${hhmm(periodEnd(Date.now(), v.interval))} UTC`;
  const live = S.live;
  const st = heroState();
  if (S.liveError || !live || st === "idle" || st === "closed" || st === "frozen") {
    $("#s2-now").textContent = S.liveError
      ? "Cannot read the agent's log right now."
      : st === "closed"
        ? "Its vault is closed."
        : st === "frozen"
          ? "Paused: all agents are frozen. Unfreeze them to resume."
          : "No agent loop runs on this server right now.";
    return;
  }
  const next = live.nextRoundAt;
  const busy = st === "paying" || st === "refilling";
  const rem = next === null ? null : next - Date.now();
  const when = busy || rem === null ? "" : rem > 0 ? ` Next round in ${mmss(rem)}.` : " Next round is due.";
  $("#s2-now").textContent = `Now: ${live.doing}.${when}`;
}

// ---------------------------------------------------------------- wiring

function wire(): void {
  document.addEventListener("click", (e) => {
    const t = (e.target as HTMLElement).closest("button");
    if (!t) return;
    const v = S.hero;
    if (t.id === "btn-fund" && v) void runOwner("s1", "deposit", "/deposit", { name: v.name });
    else if (t.id === "btn-approve" && t.dataset.id) void runOwner("s3", "approve", `/cosign/${t.dataset.id}`);
    else if (t.id === "btn-decline" && t.dataset.id) void decline(t.dataset.id);
    else if (t.id === "btn-freeze") {
      if (S.frozen) void runOwner("stop", "unfreeze", "/unfreeze");
      else $<HTMLDialogElement>("#dlg-freeze").showModal();
    } else if (t.id === "dlg-ok") {
      $<HTMLDialogElement>("#dlg-freeze").close();
      void runOwner("stop", "freeze", "/freeze");
    } else if (t.id === "dlg-cancel") $<HTMLDialogElement>("#dlg-freeze").close();
    else if (t.dataset.jump) {
      const target = $(t.dataset.jump);
      target.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "center" });
      flash(t.dataset.jump);
    }
  });
  $("#m-log-d").addEventListener("toggle", () => void readRawLog());
  $("#m-drip-d").addEventListener("toggle", () => {
    if ($<HTMLDetailsElement>("#m-drip-d").open) void readDrips();
  });
}

/**
 * Decline: the server removes the request; nothing is signed or sent. Its
 * controls stay off until the answer; a lost answer is settled by the queue,
 * and said to be unknown when the queue cannot settle it.
 */
async function decline(id: string): Promise<void> {
  if (S.job || ownerOff()) return;
  const vault = S.pending.find((p) => p.file === id)?.request.vault ?? S.hero?.name ?? "the agent";
  S.declining = id;
  S.receipts.s3 = undefined;
  draw();
  let answered: { ok: boolean; status: number; error?: string } | null = null;
  try {
    const res = await fetch(`/api/owner/decline/${id}`, { method: "POST" });
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    // A 5xx is the relay's or the signer's failure, not its answer: the
    // decline may have happened, so it is settled by the queue below.
    answered = res.status >= 500 ? null : { ok: res.ok, status: res.status, error: body.error };
  } catch {
    answered = null;
  }
  // The queue as it stands after the answer, read before the controls come back.
  await readLive(true);
  S.declining = null;
  const still = S.pendingError ? null : S.pending.some((p) => p.file === id);
  if (answered?.ok) {
    // Gone from the queue whatever the read after it said.
    S.consumed.add(id);
    S.pending = S.pending.filter((p) => p.file !== id);
    S.receipts.s3 = { ok: true, text: "Declined: nothing was signed or sent", at: Date.now() };
    S.declined.push({ vault, at: Date.now() });
  } else if (answered) {
    S.receipts.s3 = { ok: false, text: `Not declined: ${answered.error ?? `status ${answered.status}`}.`, at: Date.now() };
  } else if (still === true) {
    S.receipts.s3 = { ok: false, text: "Not declined: the server did not answer, and the request is still waiting.", at: Date.now() };
  } else {
    S.receipts.s3 = {
      ok: false,
      text: `Unknown: the server did not answer, and the request ${still === false ? "no longer waits" : "could not be read again"}; it may have been declined`,
      at: Date.now(),
    };
  }
  draw();
}

async function start(): Promise<void> {
  // A press this browser sent before a reload is followed again, never resent:
  // owner actions stay off from the first draw until its record is found.
  const pressed = remembered();
  if (pressed.length) S.unresolved = `the "${pressed[0]!.kind}" press from before this page loaded`;
  skeleton();
  theme();
  wire();
  drawWalletCheck();
  recovering = pressed;
  void drainRecovered();
  // An unreadable record leaves the page up with its reason, and is read
  // again until it answers; the feeds below start either way.
  await readDeployment().catch(() => {});
  const again = setInterval(() => {
    if (S.d) clearInterval(again);
    else void readDeployment().then(() => {
      draw();
      refreshChain();
    }, () => {});
  }, 10_000);
  // The cheap feeds and the clock start at once; the paced chain reads follow
  // and never hold them up.
  await readLive();
  setInterval(() => void readLive(), 5_000);
  setInterval(clock, 1_000);
  clock();
  refreshChain();
  scheduleHistory(0);
  setInterval(() => {
    if (!S.job) refreshChain();
  }, 90_000);
  setInterval(() => scheduleHistory(0), 5 * 60_000);
}

start().catch((err) => {
  // The template replaces #app, so a failure is shown in the page itself.
  const box = document.getElementById("data-error") ?? document.getElementById("app");
  if (box) {
    box.textContent = `Could not load the page: ${(err as Error).message}`;
    box.hidden = false;
  }
});
