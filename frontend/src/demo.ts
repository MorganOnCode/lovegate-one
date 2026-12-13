import "./globals";
import "./demo.css";

import { BlockfrostProvider, KoiosProvider, type IFetcher } from "@meshsdk/core";
import {
  blockfrostThrough,
  budgetLeft,
  contextOf,
  type DeploymentRecord,
  Drip,
  dripSummary,
  failureText,
  Fleet,
  fleetIdentity,
  vaultIdentity,
  fleetOf,
  floatHoldings,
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
  vaultHistory,
  vestingUtxos,
} from "agentic-defi-off-chain";
import type { LiveEvent, LiveStatus } from "agentic-defi-off-chain/live-status";

import { connectWallet, installedWallets } from "./wallet";

// The hosted live demo's console (entry.ts loads it when the dev server
// relays an owner signer). It tells the demo as three steps - the owner funds
// a vault, the agent spends inside its limits, the owner approves anything
// bigger - and shows money moving as each step lands on chain.
//
// Where each figure comes from:
// - the live agent's log, parsed by the dev server (/api/live-agent/status)
//   every 5 seconds: what the agent is doing, its payment's stage, the
//   figures it read at the start of its round, and its confirmed payments;
// - the co-sign queue (/api/pending) every 5 seconds;
// - the chain, through the dev server's relay, every 90 seconds and after
//   each owner action: the fleet's freeze, each vault's balance and budget,
//   the protocol fee, and the hero vault's spends this period.
// Motion runs only when a reading changes: a payment or refill the page has
// not seen before moves a coin; the first reading only draws.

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

const ADA = 1_000_000;
const toAda = (l: bigint) => Number(l) / ADA;
const fmt = (n: number) => n.toFixed(2);
const fmtShort = (n: number) => (Number.isInteger(n) ? String(n) : fmt(n));
const hhmm = (t: number) => new Date(t).toISOString().slice(11, 16);
const mmss = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
const shortHash = (h: string) => `${h.slice(0, 4)}…${h.slice(-4)}`;
const explorer = (hash: string) => `https://${network === "mainnet" ? "" : `${network}.`}cardanoscan.io/transaction/${hash}`;
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
const per = (interval: number) => (interval === 3_600_000 ? "hour" : interval === 86_400_000 ? "day" : `${interval / 3_600_000} h`);
const thisPer = (interval: number) => (interval === 3_600_000 ? "this hour" : interval === 86_400_000 ? "today" : "this period");

function h(tag: string, attrs: Record<string, string> = {}, ...children: (Node | string)[]): HTMLElement {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  for (const c of children) el.append(c);
  return el;
}
const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;

// ---------------------------------------------------------------- state

/** `asked` orders when the read began (see tick), `at` is when it answered, `key` the vault it read. */
type ChainVault = { open: boolean; balance: number; used: number; at: number; asked: number; key: string };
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
  wallet: null as { ada: number; at: number; asked: number; name: string; key: string } | null,
  feeFloor: null as number | null,
  feeRate: null as number | null,
  history: null as { key: string; read: VaultHistory } | null,
  /** The owner signer answers and acts on this page's deployment. */
  signer: false,
  signerWhy: "",
  /** The fleet identity the signer's last yes was checked against. */
  signerFleet: null as string | null,
  /** An owner job the signer reports running, which may be another page's. */
  signerRunning: null as string | null,
  job: null as (Job & { place: OwnerPlace; kind: string; path?: string }) | null,
  /** An owner action whose outcome the page could not read: owner controls stay off. */
  unresolved: null as string | null,
  /** The latest job the signer named when last read ("none" before any): every press names it. */
  signerLatest: null as string | null,
  /** A job of unknown outcome the signer holds every press but a freeze for, and the fleet it ran for. */
  signerUnresolved: null as { id: string; fleet: string } | null,
  /** The last signer read was a well-formed answer for the fleet shown. */
  signerReadOk: false,
  /** The fleet an uncertain press was made for, when known. */
  unresolvedFleet: null as string | null,
  /** The saved press the shown notice is about (its request ID), or null for another job's notice. */
  unresolvedPress: null as string | null,
  /** The job the page's lock names, when it names one. */
  unresolvedJob: null as string | null,
  /**
   * The signer itself reported holding that job: only then does its no
   * longer holding it (another page acknowledged it) end this page's lock.
   * A press whose job could not be read, or that the signer lost, stays
   * locked here until this page's operator checks the chain.
   */
  unresolvedSeen: false,
  /** Counts each notice lockUnknown shows, so an answer is applied only to the notice it was about. */
  lockGen: 0,
  /** Hashes already drawn, so each payment or refill moves a coin once. */
  seen: new Set<string>(),
  /** Spends the hero's history has read; a refill it has not read asks for a new reading. */
  seenHistory: new Set<string>(),
  firstLive: true,
  liveError: false,
  /** The last queue read failed: the requests shown are from the reading before. */
  pendingError: false,
  /** Every file the last good queue read listed, or null before one succeeded. */
  queueFiles: null as Set<string> | null,
  /** Re-reading the record, fleet and queue after another page's owner job ended. */
  remoteRefresh: false,
  /** When the latest observed end or replacement of another page's job was seen; reads must begin after it. */
  remoteSince: 0,
  /** When the last successful deployment read, fleet read and queue read began or ended. */
  deploymentAt: 0,
  fleetAt: 0,
  queueAt: 0,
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
  /** Requests declined from this page, for the activity list: a decline leaves no record on chain. */
  declined: [] as { vault: string; at: number; cleared?: boolean }[],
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
  /**
   * An owner step the signer sent whose outcome the chain has not settled,
   * or one it cannot read its record of: its words for the held controls.
   */
  ownerUnsettled: "",
  /** The co-sign the signer keeps as started but not settled on chain: its request id and whether it was signed (undefined: not known). */
  cosignUnsettled: null as { hash: string; signed: boolean | undefined } | null,
  /** The signer cannot read its record of an earlier owner step, so it refuses a decline too. */
  ownerUnreadable: false,
};

// ---------------------------------------------------------------- skeleton

function skeleton(): void {
  $("#app").outerHTML = `
<div class="wrap" id="app">
  <header class="top">
    <div class="brand">
      <svg class="mark" viewBox="0 0 40 40" aria-hidden="true">
        <rect width="40" height="40" rx="10" />
        <g transform="translate(8 8) scale(0.75)">
          <path class="mark-gate" d="M8 25V14a8 8 0 0 1 16 0v11M8 25h16" />
          <path class="mark-heart" d="M16 21.2c-2.9-2-4.4-3.6-4.4-5.3 0-1.3 1-2.3 2.2-2.3.9 0 1.7.5 2.2 1.3.5-.8 1.3-1.3 2.2-1.3 1.2 0 2.2 1 2.2 2.3 0 1.7-1.5 3.3-4.4 5.3z" />
        </g>
      </svg>
      <div>
        <h1>LG1 <span class="by">by Lovegate</span></h1>
        <p>Give your AI agent a budget, not your wallet.</p>
      </div>
    </div>
    <div class="chips">
      <span class="chip">Network <b>${network === "mainnet" ? "Mainnet" : `${network[0]!.toUpperCase()}${network.slice(1)}, test ADA`}</b></span>
      <span class="chip">Owner <b>demo key on this server</b> · no wallet needed</span>
    </div>
  </header>
  <p class="lede">You put test ADA in a vault for each AI agent. The agent can take only its budget each period, and any single refill over your approval limit waits for you. The Cardano chain enforces both.</p>
  <p class="notice" id="notice" role="alert" hidden></p>

  <div class="banner" id="banner" hidden role="status">
    <span class="ico" aria-hidden="true">!</span>
    <p id="banner-text"></p>
    <span class="count" id="banner-count"></span>
  </div>

  <section class="steps" aria-label="How the demo goes">
    <article class="card step" id="step1">
      <div class="k"><span class="num">1</span> You</div>
      <h3 id="s1-title">Fund the agent's vault</h3>
      <p class="say">The money stays in a vault on chain. Only you can take it all back.</p>
      <p class="state" id="s1-state">Reading the vault…</p>
      <div class="act" id="s1-act"></div>
    </article>
    <article class="card step now" id="step2">
      <div class="k"><span class="num">2</span> The agent</div>
      <h3>Watch it spend inside its limits</h3>
      <p class="say" id="s2-say"></p>
      <p class="state" id="s2-state">Reading the agent…</p>
      <div class="act"><span class="muted" id="s2-sub">Nothing to press: it runs by itself.</span></div>
    </article>
    <article class="card step" id="step3">
      <div class="k"><span class="num">3</span> You</div>
      <h3>Approve anything bigger</h3>
      <p class="say" id="s3-say"></p>
      <div id="s3-body"><p class="state">Nothing to approve yet</p></div>
      <div class="act" id="s3-act"></div>
    </article>
  </section>

  <div class="grid">
    <div class="col">
      <section class="card" id="hero" aria-labelledby="hero-name">
        <div class="body">
          <div class="who" style="justify-content: space-between; flex-wrap: wrap">
            <div class="who">
              <div class="av" aria-hidden="true" id="hero-av"></div>
              <div>
                <h2 id="hero-name"></h2>
                <p id="hero-role">Buys data from a paid API, one call at a time. Runs on this server.</p>
              </div>
            </div>
            <span class="pill" id="hero-pill"></span>
          </div>

          <div class="doing">
            <div>
              <div class="lbl">Doing now</div>
              <div class="what" id="now-what">Reading its log…</div>
              <div id="now-track"></div>
            </div>
            <div class="ringwrap">
              <div class="ring" aria-hidden="true">
                <svg viewBox="0 0 44 44"><circle cx="22" cy="22" r="19" fill="none" stroke="var(--line)" stroke-width="4"/><circle id="ring-arc" cx="22" cy="22" r="19" fill="none" stroke="var(--accent)" stroke-width="4" stroke-linecap="round" stroke-dasharray="119.4" stroke-dashoffset="0"/></svg>
                <span class="t" id="ring-t">–</span>
              </div>
              <span>Next<br>round</span>
            </div>
            <div class="last" id="now-last"></div>
          </div>

          <div class="flow" id="flow" aria-label="Where the money goes">
            <div class="node" id="n-owner"><div class="nl">You</div><div class="nv" style="font-size:var(--t-md)">Owner</div><div class="ns">demo key</div></div>
            <div class="edge" aria-hidden="true"></div>
            <div class="node vault" id="n-vault"><div class="nl" id="l-vault">The vault</div><div class="nv"><span id="v-vault">–</span> <small>ADA</small></div><div class="ns">yours to take back</div></div>
            <div class="edge gate" aria-hidden="true"><span class="gatebox" id="gate"></span></div>
            <div class="node" id="n-wallet"><div class="nl" id="l-wallet">Its wallet</div><div class="nv"><span id="v-wallet">–</span> <small>ADA</small></div><div class="ns">it pays from here</div></div>
            <div class="edge" aria-hidden="true"></div>
            <div class="node" id="n-seller"><div class="nl">Data seller</div><div class="nv"><span id="v-calls">–</span> <small>calls</small></div><div class="ns" id="l-calls"></div></div>
            <div class="feeline"><div class="node" id="n-fee"><span class="nl">Protocol fee per refill</span><span class="nv" id="v-fee">–</span><span class="ns" id="v-fees"></span></div></div>
            <div class="coins" id="coins"></div>
          </div>

          <div class="meter">
            <div class="mhead">
              <h3 id="b-title">Budget this period</h3>
              <span class="big"><span id="b-left">–</span> <small id="b-of"></small></span>
            </div>
            <div class="bar" id="bar" role="meter" aria-label="Budget used this period" aria-valuemin="0"></div>
            <div class="mfoot"><span id="b-used"></span><span id="b-reset"></span></div>
          </div>

          <div class="meter">
            <div class="mhead">
              <h3 id="p-title">Paid to the seller this period</h3>
              <span class="muted" style="font-size:var(--t-sm)"><b id="p-paid" style="color:var(--fg)">–</b> · one block per paid call</span>
            </div>
            <div class="ticks" id="ticks" aria-hidden="true"></div>
          </div>

          <div class="facts">
            <div>Approval needed above<b id="f-cosign">–</b></div>
            <div>Agent key valid until<b id="f-expiry">–</b></div>
            <div>Most it can lose this period<b id="f-loss">–</b></div>
          </div>
        </div>
      </section>

      <section class="card" id="feedcard" aria-labelledby="feed-h">
        <header><h2 id="feed-h">What happened</h2><span class="muted" style="font-size:var(--t-xs)">newest first · times in UTC</span></header>
        <div class="body" style="padding: var(--s2) 0 var(--s2)">
          <ul class="feed" id="feed"></ul>
        </div>
      </section>
    </div>

    <div class="col">
      <section class="card" id="rostercard" aria-labelledby="roster-h">
        <header><h2 id="roster-h">Your agents</h2><span class="muted" style="font-size:var(--t-xs)" id="roster-count"></span></header>
        <div class="body" style="padding: var(--s3) 0 var(--s2)">
          <ul class="roster" id="roster"></ul>
        </div>
      </section>

      <section class="card stopbox" id="stopbox" aria-labelledby="stop-h">
        <h2 id="stop-h">Emergency stop</h2>
        <p id="stop-say">If something looks wrong, stop every agent taking money from its vault. Money already in an agent's wallet stays spendable.</p>
        <div id="stop-job"></div>
        <div><button class="btn stop" type="button" id="btn-freeze">Freeze all agents</button></div>
      </section>

      <section class="card" id="morecard" aria-label="More">
        <details class="more"><summary>Fees the protocol earned</summary><div class="in kv" id="m-fees"></div></details>
        <details class="more"><summary id="m-limits-h">Change the agent's limits</summary><div class="in" id="m-limits"></div></details>
        <details class="more" id="m-log-d"><summary>The agent's raw log</summary><div class="in"><pre id="rawlog">Opening…</pre></div></details>
        <details class="more"><summary>Download the spending trail</summary><div class="in" id="m-trail">Reading the vault's history…</div></details>
        <details class="more" id="m-drip-d"><summary>Vesting drips into the vaults</summary><div class="in" id="m-drip">Opens a read of the vesting locks.</div></details>
        <details class="more"><summary>Check my wallet</summary><div class="in" id="m-wallet"></div></details>
      </section>
    </div>
  </div>
</div>
<dialog id="dlg-freeze" aria-labelledby="dlg-h">
  <h2 id="dlg-h">Freeze all agents?</h2>
  <p>Every agent stops taking money from its vault until you unfreeze. Money already in an agent's wallet stays spendable.</p>
  <p>It takes two transactions on chain: a proposal, then the change after the fleet's waiting time. Allow a few minutes.</p>
  <p id="dlg-waiting" hidden>A refill request is waiting for you: after a freeze it can no longer be signed, and the agent asks again later.</p>
  <div class="row"><button class="btn" type="button" id="dlg-cancel">Cancel</button><button class="btn danger" type="button" id="dlg-ok">Freeze all agents</button></div>
</dialog>`;
}

// ---------------------------------------------------------------- owner actions

/** Owner actions go to the server's signer only, and only while it acts on this page's deployment. */
function ownerOff(): string {
  if (S.unresolved) return `Owner actions are off until the outcome of ${S.unresolved} is known.`;
  // A press another tab of this browser sent is open until it is settled,
  // whatever the signer says: a restarted signer reports idle without it.
  if (!S.job && remembered()) return "Owner actions are off until the outcome of an earlier press in this browser is known.";
  if (S.declining) return "Declining the waiting request…";
  if (S.signerRunning && !S.job) return "Another owner action is running on this server; owner actions wait until it ends.";
  if (S.remoteRefresh) return "Reading what another owner action changed; owner actions wait until then.";
  // The signer's yes holds only for the fleet it was checked against.
  if (!S.signer || !S.d || S.signerFleet !== fleetIdentity(S.d)) return S.signerWhy || "Reaching the owner signer…";
  return "";
}

// One signer read at a time: the chain refresh and the short poll share it.
let signerRead: Promise<void> | null = null;
function readSignerShared(d: DeploymentRecord): Promise<void> {
  signerRead ??= readSigner(d).finally(() => (signerRead = null));
  return signerRead;
}

async function readSigner(d: DeploymentRecord): Promise<void> {
  type Unreconciled = { fleet?: string | null; kind: "limits" | "cosign" | "unreadable"; vault: string | null; hash: string | null; confirmed: boolean; signed?: boolean };
  let info: {
    connection?: string;
    fleet?: string | null;
    depositVault?: string | null;
    running?: string | null;
    unreconciled?: Unreconciled | null;
    latest?: string | null;
    unresolved?: string | null;
    unresolvedFleet?: string | null;
  } | null = null;
  const asked = Date.now();
  try {
    const res = await fetch("/api/owner/info");
    info = res.ok && (res.headers.get("content-type") ?? "").includes("json") ? await res.json() : null;
  } catch {
    info = null;
  }
  // Checked against the fleet shown now: a read begun for an earlier record
  // never enables signing for a newer one.
  const shown = S.d;
  S.signer = Boolean(shown && fleetIdentity(shown) === fleetIdentity(d) && info?.fleet && info.fleet === fleetIdentity(shown) && info.connection?.startsWith(`${network} via `));
  S.signerFleet = S.signer && shown ? fleetIdentity(shown) : null;
  S.depositVault = S.signer ? (info?.depositVault ?? null) : null;
  // Only an answer that states its hold, either way, says anything about it:
  // a missing or malformed field is no evidence that nothing is held.
  const shaped = Boolean(
    info &&
      (info.latest === null || typeof info.latest === "string") &&
      (info.unresolved === null || (typeof info.unresolved === "string" && typeof info.unresolvedFleet === "string")),
  );
  S.signerReadOk = shaped && S.signer;
  if (info && shaped) {
    S.signerLatest = typeof info.latest === "string" ? info.latest : "none";
    S.signerUnresolved = typeof info.unresolved === "string" && typeof info.unresolvedFleet === "string" ? { id: info.unresolved, fleet: info.unresolvedFleet } : null;
    // The signer holds every press after a job of unknown outcome, whichever
    // page started it, until a page showing its fleet acknowledges it.
    if (S.signerUnresolved && !S.unresolved && !S.job) {
      S.unresolvedJob = S.signerUnresolved.id;
      lockUnknown(`an earlier owner action (job ${S.signerUnresolved.id})`, true, () => void (S.d && readSignerShared(S.d)), "it stopped, and a transaction may already be submitted: check the fleet, the queue and the vault on chain", S.signerUnresolved.fleet);
      S.unresolvedSeen = true;
    } else if (S.signerUnresolved && S.unresolved && S.signerUnresolved.id === S.unresolvedJob) {
      S.unresolvedSeen = true;
    } else if (S.signerReadOk && S.unresolvedFleet !== null && S.signerFleet === S.unresolvedFleet && !S.signerUnresolved && S.unresolvedJob && S.unresolved && S.unresolvedSeen) {
      // Another page acknowledged it: only the signer of the fleet the press
      // was made for says so, never one now serving a replacement fleet, and
      // only for this browser's own press when it ran as that very job.
      const id = S.unresolvedJob;
      const gen = S.lockGen;
      const saved = S.unresolvedPress;
      S.unresolvedSeen = false;
      void pressEndsWith(id, saved).then((ends) => {
        if (!ends || S.lockGen !== gen || !S.unresolved) return;
        endPress(saved);
        $("#notice").hidden = true;
        draw();
      });
    }
  }
  // Only the signer's own verified answer ends a job: an outage or a mismatched
  // answer keeps the last one known, so an outage never reads as its result.
  if (S.signer) {
    const wasRunning = S.signerRunning;
    S.signerRunning = typeof info?.running === "string" ? info.running : null;
    // Idle is not the result: what that job changed is read before any control opens.
    if (wasRunning && S.signerRunning !== wasRunning && !S.job) {
      S.remoteSince = tick();
      void afterRemoteJob();
    }
  }
  // The signer's word on a confirmed step its files missed holds for every
  // page and survives a reload; without the signer, the last word stands.
  const kept = S.signer ? (info?.unreconciled ?? null) : undefined;
  // Only a step the chain confirmed says the record or the queue is behind,
  // and only for the fleet it ran for: another fleet's step marks nothing
  // here (a same-name vault included), though the signer still holds writes.
  const ours = Boolean(kept && shown && (kept.fleet === null || kept.fleet === undefined || kept.fleet === fleetIdentity(shown)));
  const open = kept?.confirmed && kept.hash && ours ? { ...kept, hash: kept.hash } : kept === undefined ? undefined : null;
  if (open !== undefined && asked >= S.limitsStaleAt) S.limitsStale = open?.kind === "limits" && open.vault ? { vault: open.vault, hash: open.hash } : null;
  if (open !== undefined) S.cosignOnChain = open?.kind === "cosign" ? open.hash : null;
  if (open?.kind === "cosign") {
    S.consumed.add(open.hash);
    S.pending = S.pending.filter((p) => p.file !== open.hash);
  }
  if (kept !== undefined) {
    // Signed means it may have been sent; before that this server kept it
    // only, and cannot tell yet whether it went out.
    const what = kept?.kind === "limits" ? "limits change" : "approval";
    S.ownerUnsettled =
      kept?.kind === "unreadable"
        ? "This server cannot read its record of an earlier owner step, so funding, approving, declining and limits changes wait until it can."
        : kept?.confirmed && !ours
          ? "An owner step for another deployment is on chain but not yet in that deployment's own record, so funding, approving and limits changes wait until it is."
          : kept && !kept.confirmed
          ? kept.signed === false
            ? `An earlier ${what} was started, and this server cannot tell yet whether it was sent, so funding, approving and limits changes wait until it can.`
            : `An earlier ${what} ${kept.signed ? "was signed and " : ""}may have been sent; the chain has not settled it yet, so funding, approving and limits changes wait until it does.`
          : "";
    S.cosignUnsettled = kept?.kind === "cosign" && !kept.confirmed && kept.hash ? { hash: kept.hash, signed: kept.signed } : null;
    S.ownerUnreadable = kept?.kind === "unreadable";
  }
  S.signerWhy = S.signer
    ? ""
    : info
      ? "This server's owner signer acts on another deployment or network than this page shows, so owner actions are off."
      : "This server's owner signer is not answering, so owner actions are off until it does.";
  // An open press this tab is not yet following, such as one another tab
  // sent, is followed here by its own record; nothing is sent again.
  if (!S.unresolved && !S.job && remembered()) recoverNext();
}

const randomId = () => [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, "0")).join("");

// The press being followed, kept in this browser before it is sent: a reload
// finds it again by its request id instead of losing an action whose outcome
// is not known yet.
type Pressed = { requestId: string; kind: string; place: OwnerPlace; path: string; target?: Target };
/**
 * What a press was made for: the fleet shown, and for a vault's own action
 * that vault (its identity and name). A result is applied to the page only
 * while it still shows that fleet and vault; a press kept by an older page
 * has no target and changes no figures.
 */
type Target = { fleet: string; vault: string | null; name: string | null };
function onTarget(t: Target | undefined): boolean {
  return Boolean(t && S.d && fleetIdentity(S.d) === t.fleet && (t.vault === null || S.d.vaults.some((v) => vaultIdentity(v) === t.vault)));
}
const PRESSED = "devex-demo-owner-press";
const PRESS_KEY = `${PRESSED}:`;
type Saved = Pressed & { savedAt?: number };
/**
 * Every press this browser sent whose outcome is still open, oldest first.
 * Each press has a storage key of its own, written and removed by itself, so
 * no tab rewrites a record another tab holds. A page from before this kept
 * one press, or a list, under the bare key: it is still read, and an entry
 * there is removed only by its own press.
 */
function presses(): Pressed[] {
  const valid = (p: unknown): p is Saved => typeof (p as Saved | null)?.requestId === "string" && /^[0-9a-f]{16}$/.test((p as Saved).requestId);
  const found: Saved[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k?.startsWith(PRESS_KEY)) continue;
      const p: unknown = JSON.parse(localStorage.getItem(k) ?? "null");
      if (valid(p) && k === PRESS_KEY + p.requestId) found.push(p);
    }
    const legacy: unknown = JSON.parse(localStorage.getItem(PRESSED) ?? "null");
    for (const p of Array.isArray(legacy) ? legacy : legacy ? [legacy] : []) if (valid(p) && !found.some((x) => x.requestId === p.requestId)) found.push({ ...p, savedAt: 0 });
  } catch {
    return found;
  }
  return found.sort((a, b) => (a.savedAt ?? 0) - (b.savedAt ?? 0));
}
/** False when this browser cannot keep the press: it is then not sent. */
function remember(p: Pressed): boolean {
  try {
    localStorage.setItem(PRESS_KEY + p.requestId, JSON.stringify({ ...p, savedAt: Date.now() }));
    return localStorage.getItem(PRESS_KEY + p.requestId) !== null;
  } catch {
    return false;
  }
}
/** The oldest open press: the one a notice and a reload recover first. */
function remembered(): Pressed | null {
  return presses()[0] ?? null;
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
async function runOwner(place: OwnerPlace, kind: string, path: string, body?: unknown, fleet = S.d ? fleetIdentity(S.d) : null): Promise<void> {
  if (S.job || ownerOff()) return;
  // The press names the fleet it was made for; the server refuses it for any other.
  if (!S.d || fleet === null || fleet !== fleetIdentity(S.d)) {
    S.receipts[place] = { ok: false, text: "Not started: the fleet shown changed after you pressed; check it and press again", at: Date.now() };
    draw();
    return;
  }
  // A vault's own action names that exact vault too: the deposit and limits by
  // their body, an approval by the vault its request draws from.
  const name = (body as { name?: string } | undefined)?.name ?? (kind === "approve" ? S.pending.find((p) => path === `/cosign/${p.file}`)?.request.vault : undefined) ?? null;
  const vaultEntry = name === null ? undefined : S.d.vaults.find((v) => v.name === name);
  const target: Target = { fleet, vault: vaultEntry ? vaultIdentity(vaultEntry) : null, name: vaultEntry ? name : null };
  const requestId = randomId();
  if (!remember({ requestId, kind, place, path, target })) {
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
      headers: {
        "content-type": "application/json",
        "x-owner-request": requestId,
        "x-owner-fleet": fleet,
        // The signer runs nothing pressed on a reading older than its latest job.
        "x-owner-after": S.signerLatest ?? "none",
        ...(target.vault ? { "x-owner-vault": target.vault } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    job = await res.json();
  } catch {
    return recoverRequest({ requestId, kind, place, path, target });
  }
  if (res.status >= 400 && res.status < 500 && job.error) {
    // Refused before anything ran: nothing to reconcile.
    forget(requestId);
    S.job = null;
    S.receipts[place] = { ok: false, text: `Not started: ${job.error}.`, at: Date.now() };
    draw();
    // Refused because another press, perhaps from another tab, came first:
    // that press is followed now, never pressed again.
    recoverNext();
    return;
  }
  if (!res.ok || !job.id) return recoverRequest({ requestId, kind, place, path, target });
  S.signerLatest = job.id;
  await followJob({ ...job, place, kind, path, target, requestId });
}

type PageJob = Job & { place: OwnerPlace; kind: string; path?: string; target?: Target; requestId: string };
async function followJob(job: PageJob): Promise<void> {
  let done = job;
  S.job = done;
  draw();
  while (done.state === "running") {
    await new Promise((r) => setTimeout(r, 3000));
    try {
      const res = await fetch(`/api/owner/jobs/${job.id}`);
      if (res.status === 404) {
        S.unresolvedJob = job.id ?? null;
        return lockUnknown(`"${job.action}"`, true, () => void followJob(job), "", job.target?.fleet ?? null, job.requestId);
      }
      if (!res.ok) throw new Error(`status ${res.status}`);
      done = { ...(await res.json()), place: job.place, kind: job.kind, path: job.path, target: job.target, requestId: job.requestId };
      S.job = done;
      draw();
    } catch {
      S.unresolvedJob = job.id ?? null;
      return lockUnknown(`"${job.action}"`, false, () => void followJob(job), "", job.target?.fleet ?? null, job.requestId);
    }
  }
  const hashes = txHashes(done.log ?? [], job.kind);
  const failure = (done.log ?? []).find((l) => l.startsWith("failed: "))?.slice(8) ?? "";
  // The track steps through every stage the job reached before its receipt replaces it.
  S.job = done;
  await trackSettled(done);
  S.job = null;
  // A result changes this page's figures only while it shows what was
  // pressed for, and moves money on screen only for the agent featured now.
  const here = onTarget(job.target);
  const featured = here && (job.target!.vault === null || Boolean(S.hero && vaultIdentity(S.hero) === job.target!.vault));
  const elsewhere = !here
    ? " (for the fleet or vault shown when it was pressed, which this page no longer shows)"
    : !featured && job.target?.name
      ? ` (for ${job.target.name})`
      : "";
  if (done.state === "done") {
    endPress(job.requestId);
    if (here) settled(job.kind, job.path);
    S.receipts[job.place] = { ok: true, text: `${DONE_TEXT[job.kind] ?? "Done"}${elsewhere}`, hashes, at: Date.now() };
    if (featured) ownerLanded(done, hashes);
  } else if (chainDone(job.kind, hashes)) {
    // Every transaction the action needed is on chain; only the server's own
    // bookkeeping after it failed. Nothing is left to sign, so owner actions
    // come back, but the receipt says what failed instead of claiming success.
    endPress(job.requestId);
    if (here) settled(job.kind, job.path);
    S.receipts[job.place] = { ok: false, text: `${DONE_TEXT[job.kind] ?? "Done"}${elsewhere}: on chain, but the server's own records were not all updated afterwards`, hashes, at: Date.now() };
    const changed = hashes.filter((x) => x.onChain).at(-1);
    if (here && job.kind === "limits" && changed && job.target?.name) {
      S.limitsStale = { vault: job.target.name, hash: changed.hash };
      S.limitsStaleAt = Date.now();
    }
    if (featured) ownerLanded(done, hashes);
  } else if (failure.startsWith("refused before signing")) {
    endPress(job.requestId);
    S.receipts[job.place] = { ok: false, text: `Not signed: ${failure.replace(/^refused before signing: /, "")}.`, at: Date.now() };
  } else {
    // It may have sent a transaction: owner actions stay off until the
    // operator has checked the chain, never offering another signature first.
    S.receipts[job.place] = { ok: false, text: `Stopped: ${failure || "no reason given"}.`, hashes, at: Date.now() };
    S.unresolvedJob = done.id ?? null;
    lockUnknown(`"${done.action}"`, true, () => void followJob(done), failure, job.target?.fleet ?? null, job.requestId);
    return;
  }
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
    S.fleetSettledAt = tick();
  }
}

/**
 * Whether the notice about press `press` (null: a notice about another job,
 * which ends no saved press) may end with the hold on job `id`. The press ends
 * only with its own job, or with the operator's check of the press itself
 * (`id` null) while the signer still has no record of it; a press already retired, such as by another tab, ends nothing
 * more. Otherwise it is locked again under its own record. Other open presses
 * are never touched here: endPress follows the next one.
 */
async function pressEndsWith(id: string | null, press: string | null): Promise<boolean> {
  const open = () => presses().find((x) => x.requestId === press) ?? null;
  const p = open();
  if (!p) return true;
  if (id === null) {
    // The operator's check releases only a press the signer still has no
    // record of: an earlier lookup may have come before the signer admitted
    // it, so a job found now is followed, and an unreadable answer keeps it.
    let missing = false;
    try {
      missing = (await fetch(`/api/owner/requests/${p.requestId}`)).status === 404;
    } catch {
      missing = false;
    }
    if (missing || !open()) return true;
    $("#notice").textContent = `Finding what happened to the "${p.kind}" press; owner actions are off until then.`;
    void recoverRequest(p);
    return false;
  }
  const ran = await pressRanAs(p, id);
  if (ran || !open()) return true;
  S.unresolvedJob = null;
  lockUnknown(`the "${p.kind}" press`, true, () => void recoverRequest(p), "", p.target?.fleet ?? null, p.requestId);
  return false;
}

/** Forget press `requestId` alone, never another press still open. */
function forget(requestId: string): void {
  try {
    localStorage.removeItem(PRESS_KEY + requestId);
    const legacy: unknown = JSON.parse(localStorage.getItem(PRESSED) ?? "null");
    const list = Array.isArray(legacy) ? legacy : legacy ? [legacy] : [];
    if (list.some((p) => (p as Pressed | null)?.requestId === requestId)) {
      const rest = list.filter((p) => (p as Pressed | null)?.requestId !== requestId);
      if (rest.length) localStorage.setItem(PRESSED, JSON.stringify(rest));
      else localStorage.removeItem(PRESSED);
    }
  } catch {
    // An unreadable store keeps the press: the next notice still names it.
  }
}

/**
 * The notice is over: press `requestId` (when it names one) is forgotten, and
 * the notice is retired, so an answer still on its way about it changes nothing.
 */
function endPress(requestId: string | null): void {
  if (requestId !== null) forget(requestId);
  S.unresolved = null;
  S.unresolvedJob = null;
  S.unresolvedPress = null;
  S.lockGen++;
  // Another open press, such as one another tab sent, is followed next; this
  // runs after the caller has drawn the end of this one.
  queueMicrotask(recoverNext);
}

function recoverNext(): void {
  const next = remembered();
  if (!next || S.unresolved || S.job) return;
  S.unresolved = `the "${next.kind}" press`;
  S.unresolvedPress = next.requestId;
  $("#notice").textContent = `Finding what happened to ${S.unresolved}; owner actions are off until then.`;
  $("#notice").hidden = false;
  draw();
  void recoverRequest(next);
}

/** Whether the signer's record of press `p` is job `id`; false when it cannot say. */
async function pressRanAs(p: Pressed, id: string): Promise<boolean> {
  try {
    const res = await fetch(`/api/owner/requests/${p.requestId}`);
    return res.ok && ((await res.json()) as { id?: unknown }).id === id;
  } catch {
    return false;
  }
}

async function recoverRequest(p: Pressed): Promise<void> {
  try {
    const res = await fetch(`/api/owner/requests/${p.requestId}`);
    if (res.status === 404) {
      S.unresolvedJob = null;
      return lockUnknown(`the "${p.kind}" press`, true, () => void recoverRequest(p), "", p.target?.fleet ?? null, p.requestId);
    }
    if (!res.ok) throw new Error(`status ${res.status}`);
    const job = (await res.json()) as Job & { fleet?: string; vault?: string | null };
    // A press kept by an older page names no target: the signer's job says
    // which fleet and vault it ran for.
    const target = p.target ?? (typeof job.fleet === "string" ? { fleet: job.fleet, vault: job.vault ?? null, name: null } : undefined);
    return await followJob({ ...job, place: p.place, kind: p.kind, path: p.path, target, requestId: p.requestId });
  } catch {
    S.unresolvedJob = null;
    lockUnknown(`the "${p.kind}" press`, false, () => void recoverRequest(p), "", p.target?.fleet ?? null, p.requestId);
  }
}

/**
 * Turn owner actions off and say what is known. `missing` (no record, or a
 * failure after which a transaction may be on chain) offers the operator's
 * own check of the chain as the only way out.
 */
function lockUnknown(what: string, missing: boolean, retry: () => void, failure = "", fleet: string | null = null, press: string | null = null): void {
  S.job = null;
  S.lockGen++;
  S.unresolved = what;
  S.unresolvedFleet = fleet;
  S.unresolvedPress = press;
  S.unresolvedSeen = false;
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
    ok.addEventListener("click", () => void acknowledge(box));
    parts.push(" ", ok);
  }
  box.replaceChildren(...parts);
  box.hidden = false;
  draw();
}

/**
 * The operator checked the chain: the signer's hold of a job of unknown
 * outcome ends only by its own word, from a page showing the fleet that job
 * ran for, before owner actions come back here.
 */
async function acknowledge(box: HTMLElement): Promise<void> {
  // The operator checked the notice shown at this press: a reply that comes
  // back after another notice replaced it says nothing about that one.
  const gen = S.lockGen;
  const checked = S.unresolvedJob;
  const saved = S.unresolvedPress;
  const superseded = () => S.lockGen !== gen;
  if (S.d) await readSignerShared(S.d);
  if (superseded()) return;
  if (!S.signerReadOk) {
    // A failed or other-fleet read leaves the last hold known, which may be
    // stale either way: nothing is turned back on from it.
    box.replaceChildren("The signer could not be read for this fleet; owner actions stay off. Reload the page and try again.");
    return;
  }
  const held = S.signerUnresolved;
  // A press made for another fleet than this page shows is checked from a
  // page showing that fleet: this fleet's signer holding nothing says
  // nothing of it.
  if (!held && S.unresolvedFleet !== null && S.signerFleet !== S.unresolvedFleet) {
    box.replaceChildren("This press was made for another fleet than this page shows; check it from a page showing that fleet. Owner actions stay off.");
    return;
  }
  if (held && held.id !== checked) {
    // The signer now holds a job this notice did not name: the check the
    // operator made was not of it, so it stays locked and is named instead.
    S.unresolvedJob = held.id;
    lockUnknown(`an earlier owner action (job ${held.id})`, true, () => void (S.d && readSignerShared(S.d)), "it stopped, and a transaction may already be submitted: check the fleet, the queue and the vault on chain", held.fleet);
    return;
  }
  if (held) {
    if (!S.d || fleetIdentity(S.d) !== held.fleet) {
      box.replaceChildren(`Job ${held.id} ran for another fleet than this page shows; check it from a page showing that fleet.`);
      return;
    }
    let ok = false;
    try {
      const res = await fetch(`/api/owner/acknowledge/${held.id}`, { method: "POST", headers: { "x-owner-fleet": held.fleet } });
      const body: unknown = res.ok ? await res.json() : null;
      ok = (body as { acknowledged?: unknown } | null)?.acknowledged === held.id;
    } catch {
      ok = false;
    }
    if (superseded()) return;
    if (!ok) {
      box.replaceChildren("The signer did not take the check; owner actions stay off. Reload the page and try again.");
      return;
    }
    S.signerUnresolved = null;
  }
  if (!(await pressEndsWith(checked, saved)) || superseded()) return;
  endPress(saved);
  box.hidden = true;
  draw();
  void refreshAfterOwner();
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
  if (job.kind === "deposit") {
    coin("#n-owner", "#n-vault", "50");
    flash("#n-vault");
  } else if (job.kind === "approve") {
    coin("#n-vault", "#n-wallet", "refill");
    coin("#n-vault", "#n-fee", "fee", true);
    flash("#n-wallet");
  }
}

const TX_STAGES = ["Built", "Signed", "Sent", "On chain"];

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

// Read starts and job ends are ordered by this count, never by the clock: two
// can share a millisecond, and an older answer must never pass for a newer one.
let seq = 0;
const tick = () => ++seq;

/**
 * What makes a vault reading belong to a record: the vault exactly as that
 * record has it, with the fleet and protocol it runs under, since the same
 * vault entry under another fleet or treasury reads differently.
 */
function vaultKey(d: DeploymentRecord, v: VaultDeployment): string {
  return JSON.stringify([contextOf(d), v], (_, x) => (typeof x === "bigint" ? x.toString() : x));
}

/** The hero's spending history, only while it was read for the hero exactly as the shown record has it. */
function heroHistory(): VaultHistory | null {
  return S.history && S.d && S.hero && S.history.key === vaultKey(S.d, S.hero) ? S.history.read : null;
}

async function readDeployment(): Promise<void> {
  const asked = tick();
  const res = await fetch("/api/deployment");
  if (!res.ok) throw new Error(`No deployment for ${network} on this server.`);
  const d = parseDeployment(await res.text());
  // A slower, older read never replaces a newer record.
  if (asked < S.deploymentAt) return;
  // Readings of another fleet or another vault rule are not this record's.
  if (S.d && fleetIdentity(S.d) !== fleetIdentity(d)) {
    S.frozen = null;
    S.fleetAt = 0;
    S.vaults.clear();
    S.wallet = null;
  }
  for (const [name, r] of S.vaults) {
    const v = d.vaults.find((x) => x.name === name);
    if (!v || vaultKey(d, v) !== r.key) S.vaults.delete(name);
  }
  if (S.wallet) {
    const wv = d.vaults.find((x) => x.name === S.wallet!.name);
    if (!wv || vaultKey(d, wv) !== S.wallet.key) S.wallet = null;
  }
  if (S.history) {
    const hv = d.vaults.find((x) => vaultKey(d, x) === S.history!.key);
    if (!hv) S.history = null;
  }
  S.d = d;
  S.deploymentAt = asked;
  if (S.limitsStale && S.d?.txs.some((t) => t.txHash === S.limitsStale!.hash)) S.limitsStale = null;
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
  const asked = tick();
  const [live, pending] = await Promise.all([
    fetch("/api/live-agent/status").then((r) => (r.ok ? (r.json() as Promise<LiveStatus>) : null)).catch(() => null),
    fetch("/api/pending").then((r) => (r.ok ? (r.json() as Promise<{ file: string; request?: PendingCosign }[]>) : null)).catch(() => null),
  ]);
  const before = S.live;
  // A failed read keeps the last good reading, and the page says it is old.
  S.liveError = live === null;
  if (live) S.live = live;
  // The whole answer is checked before any of it is kept: a malformed one is a failed read.
  let rows: { file: string; request: PendingCosign }[] | null = null;
  let files: Set<string> | null = null;
  try {
    if (Array.isArray(pending)) {
      // Every row must name a request file as the server does; otherwise the whole answer is unusable.
      if (!pending.every((item) => typeof item?.file === "string" && /^[0-9a-f]{64}$/.test(item.file))) throw new Error("malformed queue");
      files = new Set(pending.map((item) => item.file));
      rows = pending.flatMap((item) => {
        // The same per-row check the CLI applies; a malformed row is not offered for signing.
        const row = item.request === undefined ? undefined : queueRow(item.file, JSON.stringify(item.request));
        return row?.request && item.file === row.request.id && !S.consumed.has(item.file) ? [{ file: item.file, request: row.request }] : [];
      });
    }
  } catch {
    rows = null;
  }
  S.pendingError = rows === null;
  if (rows && files) {
    S.queueFiles = files;
    S.queueAt = asked;
    S.pending = rows;
  }
  if (S.d && S.hero?.name !== (S.live?.vault ?? S.depositVault)) pickHero();
  if (live) animateLive(before, live);
  if (live?.events.some((e) => e.kind === "refill" && e.hash && !S.seenHistory.has(e.hash))) scheduleHistory();
  draw();
}

async function readFleet(d: DeploymentRecord): Promise<void> {
  try {
    const asked = tick();
    const fleet = await new Fleet(input, fleetOf(d)).read();
    // Only for the record shown, and never over a newer reading.
    if (!S.d || fleetIdentity(S.d) !== fleetIdentity(d) || asked < S.fleetAt) return;
    if (asked >= S.fleetSettledAt) S.frozen = fleet.frozen;
    S.fleetAt = asked;
  } catch {
    // Left as last read: the stop panel says so through the agent's own log too.
  }
}

async function readVault(d: DeploymentRecord, v: VaultDeployment): Promise<void> {
  try {
    const vault = new Vault(input, v, contextOf(d));
    const asked = tick();
    const state = await vault.read();
    const now = Date.now();
    // Only for the vault as the shown record has it, and never over a newer reading.
    const key = vaultKey(d, v);
    const current = () => {
      const shown = S.d?.vaults.find((x) => x.name === v.name);
      return shown !== undefined && vaultKey(S.d!, shown) === key;
    };
    if (!current() || asked < (S.vaults.get(v.name)?.asked ?? 0)) return;
    S.vaults.set(v.name, state ? { open: true, balance: toAda(state.balance), used: toAda(v.maxSpend - budgetLeft(v, state.state, now)), at: now, asked, key } : { open: false, balance: 0, used: 0, at: now, asked, key });
    if (state && v.name === S.hero?.name) {
      const ada = toAda((await floatHoldings(vault)).lovelace);
      // The hero and the record can change while the float is read.
      if (v.name === S.hero?.name && current() && asked >= (S.wallet?.asked ?? 0)) S.wallet = { ada, at: Date.now(), asked, name: v.name, key };
    }
  } catch {
    // One unreadable vault keeps its last reading.
  }
}

/** The chain's own figures: fleet, each vault, the fee, and the hero's wallet. */
async function readChain(): Promise<void> {
  const d = S.d;
  if (!d) return;
  await readSignerShared(d);
  pickHero();
  draw();
  await readFleet(d);
  for (const v of d.vaults) await readVault(d, v);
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

/** After another page's owner job: the queue, record, fleet and vaults, read before controls open. */
async function afterRemoteJob(): Promise<void> {
  if (S.remoteRefresh) return;
  S.remoteRefresh = true;
  draw();
  // Controls reopen only on a queue, record, fleet and hero vault read that
  // each began after the latest job end seen, which a later end moves on;
  // only a read still missing is made again, and any read that throws is one
  // more failed read: the lock stays and it is retried.
  for (;;) {
    try {
      const since = S.remoteSince;
      if (S.queueAt < since) await readLive(true).catch(() => {});
      if (S.deploymentAt < since) await readDeployment().catch(() => {});
      const d = S.d;
      if (d && S.fleetAt < since) await readFleet(d);
      if (d && S.hero && (S.vaults.get(S.hero.name)?.asked ?? 0) < since) await readVault(d, S.hero);
      const hero = S.hero ? S.vaults.get(S.hero.name) : undefined;
      const now = S.remoteSince;
      if (S.queueAt >= now && S.deploymentAt >= now && S.fleetAt >= now && (!S.hero || (hero?.asked ?? 0) >= now)) break;
      draw();
    } catch {
      // Retried below.
    }
    await new Promise((r) => setTimeout(r, 5_000));
  }
  S.remoteRefresh = false;
  draw();
}

// The signer is asked on its own short poll, apart from the live feed, so a
// job another page starts is seen within seconds; one ask at a time.
let signerAsk = false;
async function pollSigner(): Promise<void> {
  if (signerAsk || S.job || !S.d || document.hidden) return;
  signerAsk = true;
  try {
    await readSignerShared(S.d);
    draw();
  } finally {
    signerAsk = false;
  }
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
  const key = vaultKey(d, v);
  try {
    const read = await vaultHistory(new Vault(input, v, contextOf(d)), d.protocol.treasury);
    // Kept only for the hero it was read for, as the shown record still has it.
    if (!S.d || !S.hero || vaultKey(S.d, S.hero) !== key) return;
    S.history = { key, read };
    for (const sp of read.spends) S.seenHistory.add(sp.txHash);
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
    for (const e of live.events) if (e.hash && (e.kind === "refill" || e.kind === "pay")) S.seen.add(e.hash);
    S.firstLive = false;
    return;
  }
  for (const e of live.events) {
    if (e.kind === "refill" && fresh(e.hash)) {
      coin("#n-vault", "#n-wallet", e.amount === undefined ? "refill" : fmtShort(e.amount));
      if (e.fee) coin("#n-vault", "#n-fee", "fee", true);
      flash("#n-wallet");
    }
  }
  for (const p of live.payments) {
    if (fresh(p.hash)) {
      coin("#n-wallet", "#n-seller", fmtShort(p.amount));
      flash("#n-seller");
      popBlock = true;
    }
  }
  if (before?.state !== "held" && live.state === "held") {
    const b = $("#bar");
    b.classList.remove("held");
    void b.offsetWidth;
    b.classList.add("held");
  }
}
let popBlock = false;

function centre(sel: string): [number, number] {
  const f = $("#flow").getBoundingClientRect();
  const r = $(sel).getBoundingClientRect();
  return [r.left - f.left + r.width / 2, r.top - f.top + r.height / 2];
}
function coin(from: string, to: string, label: string, fee = false): void {
  if (reduceMotion || document.hidden) return;
  const [x1, y1] = centre(from);
  const [x2, y2] = centre(to);
  const c = h("div", { class: `coin${fee ? " fee" : ""}` }, label);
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
}
function flash(sel: string): void {
  const n = $(sel);
  n.classList.remove("flash");
  void n.offsetWidth;
  n.classList.add("flash");
}
const shown: Record<string, number> = {};
/** A figure counts to its new value instead of jumping. */
function tween(id: string, to: number | null): void {
  const el = $(id);
  if (to === null) {
    // An unknown value ends any count still running toward an old one.
    delete shown[id];
    el.textContent = "–";
    return;
  }
  const from = shown[id] ?? to;
  shown[id] = to;
  if (reduceMotion || from === to) {
    el.textContent = fmt(to);
    return;
  }
  const t0 = performance.now();
  const step = (t: number) => {
    // A later value, or a cleared one, ends this count.
    if (shown[id] !== to) return;
    const k = Math.min(1, (t - t0) / 900);
    el.textContent = fmt(from + (to - from) * (1 - Math.pow(1 - k, 3)));
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

// ---------------------------------------------------------------- drawing

function trackEl(labels: readonly string[], i: number, running: boolean): HTMLElement {
  const cols = { style: `grid-template-columns:repeat(${labels.length},minmax(0,1fr))` };
  return h(
    "div",
    {},
    h("div", { class: "track", ...cols }, ...labels.map((_, k) => h("span", { class: `seg ${k < i ? "on" : k === i && running ? "run" : ""}` }, h("i")))),
    h("div", { class: "tlab", ...cols }, ...labels.map((l, k) => h("span", { class: k < i || (k === i && running) ? "on" : "" }, l))),
  );
}

const PILL: Record<string, [string, string, string]> = {
  paying: ["live", "Paying the seller", "Paying"],
  refilling: ["live", "Refilling its wallet", "Refilling"],
  waiting: ["wait", "Waiting for you", "Waiting for you"],
  blocked: ["wait", "Waiting for the server", "Waiting for server"],
  asked: ["", "Waiting for its next round", "Next round"],
  confirming: ["live", "Checking the chain", "Checking the chain"],
  between: ["", "Between rounds", "Between rounds"],
  frozen: ["frozen", "Frozen", "Frozen"],
  held: ["held", "Limit held", "Limit held"],
  paused: ["", "Paused for another task", "Paused"],
  closed: ["", "Closed", "Closed"],
  error: ["wait", "Stopped by an error", "Error"],
  idle: ["", "Idle", "Idle"],
  unknown: ["", "Status unknown", "Unknown"],
};
function pill(el: HTMLElement, st: string, short = false): void {
  const [cls, long, brief] = PILL[st] ?? PILL.idle!;
  el.className = `pill ${cls}`;
  el.replaceChildren(h("span", { class: "dot" }), h("span", {}, short ? brief : long));
}

/** How far your approval the signer keeps as not settled got, in words, or "" when none is. */
function approvalStage(a: { signed: boolean | undefined }): string {
  return a.signed === false ? "was started" : a.signed ? "was signed and may have been sent" : "may have been sent";
}

/**
 * Your approval of request `id` that the signer keeps as not settled, if it
 * is that exact request's: the wait for it is then the chain's, not yours.
 */
function approvalOf(id: string | null | undefined): { hash: string; signed: boolean | undefined } | null {
  const a = S.cosignUnsettled;
  return a && id && a.hash === id ? a : null;
}

/** What the hero agent is doing, all things read together. */
function heroState(): string {
  const live = S.live;
  if (S.hero && S.vaults.get(S.hero.name)?.open === false) return "closed";
  // What it is doing comes only from its log: an unreadable log says nothing of it.
  if (S.liveError) return "unknown";
  if (!live || !live.running) return "idle";
  if (S.frozen && live.state !== "paying") return "frozen";
  if (live.state === "waiting") {
    if (approvalOf(live.waitingFor)) return "confirming";
    // Waiting for you only while you can answer: otherwise it waits for the server.
    if (S.ownerUnreadable) return "blocked";
    const p = waitingRequest();
    // Its own request not offered here: nothing answers it, so it is not waiting for you.
    if (p?.file !== live.waitingFor) return "asked";
    if (!canAnswer(answersFor(p.file))) return "blocked";
  }
  return live.state;
}

const JOB_RUNNING = "An owner action is running on the server.";

/**
 * Why approving and declining request `file` are each off right now, or ""
 * when that button can be pressed. The step-3 buttons and every prompt
 * about the request read this one answer, so no text sends you to a
 * disabled button.
 */
function answersFor(file: string): { approve: string; decline: string } {
  const off = S.job ? JOB_RUNNING : ownerOff();
  if (off) return { approve: off, decline: off };
  const a = approvalOf(file);
  if (a) {
    const why = `Your approval ${approvalStage(a)}; it cannot be declined until the chain settles it or the request expires.`;
    return { approve: why, decline: why };
  }
  // The signer refuses a decline while it cannot read its record.
  if (S.ownerUnreadable) return { approve: ownerHeld(), decline: ownerHeld() };
  // Approving checks the refill against the limits; declining does not.
  return { approve: ownerHeld(), decline: "" };
}

function canAnswer(a: { approve: string; decline: string }): boolean {
  return !a.approve || !a.decline;
}

/**
 * Why the agent's request is not the one step 3 offers: another is shown,
 * the queue could not be read, a good read no longer lists it, or it is
 * listed but expired or not answerable here.
 */
function agentRequestWhy(waitingFor: string | null, p: { file: string } | null): string {
  if (p) return "It last waited on an earlier refill request, not the one in step 3";
  if (S.pendingError || S.queueFiles === null) return "The queue cannot be read right now, so its refill request cannot be answered here";
  if (!waitingFor || !S.queueFiles.has(waitingFor)) return "The refill request it last waited on is no longer in the queue";
  const r = S.pending.find((x) => x.file === waitingFor);
  return r && r.request.validUntil <= Date.now() ? "The refill request it last waited on has expired" : "The refill request it last waited on cannot be answered here";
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
  // Figures from a log that cannot be read now are not current: only the
  // chain's own readings are shown then, and the rest is unknown.
  const f = S.live?.vault === v.name && !S.liveError ? S.live.figures : null;
  // A reading from before the count began says nothing of this count's budget.
  const fNow = f && f.at >= since ? f : null;
  const cNow = chain?.open && chain.at >= since ? chain : null;
  const useChain = cNow && (!fNow || cNow.at > fNow.at);
  const left = useChain ? max - cNow.used : fNow ? fNow.budgetLeft : null;
  const vaultAda = useChain ? cNow.balance : f && (!chain || f.at > chain.at) ? f.vault : (chain?.balance ?? f?.vault ?? null);
  const w = S.wallet?.name === v.name ? S.wallet : null;
  const wallet = w && (!f || w.at > f.at) ? w.ada : f ? f.wallet : null;
  if (stale) return { vault: vaultAda, wallet, left: null, used: null };
  return { vault: vaultAda, wallet, left, used: left === null ? null : max - left };
}

/**
 * Why funding, approving and a limits change wait while the server's files
 * miss a confirmed owner step (the signer refuses them then), or "".
 */
function ownerHeld(): string {
  if (staleLimits()) return staleLimits();
  if (S.ownerUnsettled) return S.ownerUnsettled;
  return S.cosignOnChain ? "A refill you approved is on chain, but this server's queue still lists it, so funding, approving and limits changes wait until it is cleared." : "";
}

/** Why the hero's limits cannot be read from the record, or "" when they can. */
function staleLimits(): string {
  return S.limitsStale && S.limitsStale.vault === S.hero?.name
    ? "The new limits are on chain, but this server has not recorded them yet, so the budget is unavailable."
    : "";
}

/** A finished action's receipt, kept beside its control until the next press there. */
function receiptEl(place: OwnerPlace): HTMLElement | "" {
  const r = S.receipts[place];
  if (!r) return "";
  return h(
    "p",
    { class: `receipt ${r.ok ? "ok" : "bad"}`, role: "status" },
    `${r.text} · ${hhmm(r.at)}`,
    ...(r.hashes ?? []).flatMap((x) => [" ", h("a", { class: "mono", href: explorer(x.hash), target: "_blank", rel: "noreferrer" }, `${x.label ? `${x.label} ` : ""}${shortHash(x.hash)} ↗`)]),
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
  const parts: (Node | string)[] = [h("div", { class: "jobline" }, text), trackEl(t.main.labels, i, i < t.main.labels.length)];
  if (t.sub) parts.push(h("div", { class: "mono muted", style: "margin-top:4px" }, t.sub));
  const tx = nextTrack(t.txs);
  if (tx) {
    const k = smooth(tx.key, tx.target);
    parts.push(h("div", { class: "mono muted", style: "margin-top:8px" }, `${tx.name} transaction`), trackEl(tx.labels, k, k < tx.labels.length));
  }
  return h("div", { style: "width:100%" }, ...parts);
}

function draw(): void {
  const d = S.d;
  const v = S.hero;
  if (!d) return;
  if (!v) {
    drawNoHero(d);
    return;
  }
  heroDetails(true);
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

  // Header notice: what stops owner actions.
  if (!S.unresolved) {
    const msg = off && off !== "Reaching the owner signer…" ? off : "";
    $("#notice").hidden = !msg;
    if (msg) $("#notice").textContent = msg;
  }

  // Waiting line, only while a request waits.
  $("#banner").hidden = !p;
  // A request whose approval the signer already started waits for the chain, not for you.
  const approving = approvalOf(p?.file);
  // The agent's own wait, which can name another request than the one shown.
  const agentApproving = live?.state === "waiting" ? approvalOf(live.waitingFor) : null;
  // What you can press about the shown request, read once for every prompt.
  const ans = p ? answersFor(p.file) : null;
  const asksYou = ans !== null && canAnswer(ans);
  $("#banner").classList.toggle("calm", Boolean(p) && !asksYou);
  if (p && ans) {
    const amt = toAda(BigInt(p.request.amount));
    const out = amt + toAda(BigInt(p.request.fee));
    $("#banner-text").textContent = approving
      ? `Nothing waits on you: your approval of ${name}'s ${fmtShort(amt)} ADA refill ${approvalStage(approving)}, and the chain has not settled it yet.`
      : !asksYou
        ? `Nothing to press yet: ${name} asks for a ${fmtShort(amt)} ADA refill. ${ans.decline}`
        : ans.approve
      ? `Waiting on you: ${name} asks for a ${fmtShort(amt)} ADA refill, ${fmt(out)} ADA with its fee. You can decline it in step 3; approving waits. ${ans.approve}`
      : `Waiting on you: ${name} asks for a ${fmtShort(amt)} ADA refill. With its fee, ${fmt(out)} ADA would leave the vault, over your ${fmtShort(cosign)} ADA approval limit. Approve or decline it in step 3.`;
  }

  // Step 1: funds go only to the vault the signer is bound to, and wait while a request waits.
  $("#s1-title").textContent = `Fund ${name}'s vault`;
  $("#s1-state").textContent = fig.vault === null ? "Reading the vault…" : `${fmt(fig.vault)} ADA in the vault`;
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
    redraw($("#s1-act"), null, () => [jobBox("Adding 50 test ADA…", j)]);
  } else {
    const fundOff = Boolean(j || fundWhy);
    redraw($("#s1-act"), `fund:${fundOff}:${fundWhy}:${Boolean(p && !off)}:${S.receipts.s1?.at ?? ""}`, () => {
      const b = h("button", { class: "btn", type: "button", id: "btn-fund" }, "Add 50 test ADA") as HTMLButtonElement;
      b.disabled = fundOff;
      if (fundWhy) b.title = fundWhy;
      const note = (text: string) => h("p", { class: "muted", style: "font-size:var(--t-xs);width:100%" }, text);
      const why = approving && !off ? note(ownerHeld()) : p && !off ? note("Paused while a request waits: adding funds now would void it.") : !off && ownerHeld() ? note(ownerHeld()) : "";
      return [b, why, receiptEl("s1")];
    });
  }

  // Step 2
  $("#s2-say").textContent = `${name} pays a data seller per call from its wallet, and refills that wallet from the vault, ${staleLimits() ? "within its new limits" : `up to ${fmtShort(max)} ADA a ${per(v.interval)}`}.`;
  $("#s2-state").textContent = S.liveError
    ? "Cannot read the agent's log right now"
    : st === "frozen"
      ? "Paused: all agents frozen"
      : agentApproving || (approving && st !== "waiting")
        ? "Paused until your approval settles"
        : st === "asked"
          ? "Paused until its next round"
        : (st === "waiting" || st === "blocked" || p) && !asksYou
          ? "Paused while a refill request waits"
          : st === "waiting" || p
        ? "Paused until you answer"
        : st === "held" || st === "paused"
          ? (live?.doing ?? "Holding")
          : st === "idle"
            ? "Not running"
            : st === "closed"
              ? "Its vault is closed"
              : (live?.doing ?? "");
  $("#s2-sub").textContent =
    st === "unknown"
      ? "Whether it runs, and what it is doing, is not known until its log is read again, in a few seconds."
      : st === "frozen"
      ? "Unfreeze in Emergency stop to resume."
      : agentApproving || (approving && st !== "waiting")
        ? `It spends nothing until the chain settles your approval. ${asksYou ? "Another refill request waits for you in step 3." : "Nothing waits for you."}`
        : st === "asked"
          ? `${agentRequestWhy(live?.waitingFor ?? null, p)}; it reads the queue again next round.`
        : (st === "waiting" || st === "blocked" || p) && !asksYou
          ? S.ownerUnreadable
            ? "Approving waits until this server can read its record of an earlier owner step."
            : ans?.decline || "It spends nothing while a request waits."
          : st === "waiting" || p
        ? ans?.approve ? "It spends nothing while a request waits. You can decline it in step 3; approving waits." : "It spends nothing while a request waits."
        : st === "confirming"
          ? "It spends nothing until its last transaction is settled on chain. Nothing waits for you."
          : st === "idle"
          ? "No agent loop runs on this server right now."
          : "Nothing to press: it runs by itself.";

  // Step 3
  $("#s3-say").textContent = `A refill that takes more than ${staleLimits() ? "your new approval amount" : `${fmtShort(cosign)} ADA`} from the vault, fee included, needs your signature. ${
    !p
      ? "The agent spends nothing while such a request waits."
      : approving
        ? "The agent spends nothing until the chain settles your approval."
        : !asksYou
          ? "The agent spends nothing while its request waits."
          : "The agent spends nothing until you answer."
  }`;
  const stale = S.pendingError ? h("p", { class: "muted", style: "font-size:var(--t-xs)" }, "Cannot read the queue right now: this is the last reading.") : "";
  if (p) {
    const amt = toAda(BigInt(p.request.amount));
    const fee = toAda(BigInt(p.request.fee));
    const fits = fig.left === null || amt + fee <= fig.left + 1e-9;
    const dl = h(
      "dl",
      { class: "req" },
      h("dt", {}, "Refill"),
      h("dd", {}, `${fmtShort(amt)} ADA → ${name}'s wallet`),
      h("dt", {}, "Fee"),
      h("dd", {}, `${fmt(fee)} ADA`),
      h("dt", {}, "Leaves the vault"),
      h("dd", {}, `${fmt(amt + fee)} ADA`),
      h("dt", {}, "Budget left"),
      h("dd", fits ? {} : { style: "color:var(--danger)" }, fig.left === null ? "–" : `${fmt(fig.left)} ADA${fits ? "" : " · too little"}`),
    );
    $("#s3-body").replaceChildren(dl, stale);
  } else if (j?.place !== "s3") {
    $("#s3-body").replaceChildren(
      h("p", { class: "state" }, S.pendingError ? "Cannot read the queue right now" : "Nothing to approve"),
      h("p", { class: "say", style: "color:var(--muted);font-size:var(--t-sm)" }, S.pendingError ? "It will be read again in a few seconds." : live ? "It asks every few rounds." : ""),
    );
  }
  if (j?.place === "s3") {
    redraw($("#s3-act"), null, () => [jobBox("Signing on the server…", j)]);
  } else if (p && ans) {
    redraw($("#s3-act"), `req:${p.file}:${ans.approve}:${ans.decline}:${S.declining}:${S.receipts.s3?.at ?? ""}`, () => {
      const ok = h("button", { class: "btn primary", type: "button", id: "btn-approve", "data-id": p.file }, "Approve and sign") as HTMLButtonElement;
      const no = h("button", { class: "btn quiet", type: "button", id: "btn-decline", "data-id": p.file }, S.declining === p.file ? "Declining…" : "Decline") as HTMLButtonElement;
      ok.disabled = Boolean(ans.approve);
      no.disabled = Boolean(ans.decline);
      ok.title = ans.approve;
      no.title = ans.decline;
      // The header notice already names a reason that stops every owner action.
      const why = [ans.decline, ans.approve].find((w) => w && w !== off && w !== JOB_RUNNING);
      return [ok, no, why ? h("p", { class: "muted", style: "font-size:var(--t-xs);width:100%" }, why) : "", receiptEl("s3")];
    });
  } else {
    redraw($("#s3-act"), `none:${S.receipts.s3?.at ?? ""}`, () => [receiptEl("s3")]);
  }
  const cur = j?.place === "s1" ? 1 : p || j?.place === "s3" ? 3 : 2;
  ["#step1", "#step2", "#step3"].forEach((sel, i) => {
    const el = $(sel);
    el.classList.toggle("now", cur === i + 1 && cur !== 3);
    el.classList.toggle("waiting", cur === 3 && i === 2 && asksYou);
    el.classList.toggle("done", i === 0 && cur !== 1 && (fig.vault ?? 0) > 0);
  });
  $("#step1 .num").textContent = cur !== 1 && (fig.vault ?? 0) > 0 ? "✓" : "1";

  // Hero
  $("#hero-av").textContent = initials(name);
  $("#hero-name").replaceChildren(name, " ", h("span", { class: "muted", style: "font-weight:400" }, "· research agent"));
  $("#hero-role").textContent = S.liveError
    ? "Buys data from a paid API, one call at a time. Its log cannot be read right now, so whether it runs is unknown."
    : "Buys data from a paid API, one call at a time. Runs on this server.";
  pill($("#hero-pill"), st);
  const nowText =
    st === "unknown"
      ? "Unknown: its log cannot be read right now"
      : st === "idle"
      ? "Nothing: no agent loop runs on this server"
      : st === "closed"
        ? "Nothing: its vault is closed"
        : st === "frozen"
          ? "Paused: all agents are frozen"
          : live?.state === "waiting" && st === "confirming"
            ? "Waiting for the chain to settle your approval"
            : st === "blocked"
              ? S.ownerUnreadable
                ? "Waiting for this server to read its record of an earlier owner step"
                : "Waiting for the server before its refill request can be answered"
              : st === "asked"
                ? `${agentRequestWhy(live?.waitingFor ?? null, p)}; it checks again next round`
              : st === "waiting" && p?.file === live?.waitingFor && ans?.approve
                ? "Waiting for you: you can decline its refill request; approving waits"
            : (live?.doing ?? "");
  $("#now-what").textContent = nowText;
  // A refill that landed on the way to this payment is drawn to its end first.
  const pay = nextTrack([live?.earlier, live?.payment].flatMap((x) => (x ? [{ ...x, key: `${x.kind}-${x.reached[0]}`, target: x.stage }] : [])));
  if (pay && (st === "paying" || st === "refilling" || (pay.stage >= 4 && st === "between"))) {
    // Stages passed between two polls are still drawn, one step at a time.
    const shownAt = smooth(pay.key, pay.stage);
    $("#now-track").replaceChildren(
      trackEl(TX_STAGES, shownAt, shownAt < 4),
      ...(pay.hash ? [h("div", { class: "mono muted", style: "margin-top:4px" }, `${pay.kind === "refill" ? "Refill" : "Payment"} ${shortHash(pay.hash)} · ${shownAt >= 4 ? "on chain" : shownAt >= 2 ? "sent, waiting for the chain" : shownAt >= 1 ? "signed by the agent" : "being built"}`)] : []),
    );
  } else {
    $("#now-track").replaceChildren();
  }
  const last = lastAction(d, v.name, live);
  $("#now-last").textContent = last ? `Last: ${last.text} · ${hhmm(last.at)}` : "";
  $("#l-vault").textContent = `${name}'s vault`;
  $("#l-wallet").textContent = `${name}'s wallet`;
  if (staleLimits()) $("#gate").replaceChildren("new limits", h("br"), h("span", { style: "color:var(--warn)" }, "not recorded yet"));
  else $("#gate").replaceChildren(`${fmtShort(max)} ADA a ${per(v.interval)}`, h("br"), h("span", { style: "color:var(--warn)" }, `over ${fmtShort(cosign)} asks you`));
  tween("#v-vault", fig.vault);
  tween("#v-wallet", fig.wallet);
  tween("#b-left", fig.left === null ? null : Math.max(0, fig.left));

  const period1 = periodEnd(now, v.interval);
  const since = counterStart(d, v, now);
  const period0 = period1 - v.interval;
  const paid = live && !S.liveError ? live.payments.filter((x) => x.at >= period0) : null;
  const paidAda = (paid ?? []).reduce((a, x) => a + x.amount, 0);
  $("#v-calls").textContent = paid === null ? "–" : String(paid.length);
  $("#l-calls").textContent = `${thisPer(v.interval)}, paid per call`;
  $("#v-fee").replaceChildren(S.feeFloor === null ? "–" : `${S.feeRate}%, at least ${fmt(S.feeFloor)} `, h("small", {}, "ADA"));

  // Budget bar: one segment per spend from the vault since this budget count began, newest glowing as it lands.
  const hist = heroHistory();
  const spends = (hist?.spends ?? []).filter((sp) => sp.time !== undefined && sp.time >= since && sp.outflow !== undefined);
  // Against superseded limits, used and left say nothing: the meter is empty.
  const segs = staleLimits() ? [] : spends.map((sp) => ({ v: toAda(sp.outflow!), key: sp.txHash }));
  const fromHistory = segs.reduce((a, s) => a + s.v, 0);
  // Spends the history has not read yet still count: the chain's own figure is the total.
  if (fig.used !== null && fig.used - fromHistory > 0.005) segs.push({ v: fig.used - fromHistory, key: `rest-${since}` });
  const fees = spends.reduce((a, sp) => a + toAda(sp.fee), 0);
  const feesText = !hist ? "" : `${hist.complete ? "" : "at least "}${fmt(fees)} ADA`;
  const bar = $("#bar");
  const keep = new Set(segs.map((s) => s.key));
  for (const el of [...bar.children] as HTMLElement[]) if (!keep.has(el.dataset.key ?? "")) el.remove();
  segs.forEach((s, i) => {
    let el = [...bar.children].find((c) => (c as HTMLElement).dataset.key === s.key) as HTMLElement | undefined;
    if (!el) {
      el = h("span", { class: "fill new", style: "width:0%", "data-key": s.key });
      bar.insertBefore(el, bar.children[i] ?? null);
      void el.offsetWidth;
    }
    el.style.width = `${Math.min(100, (s.v / max) * 100)}%`;
    el.title = `${fmt(s.v)} ADA`;
  });
  if (staleLimits()) {
    bar.removeAttribute("aria-valuemax");
    bar.removeAttribute("aria-valuenow");
    bar.setAttribute("aria-valuetext", "Budget unavailable until the server records the new limits");
  } else {
    bar.setAttribute("aria-valuemax", String(max));
    bar.setAttribute("aria-valuenow", fig.used === null ? "0" : fmt(fig.used));
    bar.removeAttribute("aria-valuetext");
  }
  bar.classList.toggle("held", st === "held");
  $("#b-title").textContent = `Budget ${thisPer(v.interval)}`;
  $("#b-of").textContent = staleLimits() ? "ADA left" : `ADA left of ${fmtShort(max)}`;
  $("#b-used").textContent =
    staleLimits() ? staleLimits() : fig.used === null ? "Reading the budget…" : `${fmt(fig.used)} ADA taken from the vault ${since > period0 ? `since its limits changed at ${hhmm(since)}` : thisPer(v.interval)} (refills and their fees)`;
  $("#b-reset").textContent = `Resets at ${hhmm(period1)}, in ${Math.ceil((period1 - now) / 60000)} min`;
  $("#p-title").textContent = `Paid to the seller ${thisPer(v.interval)}`;
  $("#p-paid").textContent = paid === null ? "–" : `${fmtShort(paidAda)} ADA`;
  ticks(Math.round(max), paid?.length ?? 0);
  $("#f-cosign").textContent = staleLimits() ? "–" : `${fmtShort(cosign)} ADA per refill, fee included`;
  $("#f-expiry").textContent = new Date(v.expiresAt).toUTCString().slice(5, 16);
  $("#f-loss").textContent = fig.left === null ? "–" : `${fmt(Math.max(0, fig.left))} ADA more + its wallet`;
  $("#v-fees").textContent = feesText ? `· ${feesText} ${thisPer(v.interval)}` : "";

  drawRoster(d, st, live);
  drawStop(
    p && approving
      ? `A refill request is still outstanding, and your approval of it ${approvalStage(approving)}. A freeze does not recall a transaction already sent.`
      : p && S.ownerUnreadable
        ? "A refill request is still outstanding, and this server cannot read its record of an earlier owner step. After a freeze the request can no longer be signed, and the agent asks again later."
        : freezeWarning(Boolean(p && asksYou)),
  );
  drawFeed(d, live);
  drawMore(d, v, feesText, asksYou);
}

/** The live panel's figures, shown only while a vault is followed. */
function heroDetails(on: boolean): void {
  for (const el of document.querySelectorAll<HTMLElement>("#hero .doing, #hero .flow, #hero .meter, #hero .facts")) el.hidden = !on;
}

/**
 * No vault to follow: everything drawn for an earlier hero is cleared, so no
 * old balance, request or button stays on screen. The roster and the stop are
 * drawn from the shown record and its own fleet readings only.
 */
function drawNoHero(d: DeploymentRecord): void {
  const reading = S.live === null && !S.liveError;
  // A loop that runs for a vault this record does not have is not a stopped agent.
  const unmatched = !S.liveError && S.live?.running && S.live.vault ? S.live.vault : null;
  const what = reading
    ? "Reading the agent…"
    : S.liveError
      ? "Cannot read the agent's log right now"
      : unmatched
        ? `An agent loop runs for ${unmatched}, but this server's record has no vault of that name`
        : "No live agent runs on this server";
  const j = S.job;
  heroDetails(false);
  $("#banner").hidden = true;
  $("#s1-title").textContent = "Fund the agent's vault";
  $("#s1-state").textContent = reading ? "Reading the agent…" : S.liveError || unmatched ? "The live agent's vault cannot be shown" : "No live agent's vault to fund";
  if (j?.place === "s1") redraw($("#s1-act"), null, () => [jobBox("Adding 50 test ADA…", j)]);
  else redraw($("#s1-act"), "nohero", () => []);
  $("#s2-say").textContent = "";
  $("#s2-state").textContent = what;
  $("#s2-sub").textContent = reading ? "" : S.liveError ? "It is read again in a few seconds." : unmatched ? "Its status, balance and requests are not shown until the record names its vault." : "Nothing to press: no agent loop runs here right now.";
  $("#s3-say").textContent = "";
  $("#s3-body").replaceChildren(h("p", { class: "state" }, S.liveError || unmatched ? "Its requests cannot be shown" : "Nothing to approve"));
  if (j?.place === "s3") redraw($("#s3-act"), null, () => [jobBox("Signing on the server…", j)]);
  else redraw($("#s3-act"), "nohero", () => []);
  ["#step1", "#step2", "#step3"].forEach((sel) => $(sel).classList.remove("now", "waiting", "done"));
  $("#step1 .num").textContent = "1";
  $("#hero-av").textContent = "";
  $("#hero-name").textContent = reading ? "Reading the agent…" : S.liveError || unmatched ? "Agent status unavailable" : "No live agent";
  $("#hero-role").textContent = "Buys data from a paid API, one call at a time.";
  const pillEl = $("#hero-pill");
  if (reading || S.liveError || unmatched) {
    pillEl.className = "pill";
    pillEl.replaceChildren(h("span", { class: "dot" }), h("span", {}, reading ? "Reading" : "Unavailable"));
  } else pill(pillEl, "idle");
  $("#now-what").textContent = reading ? "Reading its log…" : unmatched || S.liveError ? what : "Nothing: no agent loop runs on this server";
  $("#now-track").replaceChildren();
  $("#now-last").textContent = "";
  $("#l-vault").textContent = "The vault";
  $("#l-wallet").textContent = "Its wallet";
  $("#gate").replaceChildren();
  for (const id of ["#v-vault", "#v-wallet", "#b-left"]) tween(id, null);
  $("#v-calls").textContent = "–";
  $("#l-calls").textContent = "";
  $("#v-fee").textContent = "–";
  $("#v-fees").textContent = "";
  const bar = $("#bar");
  bar.replaceChildren();
  bar.removeAttribute("aria-valuemax");
  bar.removeAttribute("aria-valuenow");
  bar.setAttribute("aria-valuetext", "No budget shown: no agent vault is followed");
  for (const id of ["#b-of", "#b-used", "#b-reset", "#f-cosign", "#f-expiry", "#f-loss", "#p-paid"]) $(id).textContent = id.startsWith("#f-") || id === "#p-paid" ? "–" : "";
  $("#ticks").replaceChildren();
  drawRoster(d, "idle", null);
  // Counted from the log itself: a loop running for an unmatched vault still runs.
  $("#roster-count").textContent = `${d.vaults.length} agents · ${S.liveError ? "running unknown" : `${S.live?.running ? 1 : 0} running`}`;
  drawStop(freezeWarning(false));
  drawFeed(d, null);
  $("#m-fees").replaceChildren();
  $("#m-limits-h").textContent = "Change the agent's limits";
  moreDrawn = "";
  $("#m-limits").textContent = "No live agent's limits to change.";
  trailDrawn = null;
  $("#m-trail").textContent = "No live agent's spending to download.";
}

const initials = (name: string) => (/(\d+)$/.exec(name) ? `A${/(\d+)$/.exec(name)![1]}` : name.slice(0, 2).toUpperCase());

/** One block per confirmed call: a row per budget's worth, more rows as calls pass it. */
function ticks(perRow: number, on: number): void {
  const box = $("#ticks");
  const cols = Math.max(10, Math.min(30, perRow));
  const count = Math.max(cols, Math.ceil(on / cols) * cols);
  box.style.gridTemplateColumns = `repeat(${cols}, minmax(0,1fr))`;
  while (box.children.length < count) box.append(h("i"));
  while (box.children.length > count) box.lastElementChild!.remove();
  [...box.children].forEach((t, i) => {
    const lit = i < on;
    if (lit && !t.classList.contains("on") && popBlock) t.classList.add("pop");
    t.classList.toggle("on", lit);
  });
  popBlock = false;
}

/** A record label about a vault, as the roster says it; null for one it does not show. */
function labelText(label: string, name: string): string | null {
  const n = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  let m: RegExpExecArray | null;
  if (new RegExp(`^vault ${n} limits changed$`).test(label)) return "you changed its limits";
  if ((m = new RegExp(`^vault ${n} deposit of (\\d+) ADA$`).exec(label))) return `you added ${m[1]} test ADA`;
  if (new RegExp(`^vault ${n} closed by the owner$`).test(label)) return "you closed its vault and took the funds back";
  if (new RegExp(`^vault ${n} created$`).test(label)) return "you created its vault";
  if ((m = new RegExp(`^agent ${n} refill (\\S+) ADA$`).exec(label))) return `refilled its wallet with ${m[1]} ADA`;
  if (new RegExp(`^agent ${n} refill \\(automatic\\)$`).test(label)) return "refilled its wallet from the vault";
  if ((m = new RegExp(`^agent ${n} paid (.+) from the float$`).exec(label))) return `paid ${m[1]} from its wallet`;
  if ((m = new RegExp(`^drip cranked (\\S+) ADA into ${n}$`).exec(label))) return `a drip moved ${m[1]} ADA into its vault`;
  if ((m = new RegExp(`^drip of (\\S+) ADA into ${n} until`).exec(label))) return `a ${m[1]} ADA drip began feeding its vault`;
  if (new RegExp(`^drip forwarder for ${n} registered`).test(label)) return "its drip forwarder was set up";
  if (new RegExp(`^fleet adds agent ${n} \\(apply\\)$`).test(label)) return "you added its key to the fleet";
  return null;
}

/** The newest thing an agent did or had done to it: its own log, or the record. */
function lastAction(d: DeploymentRecord, name: string, live: LiveStatus | null): { text: string; at: number } | null {
  let best: { text: string; at: number } | null = live?.vault === name && live.last ? live.last : null;
  for (const t of d.txs) {
    const text = labelText(t.label, name);
    const at = Date.parse(t.at);
    if (text && (!best || at > best.at)) best = { text, at };
  }
  return best;
}

function roleOf(v: VaultDeployment, isHero: boolean, closed: boolean): string {
  if (closed) return "Retired agent";
  if (isHero) return S.liveError ? "Research agent · whether it runs is unknown, shown at left" : "Research agent · runs on this server, shown at left";
  return `${v.interval === 86_400_000 ? "Daily" : v.interval === 3_600_000 ? "Hourly" : "Periodic"}-budget agent${S.liveError ? "" : " · no loop running"}`;
}

function drawRoster(d: DeploymentRecord, heroSt: string, live: LiveStatus | null): void {
  // The live agent first: it is the one the page follows.
  const ordered = [...d.vaults].sort((a, b) => Number(b.name === S.hero?.name) - Number(a.name === S.hero?.name));
  const rows = ordered.map((v) => {
    const isHero = v.name === S.hero?.name;
    const chain = S.vaults.get(v.name);
    const closed = chain?.open === false;
    // Which agent a loop runs for comes from the log: unreadable, no open vault's status is known.
    const st = isHero ? heroSt : closed ? "closed" : S.liveError ? "unknown" : S.frozen ? "frozen" : "idle";
    const pillEl = h("span", {});
    pill(pillEl, st, true);
    const nowLine = isHero
      ? ($("#now-what").textContent ?? "").replace(/^./, (c) => c.toLowerCase())
      : st === "unknown"
        ? "unknown; the agent log cannot be read right now"
        : st === "closed"
        ? "nothing; its vault is closed"
        : st === "frozen"
          ? "nothing; all agents are frozen"
          : "nothing; it acts only when started";
    const last = lastAction(d, v.name, isHero ? live : null);
    const max = toAda(v.maxSpend);
    const li = h(
      "li",
      isHero ? { class: "sel" } : {},
      h("div", { class: `av${isHero ? "" : " grey"}`, "aria-hidden": "true" }, initials(v.name)),
      h("div", { class: "nm" }, h("b", {}, v.name), pillEl),
      h("div", { class: "role" }, roleOf(v, isHero, closed)),
      h("div", { class: "line" }, h("span", {}, "Now:"), " ", nowLine),
      h("div", { class: "line" }, h("span", {}, "Last:"), " ", last ? `${last.text} · ${hhmm(last.at)}` : "nothing recorded"),
    );
    if (chain?.open && isHero && staleLimits()) {
      li.append(h("div", { class: "minil" }, `Budget unavailable · ${fmt(chain.balance)} ADA in its vault`));
    } else if (chain?.open) {
      li.append(
        h("div", { class: "mini" }, h("i", { style: `width:${Math.min(100, (chain.used / max) * 100)}%` })),
        h("div", { class: "minil" }, `${fmt(chain.used)} of ${fmtShort(max)} ADA ${thisPer(v.interval)} · ${fmt(chain.balance)} ADA in its vault`),
      );
    } else if (!chain) {
      li.append(h("div", { class: "minil" }, "Reading its vault…"));
    }
    return li;
  });
  $("#roster").replaceChildren(...rows);
  $("#roster-count").textContent = `${d.vaults.length} agents · ${S.liveError ? "running unknown" : `${live?.running ? 1 : 0} running`}`;
}

/** `waiting` is the Freeze dialog's warning about an outstanding refill request, or "" for none. */
/**
 * The Freeze dialog's warning from the fleet's whole queue, since a freeze
 * stops every agent: any request still listed, readable or not and for any
 * vault, or that the queue cannot be read. `heroAsks`: the one listed request
 * is the featured agent's, waiting for you.
 */
function freezeWarning(heroAsks: boolean): string {
  if (S.pendingError || S.queueFiles === null) {
    return "This page cannot read the refill queue right now, so it cannot check whether a refill request is outstanding. After a freeze such a request can no longer be signed, and its agent asks again later.";
  }
  const listed = S.queueFiles.size;
  if (listed === 0) return "";
  if (listed === 1 && heroAsks) return "A refill request is waiting for you: after a freeze it can no longer be signed, and the agent asks again later.";
  return `${listed === 1 ? "A refill request is" : `${listed} refill requests are`} still in the queue. After a freeze ${listed === 1 ? "it" : "they"} can no longer be signed, and the agent asks again later.`;
}

function drawStop(waiting: string): void {
  const j = S.job;
  const dlg = $<HTMLDialogElement>("#dlg-freeze");
  // A dialog opened for another fleet, or for one that no longer reads unfrozen, is withdrawn, not confirmed.
  if (dlg.open && (!S.d || dialogFleet !== fleetIdentity(S.d) || S.frozen !== false)) {
    dialogFleet = null;
    dlg.close();
    S.receipts.stop = { ok: false, text: "Freeze not started: the fleet shown changed while the dialog was open; check it and press again", at: Date.now() };
  }
  const frozen = Boolean(S.frozen);
  $("#stopbox").classList.toggle("frozen", frozen);
  $("#stop-say").textContent =
    S.frozen === null
      ? "Reading the fleet…"
      : frozen
        ? "All agents are frozen. None can take money from its vault. Money already in their wallets stays spendable."
        : "If something looks wrong, stop every agent taking money from its vault. Money already in an agent's wallet stays spendable.";
  $("#dlg-waiting").hidden = !waiting;
  $("#dlg-waiting").textContent = waiting;
  if (j?.place === "stop") {
    redraw($("#stop-job"), null, () => [jobBox(j.kind === "freeze" ? "Freezing all agents…" : "Unfreezing all agents…", j)]);
  } else {
    redraw($("#stop-job"), `${S.receipts.stop?.at ?? ""}`, () => [receiptEl("stop")]);
  }
  const fb = $<HTMLButtonElement>("#btn-freeze");
  fb.textContent = frozen ? "Unfreeze all agents" : "Freeze all agents";
  fb.className = frozen ? "btn" : "btn stop";
  const off = ownerOff();
  fb.disabled = Boolean(j || off || S.frozen === null);
  fb.title = off;
}

const FEED_ICON: Record<string, [string, string]> = {
  pay: ["→", "pay"],
  refill: ["→", "pay"],
  ask: ["?", "ask"],
  held: ["✓", "held"],
  stop: ["■", "stop"],
  info: ["·", ""],
  owner: ["✓", "held"],
};

/** The owner's recorded transactions, as events beside the agent's. */
function ownerEvents(d: DeploymentRecord): LiveEvent[] {
  return d.txs.slice(-30).flatMap((t): LiveEvent[] => {
    const at = Date.parse(t.at);
    let m: RegExpExecArray | null;
    if (/^owner co-signed refill /.test(t.label)) return [{ at, kind: "info", text: "You approved a refill. It moved into the agent's wallet, with its fee to the protocol.", hash: t.txHash }];
    if ((m = /^vault (\S+) deposit of (\d+) ADA$/.exec(t.label))) return [{ at, kind: "info", text: `You added ${m[2]} test ADA to ${m[1]}'s vault.`, hash: t.txHash }];
    if ((m = /^fleet (frozen|unfrozen) \(propose\)$/.exec(t.label)))
      return [{ at, kind: "info", text: `You proposed to ${m[1] === "frozen" ? "freeze" : "unfreeze"} all agents. It applies after the fleet's waiting time.`, hash: t.txHash }];
    if ((m = /^fleet (frozen|unfrozen) \(apply\)$/.exec(t.label)))
      return [{ at, kind: "stop", text: m[1] === "frozen" ? "You froze all agents. No agent can take money from its vault." : "You unfroze all agents. They go back to work on their next round.", hash: t.txHash }];
    if ((m = /^vault (\S+) limits changed$/.exec(t.label))) return [{ at, kind: "info", text: `You changed ${m[1]}'s limits.`, hash: t.txHash }];
    return [];
  });
}

let feedKeys = "";
// The rows drawn last, by identity (time and hash, or time and text): only a
// row not among them enters with motion.
let feedRows = new Set<string>();
function drawFeed(d: DeploymentRecord, live: LiveStatus | null): void {
  const declined = S.declined.map((x): LiveEvent & { owner: true } => ({ at: x.at, kind: "ask", text: x.cleared ? `You cleared ${x.vault}'s refill request from the queue. You had already approved it on chain.` : `You declined ${x.vault}'s refill request. Nothing was signed or sent.`, owner: true }));
  const events = [...(live?.events ?? []), ...ownerEvents(d).map((e) => ({ ...e, owner: true })), ...declined].sort((a, b) => b.at - a.at).slice(0, 10);
  // Identity is time and hash, but a changed text (a seller's receipt added
  // to its payment) redraws the feed too, without replaying any movement.
  const keys = events.map((e) => `${e.at}${e.hash ?? ""}:${e.text}`).join("|");
  if (keys === feedKeys) return;
  const rowId = (e: { at: number; hash?: string; text: string }) => `${e.at}${e.hash ?? e.text}`;
  const old = feedRows;
  const firstDraw = feedKeys === "";
  feedKeys = keys;
  feedRows = new Set(events.map(rowId));
  $("#feed").replaceChildren(
    ...events.map((e) => {
      const [icon, cls] = "owner" in e ? FEED_ICON.owner! : (FEED_ICON[e.kind] ?? FEED_ICON.info!);
      return h(
        "li",
        !firstDraw && !old.has(rowId(e)) ? { class: "enter" } : {},
        h("time", {}, hhmm(e.at)),
        h("span", { class: `fi ${cls}`, "aria-hidden": "true" }, icon),
        h("span", {}, e.text),
        e.hash ? h("a", { class: "tx mono", href: explorer(e.hash), target: "_blank", rel: "noreferrer", title: "Opens the transaction on a preprod explorer" }, `${shortHash(e.hash)} ↗`) : h("span"),
      );
    }),
  );
  if (events.length === 0) $("#feed").replaceChildren(h("li", {}, h("span"), h("span"), h("span", { class: "muted" }, S.liveError ? "Cannot read the agent's log right now." : "Nothing yet.")));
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
  // Keyed to the vault as this record has it, fleet and protocol included,
  // so a draft never carries over to another vault of the same name and limits.
  const key = `${vaultKey(d, v)}:${staleLimits()}`;
  if (key !== moreDrawn) {
    moreDrawn = key;
    drawLimitsForm(d, v);
  }
  // What can be pressed changes in place, so a draft survives a busy signer.
  const held = ownerHeld();
  const submit = $<HTMLButtonElement>("#limits-submit");
  submit.disabled = Boolean(S.job || off || waiting || held);
  submit.title = off || held || (waiting ? "Answer the waiting refill request first." : "");
  $("#limits-note").textContent = staleLimits()
    ? "Your last change is on chain, but this server has not recorded it yet. Another change waits until it has."
    : held || `Budget ${fmtShort(toAda(v.maxSpend))} ADA a ${per(v.interval)}, approval above ${fmtShort(toAda(v.cosignAbove))} ADA. A change is signed on the server and starts a fresh budget count.`;
  $("#limits-wait").hidden = !waiting;
  // The trail follows each new history reading on its own, never the form's draft.
  if (heroHistory() !== trailDrawn) {
    trailDrawn = heroHistory();
    drawTrail(v);
  }
  const lj = $("#limits-job");
  if (S.job?.place === "limits") redraw(lj, null, () => [jobBox("Changing the limits…", S.job!)]);
  else redraw(lj, `r:${S.receipts.limits?.at ?? ""}`, () => [receiptEl("limits")]);
  void d;
}

function drawLimitsForm(d: DeploymentRecord, v: VaultDeployment): void {
  const drawnFor = vaultKey(d, v);
  // Limits
  $("#m-limits-h").textContent = `Change ${v.name}'s limits`;
  const field = (label: string, name: string, value: bigint) =>
    h("label", { class: "field" }, `${label} `, h("input", { name, type: "number", min: "0", step: "any", value: staleLimits() ? "" : String(toAda(value)), required: "" }), " ADA");
  const submit = h("button", { class: "btn", type: "submit", id: "limits-submit" }, "Sign the change on the server") as HTMLButtonElement;
  submit.disabled = true;
  const form = h(
    "form",
    { class: "limits" },
    h("p", { id: "limits-note" }),
    h("p", { id: "limits-wait", hidden: "" }, "Answer the waiting refill request first: a change now would void it."),
    field(`Budget per ${per(v.interval)}`, "budget", v.maxSpend),
    field("Approval above", "cosign", v.cosignAbove),
    h("p", { style: "margin-top:8px" }, submit),
    h("div", { id: "limits-job" }),
  ) as HTMLFormElement;
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const data = new FormData(form);
    // Sent only for the vault and fleet the form was drawn for.
    if (!S.d || !S.hero || vaultKey(S.d, S.hero) !== drawnFor) return;
    void runOwner("limits", "limits", "/limits", { name: v.name, budget: String(data.get("budget")), cosign: String(data.get("cosign")) }, fleetIdentity(d));
  });
  $("#m-limits").replaceChildren(form);
}

function drawTrail(v: VaultDeployment): void {
  const history = heroHistory();
  if (!history) $("#m-trail").textContent = "Reading the vault's history…";
  else {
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

/** The next-round ring and the request's countdown, every second. */
function clock(): void {
  const live = S.live;
  const p = waitingRequest();
  // Without a followed vault there is no round or request of its to count down.
  if (!S.hero) {
    $("#banner-count").textContent = "";
    $("#ring-t").textContent = "–";
    $("#ring-arc").setAttribute("stroke-dashoffset", "0");
    return;
  }
  if (p) $("#banner-count").textContent = `expires in ${mmss(p.request.validUntil - Date.now())}`;
  const roundMs = (live?.roundSeconds ?? 30) * 1000;
  const st = heroState();
  // An unreadable log gives no next round to count down to.
  const next = st === "unknown" ? null : (live?.nextRoundAt ?? null);
  const busy = st === "paying" || st === "refilling";
  const rem = next === null ? null : Math.max(0, next - Date.now());
  $("#ring-t").textContent = busy ? "now" : rem === null ? "–" : rem === 0 ? "due" : mmss(rem);
  $("#ring-arc").setAttribute("stroke-dashoffset", busy || rem === null ? "0" : String(119.4 * (1 - rem / roundMs)));
  const v = S.hero;
  if (v) {
    const end = periodEnd(Date.now(), v.interval);
    $("#b-reset").textContent = `Resets at ${hhmm(end)}, in ${Math.ceil((end - Date.now()) / 60000)} min`;
  }
}

// ---------------------------------------------------------------- wiring

/** The fleet the open Freeze dialog was opened for. */
let dialogFleet: string | null = null;

function wire(): void {
  // Another tab's press, saved or settled, changes what may be pressed here at once.
  window.addEventListener("storage", (e) => {
    if (e.key === null || e.key.startsWith(PRESSED)) draw();
  });
  document.addEventListener("click", (e) => {
    const t = (e.target as HTMLElement).closest("button");
    if (!t) return;
    const v = S.hero;
    if (t.id === "btn-fund" && v) void runOwner("s1", "deposit", "/deposit", { name: v.name });
    else if (t.id === "btn-approve" && t.dataset.id) void runOwner("s3", "approve", `/cosign/${t.dataset.id}`);
    else if (t.id === "btn-decline" && t.dataset.id) void decline(t.dataset.id);
    else if (t.id === "btn-freeze") {
      if (S.frozen) void runOwner("stop", "unfreeze", "/unfreeze");
      else if (S.d && S.frozen === false) {
        dialogFleet = fleetIdentity(S.d);
        $<HTMLDialogElement>("#dlg-freeze").showModal();
      }
    } else if (t.id === "dlg-ok") {
      $<HTMLDialogElement>("#dlg-freeze").close();
      const fleet = dialogFleet;
      dialogFleet = null;
      // Confirmed for the fleet it was opened on, and only while that fleet still reads unfrozen.
      if (fleet && S.frozen === false) void runOwner("stop", "freeze", "/freeze", undefined, fleet);
    } else if (t.id === "dlg-cancel") {
      dialogFleet = null;
      $<HTMLDialogElement>("#dlg-freeze").close();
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
  if (S.job || ownerOff() || !S.d) return;
  // The removal names the fleet shown at the press; the server refuses it for any other.
  const fleet = fleetIdentity(S.d);
  if (fleet === null) return;
  const vault = S.pending.find((p) => p.file === id)?.request.vault ?? S.hero?.name ?? "the agent";
  S.declining = id;
  S.receipts.s3 = undefined;
  draw();
  let answered: { ok: boolean; status: number; error?: string; cleared?: boolean } | null = null;
  try {
    const res = await fetch(`/api/owner/decline/${id}`, { method: "POST", headers: { "x-owner-fleet": fleet, "x-owner-after": S.signerLatest ?? "none" } });
    const body = (await res.json().catch(() => ({}))) as { error?: string; cleared?: string; declined?: string };
    // A 5xx is the relay's or the signer's failure, not its answer: the
    // decline may have happened, so it is settled by the queue below. So is
    // a success whose body does not name this request as declined or cleared.
    const named = body.declined === id || body.cleared === id;
    answered = res.status >= 500 || (res.ok && !named) ? null : { ok: res.ok, status: res.status, error: body.error, cleared: body.cleared === id };
  } catch {
    answered = null;
  }
  // The queue as it stands after the answer, read before the controls come back.
  const since = tick();
  await readLive(true);
  S.declining = null;
  // The queue read after it is this fleet's only while the page still shows
  // the fleet the press was made for.
  const sameFleet = Boolean(S.d && fleetIdentity(S.d) === fleet);
  // Presence is the queue's own file list from a read that began after the
  // answer: a request can be listed while its row is unreadable, so the rows
  // offered for signing do not say whether it is still there.
  const fresh = sameFleet && S.queueAt > since && S.queueFiles !== null;
  const listed = fresh ? S.queueFiles!.has(id) : null;
  const still = !fresh ? "unread" : !listed ? "gone" : S.pending.some((p) => p.file === id) ? "waiting" : "unreadable";
  if (answered?.ok && !sameFleet) {
    S.receipts.s3 = { ok: true, text: `Declined ${vault}'s request for the fleet shown when you pressed, which this page no longer shows`, at: Date.now() };
  } else if (answered?.ok) {
    // Gone from the queue whatever the read after it said.
    S.consumed.add(id);
    S.pending = S.pending.filter((p) => p.file !== id);
    // A request already co-signed on chain is only cleared from the queue:
    // its refill happened.
    S.receipts.s3 = answered.cleared
      ? { ok: true, text: "Cleared: you had already approved this refill on chain, so only its queue entry was removed", at: Date.now() }
      : { ok: true, text: "Declined: nothing was signed or sent", at: Date.now() };
    S.declined.push({ vault, at: Date.now(), cleared: answered.cleared });
  } else if (answered) {
    S.receipts.s3 = { ok: false, text: `Not declined: ${answered.error ?? `status ${answered.status}`}.`, at: Date.now() };
  } else if (still === "waiting") {
    S.receipts.s3 = { ok: false, text: "Not declined: the server did not confirm a decline, and the request is still waiting.", at: Date.now() };
  } else {
    const how = {
      unreadable: "is still in the queue, but its record cannot be read; it may not have been declined",
      gone: "is no longer in the queue; it may have been declined",
      unread: sameFleet ? "could not be read again; it may have been declined" : "is in the queue of a fleet this page no longer shows, so it was not checked; it may have been declined",
    }[still];
    S.receipts.s3 = { ok: false, text: `Unknown: the server did not confirm a decline, and the request ${how}`, at: Date.now() };
  }
  draw();
}

async function start(): Promise<void> {
  // A press this browser sent before a reload is followed again, never resent:
  // owner actions stay off from the first draw until its record is found.
  const pressed = remembered();
  if (pressed) {
    S.unresolved = `the "${pressed.kind}" press from before this page loaded`;
    S.unresolvedPress = pressed.requestId;
  }
  skeleton();
  wire();
  drawWalletCheck();
  if (pressed) {
    $("#notice").textContent = `Finding what happened to ${S.unresolved}; owner actions are off until then.`;
    $("#notice").hidden = false;
  }
  if (pressed) void recoverRequest(pressed);
  await readDeployment();
  // The cheap feeds and the clock start at once; the paced chain reads follow
  // and never hold them up.
  await readLive();
  setInterval(() => void readLive(), 5_000);
  setInterval(() => void pollSigner(), 5_000);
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
  const app = document.getElementById("app");
  if (app) app.textContent = `Could not load: ${(err as Error).message}`;
});
