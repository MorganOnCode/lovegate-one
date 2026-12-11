import "@fontsource-variable/inter";
import "./landing.css";

import { AGENT3, REFILL_LEAVES, type Hash } from "./data";
import { pageHtml } from "./markup";
import { HERO_AT, HERO_DONE, Replay, type DemoState } from "./replay";

type Theme = "light" | "dark";
const THEME_KEY = "devex-theme";
const NO_HASH: Hash = { short: "", full: "", href: "#" };

const root = document.querySelector<HTMLElement>("#landing");
if (!root) throw new Error("landing.html has no #landing");
declare const __OWNER_RELAY__: boolean;
// Only the hosted demo's server runs the live console beside this page.
root.innerHTML = pageHtml(__OWNER_RELAY__);

const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
let heroStep = reduce ? HERO_DONE : 0;
let theme: Theme = savedTheme() ?? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
const replay = new Replay(paint);

// Same key as the hosted console, so a viewer's pick carries between the two pages.
function savedTheme(): Theme | null {
  try {
    const t = localStorage.getItem(THEME_KEY);
    return t === "light" || t === "dark" ? t : null;
  } catch {
    return null;
  }
}

function toggleTheme(): void {
  theme = theme === "dark" ? "light" : "dark";
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    // Storage off: the pick lasts for this visit.
  }
  paint();
}

const CHIPS: Record<DemoState["status"], [string, string]> = {
  live: ["live", "Paying"],
  refill: ["live", "Refilling"],
  wait: ["wait", "Waiting for you"],
  held: ["held", "Limit held"],
  frozen: ["frozen", "Frozen"],
  low: ["wait", "Waiting for refill"],
};

type Value = string | number | boolean | Hash | { label: string; cls: string } | (() => void);

/** Every bound value and action of the page, from the replay's state and the hero step. */
function values(): Record<string, Value> {
  const s = replay.state;
  const h = heroStep;
  const f = (n: number) => n.toFixed(2);
  const stage = (i: number) => ({ label: s.labels[i] ?? "", cls: s.bad === i ? "bad" : i < s.stage ? "done" : i === s.stage ? "now" : "" });
  const [chipCls, chipText] = CHIPS[s.status];
  const signing = s.busy && s.scene === "ask";
  return {
    themeLabel: theme === "dark" ? "Light theme" : "Dark theme",
    toggleTheme,
    // Hero coins: refill (hc), fee (hf) and payment (h1), and their stacked twins on a phone.
    hSeg: h >= 3 ? "on" : "",
    hc: h >= 2 ? "a1 on" : h === 1 ? "a0 on jump" : "a0 jump",
    hf: h >= 5 ? "b2 on" : h === 4 ? "b1 on" : h === 3 ? "b0 on jump" : "b0 jump",
    h1: h >= 7 ? "c1 on" : h === 6 ? "c0 on jump" : "c0 jump",
    nhc: h >= 6 ? "p4" : h >= 4 ? "p4 on" : h >= 2 ? "p3 on" : h === 1 ? "p2 on jump" : "p2 jump",
    nhf: h >= 6 ? "pt" : h >= 4 ? "pt on" : h === 3 ? "p3 on jump" : "p3 jump",
    nh1: h >= 8 ? "p5" : h === 7 ? "p5 on" : h === 6 ? "p4 on jump" : "p4 jump",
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
const page = root;
// The classes each bound node was written with; data-cls adds to these.
for (const el of all("[data-cls]")) el.dataset.base = el.className;

/** Updates bound nodes in place; only what changed is written, so transitions run. */
function paint(): void {
  const v = values();
  page.classList.toggle("dark", theme === "dark");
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

// The hero plays once on load and leaves its three coins parked.
if (!reduce) HERO_AT.forEach((at, i) => setTimeout(() => ((heroStep = i + 1), paint()), at));
