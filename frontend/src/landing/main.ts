import "@fontsource-variable/inter";
import "./landing.css";

import { AGENT3, REFILL_LEAVES, type Hash } from "./data";
import { pageHtml } from "./markup";
import { Replay, type DemoState } from "./replay";

const NO_HASH: Hash = { short: "", full: "", href: "#" };

const root = document.querySelector<HTMLElement>("#landing");
if (!root) throw new Error("landing.html has no #landing");
declare const __OWNER_RELAY__: boolean;
// Only the hosted demo's server runs the live console beside this page.
root.innerHTML = pageHtml(__OWNER_RELAY__);

const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const replay = new Replay(paint);

const CHIPS: Record<DemoState["status"], [string, string]> = {
  live: ["live", "Paying"],
  refill: ["live", "Refilling"],
  wait: ["wait", "Waiting for you"],
  held: ["held", "Limit held"],
  frozen: ["frozen", "Frozen"],
  low: ["wait", "Waiting for refill"],
};

type Value = string | number | boolean | Hash | { label: string; cls: string } | (() => void);

/** Every bound value and action of the page, from the replay's state. */
function values(): Record<string, Value> {
  const s = replay.state;
  const f = (n: number) => n.toFixed(2);
  const stage = (i: number) => ({ label: s.labels[i] ?? "", cls: s.bad === i ? "bad" : i < s.stage ? "done" : i === s.stage ? "now" : "" });
  const [chipCls, chipText] = CHIPS[s.status];
  const signing = s.busy && s.scene === "ask";
  return {
    jPay: s.jump === "pay" ? "on" : "",
    jAsk: s.jump === "ask" ? "on" : "",
    jHeld: s.jump === "held" ? "on" : "",
    jFreeze: s.jump === "freeze" ? "on" : "",
    jumpPay: () => replay.playPay(true),
    jumpAsk: () => replay.ask(true),
    ask: () => replay.ask(false),
    jumpHeld: () => replay.playHeld(),
    jumpFreeze: () => replay.askFreeze(true),
    reset: () => replay.reset(),
    playPay: () => replay.playPay(false),
    fund: () => replay.fund(),
    approve: () => replay.approve(),
    decline: () => replay.decline(),
    askFreeze: () => replay.askFreeze(false),
    doFreeze: () => replay.doFreeze(),
    cancelFreeze: () => replay.cancelFreeze(),
    unfreeze: () => replay.unfreeze(),
    s2chipCls: s.frozen ? "frozen" : s.refused ? "held" : s.waiting ? "" : s.status === "low" ? "wait" : "live",
    s2chip: s.frozen ? "Frozen" : s.refused ? "Limit held" : s.waiting ? "Paused" : s.status === "low" ? "Waiting for refill" : "Running",
    s3chipCls: s.waiting ? "wait" : signing ? "live" : "",
    s3chip: s.waiting ? "Waiting on you" : signing ? "Signing" : "Nothing waiting",
    waiting: s.waiting,
    notWaiting: !s.waiting,
    mmss: `${Math.floor(s.secs / 60)}:${String(s.secs % 60).padStart(2, "0")}`,
    busy: s.busy,
    payOff: s.busy || s.frozen || s.waiting,
    // A deposit now would void the waiting request, as on the live console.
    fundOff: s.busy || s.waiting,
    askOff: s.busy || s.frozen,
    s1: s.lit === 1 ? "now" : "",
    s2: s.lit === 2 ? "now" : "",
    s3: s.waiting ? "waiting" : s.lit === 3 ? "now" : "",
    s2line: s.frozen
      ? "Frozen: its spends from the vault fail"
      : s.waiting
        ? "Paused until you answer"
        : s.refused
          ? "Stopped by its budget until the next hour"
          : `Runs by itself, one round every ${AGENT3.roundEvery}`,
    vaultS: f(s.vault),
    walletS: f(s.wallet),
    usedS: f(s.used),
    leftS: f(Math.max(0, AGENT3.budget - s.used)),
    leftAfterS: f(Math.max(0, AGENT3.budget - s.used - REFILL_LEAVES)),
    a3cls: chipCls,
    a3text: chipText,
    a1cls: s.frozen ? "frozen" : "",
    a1text: s.frozen ? "Frozen" : "Idle",
    doing: s.doing,
    last: s.last,
    gateCls: s.frozen ? "frz" : s.refused ? "bad" : "",
    gate1: s.frozen ? "Frozen" : `${AGENT3.budget} ADA ${AGENT3.period}`,
    gate2: s.frozen ? "agent spends from vaults fail" : `co-sign above ${AGENT3.cosignAbove} ADA`,
    cCls: [s.cPos, s.cOn && "on", s.cJump && "jump", s.cBad && "bad"].filter(Boolean).join(" "),
    cLabel: s.cLabel,
    fCls: [s.fPos, s.fOn && "on", s.fJump && "jump"].filter(Boolean).join(" "),
    refused: s.refused,
    hasNote: s.note !== "",
    note: s.note,
    noteCls: s.noteCls,
    // Each refill fills 10.14 of the 30: 33.8% of the bar.
    barCls: s.segs >= 2 ? "amber" : "",
    w1: s.segs >= 1 ? "33.8%" : "0%",
    w2: s.segs >= 2 ? "33.8%" : "0%",
    hasH0: s.hashes.length > 0,
    hasH1: s.hashes.length > 1,
    h0: s.hashes[0] ?? NO_HASH,
    h1x: s.hashes[1] ?? NO_HASH,
    t0: stage(0),
    t1: stage(1),
    t2: stage(2),
    t3: stage(3),
    canFreeze: !s.frozen && !s.confirm,
    frozen: s.frozen,
    confirm: s.confirm,
  };
}

function pick(v: Record<string, Value>, path: string): unknown {
  return path.split(".").reduce<unknown>((a, k) => (a == null ? a : (a as Record<string, unknown>)[k]), v);
}

const all = <T extends HTMLElement = HTMLElement>(sel: string) => Array.from(root.querySelectorAll<T>(sel));
// The classes each bound node was written with; data-cls adds to these.
for (const el of all("[data-cls]")) el.dataset.base = el.className;

/** Updates bound nodes in place; only what changed is written, so transitions run. */
function paint(): void {
  const v = values();
  for (const el of all("[data-t]")) {
    const t = String(pick(v, el.dataset.t!));
    if (el.textContent !== t) el.textContent = t;
  }
  for (const el of all("[data-cls]")) {
    const add = el.dataset.cls!.split(" ").map((k) => String(pick(v, k) || ""));
    const c = [el.dataset.base ?? "", ...add].join(" ").trim().replace(/\s+/g, " ");
    if (el.className !== c) el.className = c;
  }
  for (const el of all("[data-if]")) el.style.display = pick(v, el.dataset.if!) ? "contents" : "none";
  for (const el of all<HTMLButtonElement>("[data-dis]")) el.disabled = !!pick(v, el.dataset.dis!);
  for (const el of all<HTMLAnchorElement>("[data-href]")) el.href = String(pick(v, el.dataset.href!));
  for (const el of all("[data-width]")) el.style.width = String(pick(v, el.dataset.width!));
}

root.addEventListener("click", (e) => {
  const el = (e.target as Element).closest<HTMLButtonElement>("[data-on]");
  if (!el || el.disabled) return;
  const fn = values()[el.dataset.on!];
  if (typeof fn === "function") fn();
});

paint();

// The flow: Play lights each step in order, once, left to right (top to
// bottom on a phone); a step's number jumps to it. At rest every step shows.
const list = root.querySelector<HTMLOListElement>("#flow .steps")!;
// Only the flow's own steps: the receipts section draws its steps as .fs too.
const steps = Array.from(list.querySelectorAll<HTMLLIElement>(".fs"));
const payoff = root.querySelector<HTMLElement>("#flow .payoff")!;
const playBtn = root.querySelector<HTMLButtonElement>("[data-flow=play]")!;
const playLabel = root.querySelector<HTMLElement>("[data-flow-label]")!;
let timers: number[] = [];

function show(n: number): void {
  list.classList.add("playing");
  steps.forEach((li, i) => {
    li.classList.toggle("done", i + 1 < n);
    li.classList.toggle("on", i + 1 === n);
  });
  payoff.classList.toggle("on", n > steps.length);
}

function play(): void {
  // Read at each press: the preference can change while the page is open.
  const stepMs = reducedMotion.matches ? 0 : 1600;
  timers.forEach(clearTimeout);
  timers = [];
  playBtn.disabled = true;
  playLabel.textContent = "Playing";
  for (let n = 1; n <= steps.length + 1; n++) timers.push(window.setTimeout(() => show(n), (n - 1) * stepMs));
  timers.push(
    window.setTimeout(() => {
      playBtn.disabled = false;
      playLabel.textContent = "Play again";
    }, steps.length * stepMs + 200),
  );
}

playBtn.addEventListener("click", play);
root.addEventListener("click", (e) => {
  const b = (e.target as Element).closest<HTMLButtonElement>("[data-go]");
  if (!b) return;
  timers.forEach(clearTimeout);
  timers = [];
  playBtn.disabled = false;
  playLabel.textContent = "Play the flow";
  show(Number(b.dataset.go));
});

// Receipts: tabs pick one receipt; Play a purchase lights its three steps and
// then "Check it yourself" with the flow's timing and reduced-motion rule. A
// tab change stops a playing purchase, so a later step never lights on
// another receipt.
const rx = root.querySelector<HTMLElement>("#receipts")!;
const rxTabs = Array.from(rx.querySelectorAll<HTMLButtonElement>("[data-rx-tab]"));
const rxPlay = rx.querySelector<HTMLButtonElement>("[data-rx-play]")!;
const rxPlayLabel = rx.querySelector<HTMLElement>("[data-rx-play-label]")!;
let rxTimers: number[] = [];

const rxPanel = () => rx.querySelector<HTMLElement>("[data-rx-panel]:not([hidden])")!;

function rxClear(label: string): void {
  rxTimers.forEach(clearTimeout);
  rxTimers = [];
  rx.classList.remove("playing");
  for (const el of rx.querySelectorAll(".steps")) el.classList.remove("playing");
  for (const el of rx.querySelectorAll(".fs,.rx-verify")) el.classList.remove("on", "done");
  rxPlay.disabled = false;
  rxPlayLabel.textContent = label;
}

function rxShow(n: number): void {
  const p = rxPanel();
  const items = Array.from(p.querySelectorAll<HTMLLIElement>(".fs"));
  rx.classList.add("playing");
  p.querySelector(".steps")!.classList.add("playing");
  items.forEach((li, i) => {
    li.classList.toggle("done", i + 1 < n);
    li.classList.toggle("on", i + 1 === n);
  });
  p.querySelector(".rx-verify")!.classList.toggle("on", n > items.length);
}

function rxSelect(tab: HTMLButtonElement, focus: boolean): void {
  rxClear("Play a purchase");
  for (const t of rxTabs) {
    const on = t === tab;
    t.classList.toggle("on", on);
    t.setAttribute("aria-selected", String(on));
    t.tabIndex = on ? 0 : -1;
  }
  for (const p of rx.querySelectorAll<HTMLElement>("[data-rx-panel]")) p.hidden = p.dataset.rxPanel !== tab.dataset.rxTab;
  if (focus) tab.focus();
}

rxPlay.addEventListener("click", () => {
  const stepMs = reducedMotion.matches ? 0 : 1600;
  const count = rxPanel().querySelectorAll(".fs").length;
  rxClear("Playing");
  rxPlay.disabled = true;
  for (let n = 1; n <= count + 1; n++) rxTimers.push(window.setTimeout(() => rxShow(n), (n - 1) * stepMs));
  rxTimers.push(
    window.setTimeout(() => {
      rxPlay.disabled = false;
      rxPlayLabel.textContent = "Play again";
    }, count * stepMs + 200),
  );
});
rx.addEventListener("click", (e) => {
  const tab = (e.target as Element).closest<HTMLButtonElement>("[data-rx-tab]");
  if (tab) return rxSelect(tab, false);
  const go = (e.target as Element).closest<HTMLButtonElement>("[data-rx-go]");
  if (!go) return;
  rxClear("Play a purchase");
  rxShow(Number(go.dataset.rxGo));
});
// The tablist pattern: arrows, Home and End move between receipts.
rx.querySelector("[role=tablist]")!.addEventListener("keydown", (e) => {
  const k = (e as KeyboardEvent).key;
  const i = rxTabs.indexOf(document.activeElement as HTMLButtonElement);
  if (i < 0) return;
  const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: rxTabs.length - 1 }[k];
  if (next === undefined) return;
  e.preventDefault();
  rxSelect(rxTabs[(next + rxTabs.length) % rxTabs.length], true);
});
