import "./globals";
import "./style.css";

import { BlockfrostProvider, KoiosProvider, type IFetcher, type UTxO } from "@meshsdk/core";
import {
  budgetLeft,
  chainTime,
  contextOf,
  Drip,
  dripSummary,
  blockfrostAt,
  blockfrostThrough,
  blockfrostUrlServes,
  fleetIdentity,
  demeterUrl,
  type DeploymentRecord,
  failureText,
  feeCarrierLovelace,
  feesByAsset,
  Fleet,
  fleetOf,
  floatHoldings,
  lossLimit,
  parseDeployment,
  type PendingCosign,
  periodEnd,
  ProtocolFee,
  queueRow,
  vestingUtxos,
  trailCsv,
  trailFileName,
  trailRows,
  unitOf,
  Vault,
  type VaultDeployment,
  type VaultSpend,
  type VaultHistory,
  vaultHistory,
  verifyPending,
  waitForRefill,
} from "agentic-defi-off-chain";

import { connectWallet, type ConnectedWallet, installedWallets, settleWalletCosign, signAndSubmitPartial } from "./wallet";

// The treasury console: what each agent may still spend and what it could lose,
// the fleet freeze switch, refills waiting for the owner's co-sign, and the
// protocol fees the treasury has earned. Reads the chain through the provider
// key given in the root .env.local (Demeter or Blockfrost) or Koios's public API.

// Validated by vite.config.ts, which also picks the deployment record and the Koios relay from it.
declare const __NETWORK__: "preprod" | "preview" | "mainnet";
const network = __NETWORK__;
// Set by vite.config.ts for the local dev server only; empty in a built bundle.
declare const __PROVIDER_KEYS__: Partial<
  Record<"DEMETER_API_KEY" | "BLOCKFROST_PROJECT_ID" | "BLOCKFROST_URL" | "BLOCKFROST_NETWORK" | "KOIOS_API_KEY", string>
>;
const demeterKey = __PROVIDER_KEYS__.DEMETER_API_KEY ?? "";
const blockfrostKey = __PROVIDER_KEYS__.BLOCKFROST_PROJECT_ID ?? "";
const blockfrostUrl = __PROVIDER_KEYS__.BLOCKFROST_URL ?? "";
const useBlockfrostUrl = blockfrostUrl !== "" && blockfrostKey !== "" && blockfrostUrlServes(__PROVIDER_KEYS__.BLOCKFROST_NETWORK ?? "", network);
const koiosKey = __PROVIDER_KEYS__.KOIOS_API_KEY ?? "";
// Set by vite.config.ts when its dev server relays the Blockfrost URL under
// /blockfrost with the key added there; the page then holds no key.
declare const __BLOCKFROST_RELAY__: boolean;

/**
 * Koios answers without an Access-Control-Allow-Origin header, so a browser
 * page cannot read it at its own address. Under the dev server (`just
 * frontend`) the provider's requests go to the same origin, which relays them
 * (vite.config.ts). Mesh takes either a network name or a URL; the network
 * name is kept, as a URL makes it treat the chain as mainnet.
 */
function koiosThroughDevServer(koios: KoiosProvider): KoiosProvider {
  if (import.meta.env.DEV) {
    (koios as unknown as { _axiosInstance: { defaults: { baseURL: string } } })._axiosInstance.defaults.baseURL = `${location.origin}/koios/api/v1`;
  }
  return koios;
}

// The same order as the CLI: Demeter, then a Blockfrost URL, then Blockfrost, then Koios.
const provider = demeterKey
  ? new BlockfrostProvider(demeterUrl(network, demeterKey))
  : __BLOCKFROST_RELAY__
  ? // The relay paces every page together; this page's own pacing only keeps
    // it from queueing more than the relay sends.
    blockfrostThrough(`${location.origin}/blockfrost`, 1)
  : useBlockfrostUrl
  ? blockfrostAt(blockfrostUrl, blockfrostKey, DEFAULT_PER_SECOND)
  : blockfrostKey && !blockfrostUrl
  ? new BlockfrostProvider(blockfrostKey)
  : // A network name, not a URL (Mesh treats any URL as mainnet); without a
    // key it sends no Authorization header, which the public API accepts.
    koiosThroughDevServer(new KoiosProvider(network === "mainnet" ? "api" : network, (koiosKey || undefined) as string));
const providerName = demeterKey
  ? "Demeter (your key)"
  : __BLOCKFROST_RELAY__
  ? "Blockfrost-compatible API at BLOCKFROST_URL, through this server (your key stays on the server)"
  : useBlockfrostUrl
  ? "Blockfrost-compatible API at BLOCKFROST_URL (your key)"
  : blockfrostKey && !blockfrostUrl
  ? "Blockfrost (your key)"
  : koiosKey ? "Koios (your key)" : "Koios public API";
const input = { provider: provider as unknown as IFetcher & BlockfrostProvider, network };

const explorer = (hash: string) =>
  `https://${network === "mainnet" ? "" : `${network}.`}cardanoscan.io/transaction/${hash}`;
const ada = (l: bigint) => `${(Number(l) / 1e6).toLocaleString("en", { maximumFractionDigits: 2 })} ADA`;
/** Lovelace as ADA to the last lovelace, for an amount about to be signed. */
const exactAda = (l: bigint) => {
  const sign = l < 0n ? "-" : "";
  const abs = l < 0n ? -l : l;
  const frac = (abs % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return `${sign}${abs / 1_000_000n}${frac ? `.${frac}` : ""} ADA`;
};

/** A quantity of `unit` for people: ADA for lovelace, else token units with the asset name. */
function amountOf(unit: string, quantity: bigint): string {
  if (unit === "lovelace") return ada(quantity);
  const name = unit.slice(56);
  const label = /^([0-9a-f]{2})+$/.test(name) ? new TextDecoder().decode(Uint8Array.from(name.match(/../g)!.map((b) => parseInt(b, 16)))) : "";
  return `${quantity.toLocaleString("en")} ${label || `${unit.slice(0, 8)}…`}`;
}
const short = (h: string) => `${h.slice(0, 8)}…${h.slice(-6)}`;
const when = (ms: number) => new Date(ms).toISOString().replace("T", " ").slice(0, 16) + " UTC";

function h(tag: string, attrs: Record<string, string> = {}, ...children: (Node | string)[]): HTMLElement {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  for (const c of children) el.append(c);
  return el;
}

let wallet: ConnectedWallet | null = null;
const status = h("p", { class: "status", role: "status" });
const say = (text: string) => (status.textContent = text);

/**
 * The live demo's owner signer, when the dev server relays one (vite.config.ts,
 * OWNER_SIGNER_PORT). A page served with the relay is in hosted mode for
 * good: the four owner actions (co-sign, freeze, unfreeze, limits) go
 * only to the server, and are off, never handed to a browser wallet, while
 * the signer is unreachable or acts on another fleet than this page shows. A
 * connected wallet only moves drips.
 */
// Set by vite.config.ts: whether this dev server relays an owner signer.
declare const __OWNER_RELAY__: boolean;
const hosted = __OWNER_RELAY__;
let ownerSigner: { connection: string; fleet: string } | null = null;
let signerMismatch = "";
let ownerJobRunning = false;

async function readOwnerSigner(d: DeploymentRecord): Promise<void> {
  if (!hosted) return;
  let info: { connection?: string; fleet?: string | null } | null = null;
  try {
    const res = await fetch("/api/owner/info");
    info = res.ok && (res.headers.get("content-type") ?? "").includes("json") ? await res.json() : null;
  } catch {
    info = null;
  }
  // Assigned together, after the read, so no click sees a half-updated state.
  if (info?.fleet && info.fleet === fleetIdentity(d) && info.connection?.startsWith(`${network} via `)) {
    ownerSigner = { connection: info.connection, fleet: info.fleet };
    signerMismatch = "";
  } else {
    ownerSigner = null;
    signerMismatch = info
      ? "This server's owner signer acts on another deployment or network than this page shows, so owner actions are off."
      : "This server's owner signer is not answering, so owner actions are off until it does.";
  }
}

/**
 * An owner action whose outcome this page could not read: its answer was
 * lost, or its status stopped answering. Until it is resolved every owner
 * control stays disabled, across refreshes, so no second signature is
 * invited while the first may have gone through; the page's readings go on.
 */
let unresolved: string | null = null;

/** Where an owner action goes: the server, nowhere (hosted but not ready), or the browser wallet. */
function ownerRoute(): "server" | "off" | "wallet" {
  return hosted ? (ownerSigner && !unresolved ? "server" : "off") : "wallet";
}

/** Why owner actions are off, for a control pressed or drawn while they are. */
function ownerOffReason(): string {
  return unresolved
    ? `Owner actions stay off: the outcome of ${unresolved} is not known yet. Check its status in the line above.`
    : signerMismatch;
}

/** Owner controls are drawn disabled while owner actions are off. */
function ownerControl<T extends HTMLElement>(control: T): T {
  control.setAttribute("data-owner-action", "");
  if (ownerRoute() === "off") control.setAttribute("disabled", "");
  return control;
}

/**
 * The recovery line for an action of unknown outcome, kept apart from the
 * status line: a refresh error or a drip message there must not remove the
 * only controls that can end the lock.
 */
const recovery = h("p", { class: "status recovery", role: "alert" });

/**
 * Show what is known of the unresolved action, a read-only check, and, when
 * the signer keeps no record (`missing`), the operator's confirmation that
 * the chain was checked; only that confirmation ends the lock without a status.
 */
function showRecovery(text: string, retry: () => void, missing: boolean): void {
  const again = h("button", { type: "button" }, "Check again");
  // One recovery choice at a time: while a check runs, neither button is
  // shown, so an acknowledgment cannot be overtaken by that check's answer
  // and a second check cannot overlap the first.
  again.addEventListener("click", () => {
    recovery.replaceChildren("Checking its status…");
    retry();
  });
  const parts: (Node | string)[] = [`${text} `, again];
  if (missing) {
    const checked = h("button", { type: "button" }, "I checked the chain: turn owner actions back on");
    checked.addEventListener("click", () => {
      clearRecovery();
      say("Owner actions are back on.");
      void render().catch((err) => say(`Refresh failed: ${(err as Error).message}`));
    });
    parts.push(" ", checked);
  }
  recovery.replaceChildren(...parts);
  // The status line may still say the action is being signed; it is not known to be.
  say("");
}

function clearRecovery(): void {
  unresolved = null;
  recovery.replaceChildren();
}

/** Record an owner action of unknown outcome and disable the owner controls already drawn. */
function markUnresolved(what: string): void {
  unresolved = what;
  for (const control of document.querySelectorAll("[data-owner-action]")) control.setAttribute("disabled", "");
}

type OwnerJob = { id?: string; action?: string; state?: string; log?: string[]; error?: string };

/** Poll a started job until it ends; an unreadable status leaves it to be checked again, never resent. */
async function followJob(job: OwnerJob): Promise<void> {
  ownerJobRunning = true;
  try {
    while (job.state === "running") {
      // A re-check of an unresolved action says so on the recovery line instead.
      if (!unresolved) say(`Server signing: ${job.action}… ${job.log?.at(-1) ?? ""}`);
      await new Promise((r) => setTimeout(r, 3000));
      const known = job;
      try {
        const res = await fetch(`/api/owner/jobs/${job.id}`);
        if (res.status === 404) {
          markUnresolved(`"${job.action}" (job ${job.id})`);
          showRecovery(
            `The server keeps no record of "${job.action}" (job ${job.id}); it may have restarted, so whether it ran is unknown. Check the fleet, the queue and the vault on chain before pressing again.`,
            () => void followJob(known),
            true,
          );
          return;
        }
        if (!res.ok) throw new Error(`status ${res.status}`);
        job = await res.json();
      } catch (err) {
        markUnresolved(`"${job.action}" (job ${job.id})`);
        showRecovery(
          `The status of "${job.action}" (job ${job.id}) could not be read (${(err as Error).message}); it may still finish. Do not start it again.`,
          () => void followJob(known),
          false,
        );
        return;
      }
    }
    clearRecovery();
    const lines = (job.log ?? []).slice(-3).join("; ");
    say(job.state === "done" ? `Done: ${job.action}. ${lines}` : `Stopped: ${job.action}. ${lines}`);
  } finally {
    ownerJobRunning = false;
  }
  await render().catch((err) => say(`Refresh failed: ${(err as Error).message}`));
}

/**
 * After a POST whose answer was lost or unclear, find what the server did
 * with it by the page's own request id and follow the job it started. A miss
 * proves nothing: the signer keeps only its latest jobs and forgets them on a
 * restart, so the outcome stays unknown and the control stays disabled until
 * the operator has read the chain. It never sends the action again.
 */
async function recoverRequest(requestId: string, action: string): Promise<void> {
  markUnresolved(`the "${action}" press`);
  const retry = () => void recoverRequest(requestId, action);
  try {
    const res = await fetch(`/api/owner/requests/${requestId}`);
    if (res.status === 404) {
      showRecovery(
        `The server keeps no record of the "${action}" press (it may have restarted), so whether it ran is unknown. Check the fleet, the queue and the vault on chain before pressing again.`,
        retry,
        true,
      );
      return;
    }
    if (!res.ok) throw new Error(`status ${res.status}`);
    return await followJob(await res.json());
  } catch (err) {
    showRecovery(`No answer from the server (${(err as Error).message}); the action may have started. Do not press it again.`, retry, false);
  }
}

/**
 * Start one owner action on the server and follow it. `release` gives the
 * pressed control back only when the signer refused the request before
 * running anything (a 4xx answer with its reason).
 */
async function runOwner(path: string, body: unknown, release: () => void): Promise<void> {
  const requestId = [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, "0")).join("");
  let res: Response;
  let job: OwnerJob;
  try {
    res = await fetch(`/api/owner${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-owner-request": requestId },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    job = await res.json();
  } catch {
    // No answer, or not the signer's: it may or may not have started.
    return recoverRequest(requestId, path.split("/")[1]!);
  }
  if (res.status >= 400 && res.status < 500 && job.error) {
    say(`Not started: ${job.error}`);
    release();
    return;
  }
  if (!res.ok || !job.id) return recoverRequest(requestId, path.split("/")[1]!);
  await followJob(job);
}

/**
 * The disbursement trail download, as the CLI's `just trail` writes it: every
 * confirmed disbursement from the vault (a refill names the float), with a
 * note when the reading could not be checked as complete.
 */
function trailDownload(name: string, history: VaultHistory): HTMLElement {
  const download = h("button", { type: "button" }, "Download disbursement trail (CSV)");
  if (history.spends.length === 0) download.setAttribute("disabled", "");
  download.addEventListener("click", () => {
    const url = URL.createObjectURL(new Blob([trailCsv(trailRows(name, history))], { type: "text/csv" }));
    const a = h("a", { href: url, download: `${trailFileName(name)}.csv` });
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  return h(
    "div",
    {},
    download,
    history.complete ? "" : h("p", { class: "muted" }, `Not checked as complete: ${history.gaps.join("; ")}.`),
  );
}

/**
 * An element shown as "Reading …" until `content` resolves, then replaced by
 * it (or by its error): the history waits behind the current state, so the
 * owner's controls come first.
 */
function filledLater(placeholder: HTMLElement, content: Promise<HTMLElement>, onError: (err: unknown) => HTMLElement): HTMLElement {
  content.then(
    (el) => placeholder.replaceWith(el),
    (err) => placeholder.replaceWith(onError(err)),
  );
  return placeholder;
}
const reading = (what: string) => h("p", { class: "muted" }, `Reading ${what}…`);

/** A vault's recent spends and its trail download, from its history. */
function spendsSection(v: VaultDeployment, history: VaultHistory): HTMLElement {
  const show = (q: bigint) => amountOf(unitOf(v.budget), q);
  const list = h("ul", { class: "txs" });
  for (const sp of [...history.spends].reverse().slice(0, 6)) {
    const to =
      sp.recipients.length === 0
        ? "a recipient not determined"
        : sp.recipients.map((a) => (a === v.float ? "float" : v.sellers.includes(a) ? `seller ${short(a)}` : short(a))).join(", ");
    list.append(
      h(
        "li",
        {},
        h("a", { href: explorer(sp.txHash), target: "_blank", rel: "noreferrer" }, short(sp.txHash)),
        ` ${sp.payout === undefined ? "an amount not read" : show(sp.payout)} to ${to}, fee ${show(sp.fee)}${sp.time ? `, ${when(sp.time)}` : ""}`,
      ),
    );
  }
  if (history.spends.length === 0) list.append(h("li", { class: "muted" }, "No spends yet."));
  return h("div", {}, list, trailDownload(v.name, history));
}

async function agentCard(
  d: DeploymentRecord,
  v: VaultDeployment,
  now: number,
  history: Promise<VaultHistory>,
  vesting: Promise<UTxO[]>,
): Promise<HTMLElement> {
  const vault = new Vault(input, v, contextOf(d));
  const state = await vault.read();
  const card = h("section", { class: "card agent" }, h("h3", {}, v.name));
  if (!state) {
    // A closed vault keeps its trail: the treasury's record outlives it.
    card.append(
      h("p", { class: "muted" }, "Closed by the owner."),
      filledLater(reading("the trail"), history.then((x) => trailDownload(v.name, x)), (err) => failedPanel("Trail", err)),
    );
    return card;
  }
  const unit = unitOf(v.budget);
  const show = (q: bigint) => amountOf(unit, q);
  const float = await floatHoldings(vault);
  const left = budgetLeft(v, state.state, now);
  const used = Number(v.maxSpend - left) / Number(v.maxSpend);
  const expired = now >= v.expiresAt;
  card.append(
    h(
      "div",
      { class: "meter", "aria-label": `Budget used ${Math.round(used * 100)}%` },
      h("div", { class: "fill", style: `width:${Math.min(100, used * 100).toFixed(1)}%` }),
    ),
    h(
      "dl",
      {},
      h("dt", {}, "Budget left"),
      h("dd", {}, `${show(left)} of ${show(v.maxSpend)} until ${when(periodEnd(now, v.interval))}`),
      h("dt", {}, "Float"),
      h("dd", {}, unit === "lovelace" ? ada(float.lovelace) : `${show(float.budget)} and ${ada(float.lovelace)} for fees`),
      h("dt", {}, "Loss limit"),
      h("dd", { class: "strong" }, show(lossLimit(v, state.state, now, float.budget))),
      h("dt", {}, "Key expires"),
      h("dd", { class: expired ? "bad" : "" }, expired ? `expired ${when(v.expiresAt)}` : when(v.expiresAt)),
      h("dt", {}, "In the vault"),
      h("dd", {}, show(state.balance)),
      h("dt", {}, "Owner co-signs above"),
      h("dd", {}, show(v.cosignAbove)),
    ),
  );
  card.append(
    h("h4", {}, "Recent spends"),
    filledLater(reading("the history"), history.then((x) => spendsSection(v, x)), (err) => failedPanel("Recent spends", err)),
  );
  if (hosted && unit === "lovelace") card.append(limitsForm(v));
  if (unit === "lovelace") card.append(dripSection(vault, now, vesting));
  return card;
}

/** Change an ADA vault's budget per period and co-sign amount through the owner signer. */
function limitsForm(v: VaultDeployment): HTMLElement {
  const field = (label: string, name: string, value: bigint) =>
    h("label", {}, `${label} `, h("input", { name, type: "number", min: "0", step: "any", value: String(Number(value) / 1e6), required: "" }), " ADA");
  const form = h(
    "form",
    { class: "limits" },
    h("h4", {}, "Change limits"),
    field("Budget per period", "budget", v.maxSpend),
    field("Co-sign above", "cosign", v.cosignAbove),
    ownerControl(h("button", { type: "submit" }, "Sign the change on the server")),
  ) as HTMLFormElement;
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    if (ownerRoute() !== "server") return void say(ownerOffReason());
    const data = new FormData(form);
    const button = form.querySelector("button")!;
    button.setAttribute("disabled", "");
    void runOwner("/limits", { name: v.name, budget: String(data.get("budget")), cosign: String(data.get("cosign")) }, () => button.removeAttribute("disabled"));
  });
  return form;
}

/** The live demo agent's latest log lines, when this server runs one. */
async function livePanel(): Promise<HTMLElement | ""> {
  const res = await fetch("/api/live-agent").catch(() => null);
  if (!res?.ok) return "";
  const lines = (await res.json()) as string[];
  return h(
    "section",
    { class: "card live" },
    h("h2", {}, "Live agent"),
    h("pre", { class: "log" }, lines.slice(-12).join("\n") || "No rounds yet."),
  );
}

/**
 * The vault's vesting drip, from its active locks: what they hold, what is
 * ready now and what the next crank moves (a crank claims one lock), and what
 * is not releasable yet. The move's amount is an estimate from this reading;
 * the crank re-reads the chain, and the operator confirms the amount it built
 * before the wallet is asked to sign. Filled in once the shared read of the
 * vesting address returns, so it never holds up the rest of the page; any
 * connected wallet may crank, paying only the network fee.
 */
function dripSection(vault: Vault, now: number, vesting: Promise<UTxO[]>): HTMLElement {
  const box = h("div", { class: "drip" }, h("h4", {}, "Vesting drip"), h("p", { class: "muted" }, "Reading the drip…"));
  void (async () => {
    try {
      const drip = new Drip(input, vault);
      const locks = await drip.locks(await vesting);
      if (locks.length === 0) {
        box.replaceChildren(
          h("h4", {}, "Vesting drip"),
          h("p", { class: "muted" }, "No active drip lock feeds this vault (just drip-lock in off-chain/). Forwarded so far: unknown from current locks."),
        );
        return;
      }
      const s = dripSummary(locks, now);
      const button = h("button", { type: "button" }, `Move about ${ada(s.nextCrank)} into the vault`);
      if (s.nextCrank === 0n) button.setAttribute("disabled", "");
      button.addEventListener("click", async () => {
        if (!wallet) return say("Connect a wallet first: any wallet may move a drip; it pays the network fee.");
        button.setAttribute("disabled", "");
        try {
          const { built, amount } = await drip.crank(wallet.api);
          if (!confirm(`This move transfers ${exactAda(amount)} from a drip lock into ${vault.deployment.name}. You pay only the network fee. Sign it?`)) {
            say("Drip move cancelled before signing.");
            button.removeAttribute("disabled");
            return;
          }
          say(`Sign the move of ${exactAda(amount)} in your wallet…`);
          await built.sign();
          await built.submit();
          say(`Submitted a move of ${exactAda(amount)} into ${vault.deployment.name}: transaction ${built.txHash}. The vault holds it once the transaction is in a block; refresh then.`);
        } catch (err) {
          say(`Failed: ${failureText(err)}`);
          button.removeAttribute("disabled");
        }
      });
      box.replaceChildren(
        h("h4", {}, `Vesting drip: ${s.locks} active lock${s.locks === 1 ? "" : "s"}`),
        h(
          "dl",
          {},
          h("dt", {}, "Forwarded so far"),
          h("dd", { class: "muted" }, "unknown from current locks"),
          h("dt", {}, "Held in them"),
          h("dd", {}, ada(s.locked)),
          h("dt", {}, "Ready to move"),
          h("dd", { class: s.ready > 0n ? "strong" : "" }, s.locks > 1 ? `${ada(s.ready)} (${ada(s.nextCrank)} in the next move)` : ada(s.ready)),
          h("dt", {}, "Not yet releasable"),
          h("dd", {}, `${ada(s.waiting)}, vesting until ${when(s.lastEnd)}`),
        ),
        button,
      );
    } catch (err) {
      // One unreadable drip must not hide the vault's other figures.
      box.replaceChildren(h("h4", {}, "Vesting drip"), h("p", { class: "bad" }, `The drip could not be read: ${(err as Error).message}`));
    }
  })();
  return box;
}

async function feesPanel(d: DeploymentRecord, historyByVault: Map<string, VaultHistory>): Promise<HTMLElement> {
  const protocol = new ProtocolFee(input, d.protocol);
  const fee = await protocol.read();
  const spendsByVault = new Map([...historyByVault].map(([name, x]) => [name, x.spends]));
  const incomplete = [...historyByVault].filter(([, x]) => !x.complete).map(([name]) => name);
  const all = [...spendsByVault.values()].flat();
  const total = feesByAsset(all);
  const rows = h("ul", { class: "plain" });
  for (const [name, spends] of spendsByVault) {
    if (spends.length === 0) continue;
    const parts = [...feesByAsset(spends)].map(([unit, q]) => amountOf(unit, q)).join(" + ");
    rows.append(h("li", {}, `${name}: ${spends.length} spend(s), ${parts}`));
  }
  const carrier = feeCarrierLovelace(all);
  const headline = total.size === 0 ? ada(0n) : [...total].map(([unit, q]) => amountOf(unit, q)).join(" + ");
  return h(
    "section",
    { class: "card" },
    h("h2", {}, "Protocol fees earned"),
    h("p", { class: "big" }, incomplete.length > 0 ? `${headline} (at least: history incomplete)` : headline),
    incomplete.length > 0
      ? h("p", { class: "bad" }, `The history of ${incomplete.join(", ")} could not be checked as complete, so this total may miss fees.`)
      : "",
    h(
      "p",
      { class: "muted" },
      `Every confirmed agent spend's tagged fee output read, ${all.length} in all, counted in each vault's budget asset, whether or not the treasury has moved it since.`,
      carrier > 0n ? ` Token-vault fee outputs also carried ${ada(carrier)} of minimum ADA from the agents' floats.` : "",
    ),
    rows,
    h(
      "p",
      {},
      `Fee: ${fee.current.rateBps / 100}% of each refill, at least ${ada(fee.current.floor)} for ADA vaults`,
      fee.current.tokenFloors.length > 0
        ? ` and ${fee.current.tokenFloors.map((t) => amountOf(t.unit, t.floor)).join(", ")} for those token vaults`
        : "",
      `, paid in the vault's own asset (ceilings in code: 1% and 1 ADA; each token vault caps its own floor).`,
      fee.pending ? ` Pending change to ${fee.pending.value.rateBps / 100}% from ${when(fee.pending.applyAfter)}.` : "",
    ),
  );
}

async function fleetPanel(d: DeploymentRecord): Promise<HTMLElement> {
  const fleet = new Fleet({ ...input, wallet: wallet?.api }, fleetOf(d));
  const f = await fleet.read();
  const button = ownerControl(h("button", { type: "button", class: f.frozen ? "" : "danger" }, f.frozen ? "Unfreeze the fleet" : "Freeze every agent"));
  button.addEventListener("click", async () => {
    const route = ownerRoute();
    if (route === "off") return say(ownerOffReason());
    if (route === "server") {
      button.setAttribute("disabled", "");
      return runOwner(f.frozen ? "/unfreeze" : "/freeze", undefined, () => button.removeAttribute("disabled"));
    }
    if (!wallet) return say("Connect the owner's wallet first.");
    button.setAttribute("disabled", "");
    try {
      const p = f.frozen ? await fleet.proposeUnfreeze() : await fleet.proposeFreeze();
      say("Sign the proposal in your wallet…");
      await p.built.sign();
      await p.built.submit();
      say(`Proposed (${short(p.built.txHash)}). It applies after ${when(p.applyAfter)}; keep this page open.`);
      while ((await chainTime(provider)) < p.applyAfter) await new Promise((r) => setTimeout(r, 5000));
      const apply = await fleet.applyPending(undefined, p.value);
      say("Sign the change in your wallet…");
      await apply.sign();
      await apply.submit();
      say(`${f.frozen ? "Unfrozen" : "Frozen"}: ${short(apply.txHash)}. Refresh once it is in a block.`);
    } catch (err) {
      say(`Failed: ${failureText(err)}`);
    } finally {
      button.removeAttribute("disabled");
    }
  });
  return h(
    "section",
    { class: `card fleet ${f.frozen ? "frozen" : ""}` },
    h("h2", {}, "Fleet"),
    h("p", { class: "big" }, f.frozen ? "Frozen: no agent can withdraw from its vault" : `Running: ${f.members.length} agent key(s)`),
    f.pending ? h("p", {}, `Change pending from ${when(f.pending.applyAfter)}.`) : "",
    button,
  );
}

async function pendingPanel(d: DeploymentRecord, now: number): Promise<HTMLElement> {
  const card = h("section", { class: "card" }, h("h2", {}, "Waiting for your co-sign"));
  let items: { file: string; request?: PendingCosign; error?: string }[];
  try {
    items = await (await fetch("/api/pending")).json();
  } catch (err) {
    card.append(h("p", { class: "bad" }, `The co-sign queue could not be read: ${(err as Error).message}`));
    return card;
  }
  if (items.length === 0) {
    card.append(h("p", { class: "muted" }, "No refill is waiting."));
    return card;
  }
  for (const item of items) {
    try {
      // The same per-row check the CLI and the agent's MCP server apply.
      const row = item.request === undefined ? undefined : queueRow(item.file, JSON.stringify(item.request));
      if (!row?.request) throw new Error(row?.problem ?? item.error ?? "unreadable");
      card.append(pendingRow(d, item.file, row.request, now));
    } catch (err) {
      card.append(
        h("div", { class: "row" }, h("span", { class: "bad" }, `Request ${short(item.file)} is malformed and cannot be signed: ${(err as Error).message}`)),
      );
    }
  }
  return card;
}

function pendingRow(d: DeploymentRecord, file: string, p: PendingCosign, now: number): HTMLElement {
  const v = d.vaults.find((x) => x.name === p.vault);
  const amount = amountOf(p.unit, BigInt(p.amount));
  const fee = amountOf(p.unit, BigInt(p.fee));
  const expired = now >= p.validUntil;
  const button = h("button", { type: "button" }, expired ? "Expired" : "Check, co-sign and submit");
  if (expired || !v) button.setAttribute("disabled", "");
  ownerControl(button);
  button.addEventListener("click", async () => {
    const route = ownerRoute();
    if (route === "off") return say(ownerOffReason());
    if (route === "wallet" && !wallet) return say("Connect the owner's wallet first.");
    if (!v) return;
    try {
      // Sign only what the request says: the transaction itself is checked.
      const vault = new Vault(input, v, contextOf(d));
      const problems = await verifyPending(vault, p, await chainTime(provider));
      // The request picked is the queue file; it must name the transaction signed.
      if (file !== p.id || p.id !== p.txHash) problems.push("the request's file does not name its transaction");
      if (problems.length > 0) return say(`Not signed: ${problems.join("; ")}`);
      // The server's CLI checks the request again before it signs (cosignAndSubmit).
      if (route === "server") {
        button.setAttribute("disabled", "");
        return await runOwner(`/cosign/${file}`, undefined, () => button.removeAttribute("disabled"));
      }
      if (!wallet) return say("Connect the owner's wallet first.");
      const hash = await signAndSubmitPartial(wallet, p.partialTx, (tx) => provider.submitTx(tx));
      button.setAttribute("disabled", "");
      await settleWalletCosign(hash, () => waitForRefill(provider, hash, vault), () => fetch(`/api/pending/${file}`, { method: "DELETE" }), say);
    } catch (err) {
      say(`Failed: ${failureText(err)}`);
    }
  });
  return h(
    "div",
    { class: "row" },
    h(
      "span",
      {},
      `${p.vault}: refill ${amount} to ${v && p.to === v.float ? "its float" : short(p.to)}, fee ${fee}, ` +
        (expired ? `expired ${when(p.validUntil)}; the agent must ask again` : `valid until ${when(p.validUntil)}`),
    ),
    button,
  );
}

function walletBar(): HTMLElement {
  const bar = h("div", { class: "wallet" });
  if (ownerSigner) {
    bar.append(
      h("strong", {}, "Demo: "),
      "owner actions (co-sign, freeze, unfreeze, limits) are signed on this server with its preprod test owner key. A connected wallet is used only to move a drip.",
    );
  } else if (signerMismatch) {
    bar.append(h("span", { class: "bad" }, signerMismatch));
  }
  if (wallet) {
    bar.append(`Wallet: ${wallet.name}`);
    return bar;
  }
  const names = installedWallets();
  if (names.length === 0) {
    if (!hosted) bar.append("No browser wallet found: owner actions (freeze, co-sign) need a CIP-30 wallet; the CLI does the same.");
    return bar;
  }
  for (const name of names) {
    const b = h("button", { type: "button" }, `Connect ${name}`);
    b.addEventListener("click", async () => {
      wallet = await connectWallet(name);
      await render();
    });
    bar.append(b);
  }
  return bar;
}

/** A panel that could not be read, in place of the panel, so the others still show. */
function failedPanel(title: string, err: unknown): HTMLElement {
  return h("section", { class: "card" }, h("h2", {}, title), h("p", { class: "bad" }, `Could not be read: ${(err as Error).message}`));
}

let renders = 0;

async function render(): Promise<void> {
  const generation = ++renders;
  const app = document.getElementById("app")!;
  const res = await fetch("/api/deployment");
  if (!res.ok) {
    app.replaceChildren(h("p", {}, `No deployment for ${network}: run the deploy steps in the README.`));
    return;
  }
  const d = parseDeployment(await res.text());
  await readOwnerSigner(d);
  const now = await chainTime(provider);
  // Requests leave one at a time (providers.ts), so the vault histories and
  // the drip's vesting read, the most requests by far, start only once the
  // current state is shown: the owner's controls never wait behind them.
  let showHistory!: () => void;
  const shown = new Promise<void>((r) => (showHistory = r));
  const historyByVault = new Map(
    d.vaults.map((v) => [
      v.name,
      shown.then(() =>
        vaultHistory(new Vault(input, v, contextOf(d)), d.protocol.treasury).catch(
          (err): VaultHistory => ({ spends: [], complete: false, gaps: [`its history could not be read (${(err as Error).message})`] }),
        ),
      ),
    ]),
  );
  // One read of the public vesting address per refresh, shared by every card's drip panel.
  const vesting = shown.then(() => vestingUtxos(input, network === "mainnet" ? 1 : 0));
  vesting.catch(() => {});
  const allHistory = Promise.all([...historyByVault].map(async ([name, x]) => [name, await x] as const)).then((xs) => new Map(xs));
  // Each panel is read on its own: one that fails shows its error, and the
  // fleet's freeze control stays usable whatever else cannot be read.
  const [live, fleet, pending, ...agents] = await Promise.all([
    livePanel().catch((err) => failedPanel("Live agent", err)),
    fleetPanel(d).catch((err) => failedPanel("Fleet", err)),
    pendingPanel(d, now).catch((err) => failedPanel("Waiting for your co-sign", err)),
    ...d.vaults.map((v) => agentCard(d, v, now, historyByVault.get(v.name)!, vesting).catch((err) => failedPanel(v.name, err))),
  ]);
  const fees = filledLater(h("section", { class: "card" }, h("h2", {}, "Protocol fees earned"), reading("every vault's history")), allHistory.then((x) => feesPanel(d, x)), (err) => failedPanel("Protocol fees earned", err));
  // A newer render, a running owner action or a field being edited wins over
  // this reading: it is dropped, history unread, rather than replacing what
  // the operator uses.
  if (generation !== renders) return;
  if (refreshing && (ownerJobRunning || editing())) return;
  app.replaceChildren(
    h(
      "header",
      {},
      h("h1", {}, "devex-hackathon"),
      h("p", { class: "tag" }, "Give the agent a budget, not the treasury."),
      h("p", { class: "muted" }, `${network} via ${providerName}; chain time ${when(now)}`),
      walletBar(),
      status,
      recovery,
    ),
    h("div", { class: "grid top" }, fleet, fees, pending),
    live,
    h("h2", {}, "Agents"),
    h("div", { class: "grid" }, ...agents),
  );
  showHistory();
  // Settled before the next refresh may start, so two readings never queue together.
  await Promise.allSettled([allHistory, vesting]);
}

const editing = () => document.activeElement instanceof HTMLInputElement;
let refreshing = false;

render().catch((err) => {
  document.getElementById("app")!.textContent = `Could not load: ${(err as Error).message}`;
});

// The live demo changes on its own: read it again every 90 seconds, unless an
// owner action is running or the operator is typing in a form, and never
// while the last reading's history is still being read.
setInterval(() => {
  if (!hosted || ownerJobRunning || editing() || refreshing) return;
  refreshing = true;
  render()
    .catch((err) => say(`Refresh failed: ${(err as Error).message}`))
    .finally(() => (refreshing = false));
}, 60_000);
