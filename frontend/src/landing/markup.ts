import {
  AGENT1,
  AGENT3,
  ATTACKS,
  AUDIT,
  BUILT_WITH,
  DOCS,
  DOES,
  DOES_NOT,
  FREEZE_SECONDS,
  LOG,
  MCP_TOOLS,
  PROBLEMS,
  READ_AT,
  PAYMENT,
  RECEIPTS,
  RECEIPTS_READ_AT,
  REFILL,
  REFILL_LEAVES,
  LADDER,
  REPO,
  SELLER,
  SITE,
  TALLY,
  TXS,
  WALLETS,
  type Addr,
  type Hash,
  type Receipt,
} from "./data";

// The page's markup, written once at load. Nodes that change carry data-t
// (text), data-cls (classes added to the written ones), data-if (shown or
// not), data-dis (disabled), data-href and data-width, which paint() in
// main.ts updates in place. The coins and the budget bar move by CSS
// transitions between states of the same elements, so nothing here is
// written again after load.

const f2 = (n: number) => n.toFixed(2);
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const ext = `target="_blank" rel="noopener"`;

function hashLink(h: Hash): string {
  return `<a class="hash" href="${h.href}" ${ext}><span>${h.short}</span><span class="tip"><span class="mono">${h.full}</span><b>Open on preprod.cardanoscan.io</b></span></a>`;
}

/** A hash link whose values change with the demo: bound to h0 or h1x in the view. */
function boundHash(key: string): string {
  return `<a class="hash r" href="#" data-href="${key}.href" ${ext}><span><span data-t="${key}.short"></span></span><span class="tip"><span class="mono"><span data-t="${key}.full"></span></span><b>Open on preprod.cardanoscan.io</b></span></a>`;
}

const ICONS: Record<(typeof PROBLEMS)[number]["icon"], string> = {
  lock: `<rect x="5" y="11" width="14" height="10" rx="2"></rect><path d="M8 11V7a4 4 0 0 1 8 0v4"></path>`,
  bolt: `<path d="M13 2 4 14h7l-1 8 9-12h-7z"></path>`,
  bank: `<path d="M3 21h18M5 21V8l7-5 7 5v13M9 21v-6h6v6"></path>`,
};

const dot = `<span aria-hidden="true" style="width: 8px; height: 8px; border-radius: 50%; background: var(--ok); flex: none"></span>`;

function header(): string {
  return `<header class="top">
<div class="wrap" style="display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 12px; padding-top: 10px; padding-bottom: 10px">
<div style="display: flex; align-items: center; gap: 8px">
<span style="display: flex; align-items: center; gap: 8px"><svg aria-hidden="true" width="26" height="26" viewBox="0 0 40 40" style="flex: none; display: block"><rect width="40" height="40" rx="10" fill="#2447F9"></rect><g transform="translate(8 8) scale(0.75)"><path d="M8 25V14a8 8 0 0 1 16 0v11M8 25h16" fill="none" stroke="#FFFFFF" stroke-width="2.4" stroke-linecap="round"></path><path d="M16 21.2c-2.9-2-4.4-3.6-4.4-5.3 0-1.3 1-2.3 2.2-2.3.9 0 1.7.5 2.2 1.3.5-.8 1.3-1.3 2.2-1.3 1.2 0 2.2 1 2.2 2.3 0 1.7-1.5 3.3-4.4 5.3z" fill="#FF9DB5"></path></g></svg><span style="font-size: 16px; font-weight: 700; letter-spacing: -0.01em; white-space: nowrap">LG1 <span class="brand-by" style="font-size: 12px; font-weight: 600; letter-spacing: 0; color: var(--muted)">by Lovegate</span></span></span>
<span class="chip held">Preprod test network</span>
</div>
<nav class="nav" aria-label="Sections">
<a href="#flow">How it works</a>
<a href="#receipts">Receipts</a>
<a href="#demo">Demo</a>
<a href="#security">Security</a>
<a href="#live">Live on preprod</a>
<a href="#earns">How it earns</a>
<a href="#mcp">MCP tools</a>
</nav>
<div style="display: flex; flex-wrap: wrap; gap: 8px"><a class="btn" href="${SITE}" ${ext}>lovegate.one ↗</a><a class="btn" href="${REPO}" ${ext}>Repository ↗</a></div>
</div>
</header>`;
}

// The mascots, cut one by one from a single piece of artwork, keep their
// places in it: x, y and width are in the artwork's own pixels inside the
// frame FRAME (left, top, width, height), so the ring reads as it was drawn.
// d is the length of each one's float loop in seconds; unequal lengths keep
// them out of step.
const FRAME = { x: 70, y: 100, w: 890, h: 820 };
const ART = import.meta.glob<string>("./mascots/*.png", { eager: true, query: "?url", import: "default" });
const MASCOTS: { k: string; x: number; y: number; w: number; d: number; big?: boolean }[] = [
  { k: "blob", x: 357, y: 164, w: 117, d: 7.2 },
  { k: "disco", x: 530, y: 129, w: 136, d: 8.4 },
  { k: "pod", x: 682, y: 220, w: 176, d: 6.6 },
  { k: "retro", x: 170, y: 222, w: 165, d: 7.8 },
  { k: "astro", x: 95, y: 435, w: 150, d: 6.9 },
  { k: "fluffy", x: 752, y: 410, w: 185, d: 8.8 },
  { k: "globe", x: 150, y: 625, w: 139, d: 7.5 },
  { k: "scope", x: 700, y: 630, w: 165, d: 6.4 },
  { k: "boxbot", x: 275, y: 725, w: 141, d: 8.1 },
  { k: "coral", x: 425, y: 801, w: 145, d: 7.0 },
  { k: "rocket", x: 588, y: 735, w: 140, d: 7.7 },
  { k: "core", x: 305, y: 395, w: 420, d: 9.5, big: true },
  { k: "orb-pink", x: 574, y: 338, w: 48, d: 5.2 },
  { k: "orb-blue", x: 335, y: 371, w: 47, d: 5.8 },
  { k: "star", x: 462, y: 285, w: 50, d: 4.9 },
  { k: "moon", x: 600, y: 640, w: 55, d: 6.1 },
  { k: "spiky", x: 92, y: 333, w: 48, d: 5.5 },
  { k: "orb-coral", x: 344, y: 668, w: 43, d: 5.0 },
  { k: "disco-mini", x: 870, y: 345, w: 50, d: 5.6 },
  { k: "orb-navy", x: 746, y: 787, w: 47, d: 6.3 },
];

function crew(): string {
  const pct = (v: number, of: number) => `${((v / of) * 100).toFixed(3)}%`;
  const imgs = MASCOTS.map((m, i) => {
    const src = ART[`./mascots/${m.k}.png`];
    const style = `left: ${pct(m.x - FRAME.x, FRAME.w)}; top: ${pct(m.y - FRAME.y, FRAME.h)}; width: ${pct(m.w, FRAME.w)}; --d: ${m.d}s; --dl: -${((i * 1.37) % m.d).toFixed(2)}s`;
    return `<img class="m${m.big ? " big" : ""}" src="${src}" alt="" style="${style}" draggable="false">`;
  }).join("\n");
  return `<div class="crew" role="img" aria-label="Friendly robot mascots float in a ring around a large round robot: the AI agents a vault can serve">
<span class="halo" aria-hidden="true"></span>
<svg class="ring" viewBox="${FRAME.x} ${FRAME.y} ${FRAME.w} ${FRAME.h}" aria-hidden="true"><circle cx="510" cy="522" r="327"></circle></svg>
${imgs}
</div>`;
}

function hero(): string {
  return `<section class="hero">
<div class="wrap hero-grid">
<div class="hero-copy">
<span class="pill">Cardano preprod test network · agent vaults</span>
<h1>Give your agent a key. <span class="glow">Keep the treasury.</span></h1>
<p class="lead">Each AI agent gets a vault on Cardano with a budget, an approval limit and an off switch that the chain enforces, so a stolen agent key can take only so much.</p>
<div class="cta">
<a class="btn pri" href="#flow">See how it works ↓</a>
<a class="btn" href="${TXS.agent3Created.href}" ${ext}>See it on chain ↗</a>
</div>
<ul class="facts">
<li>${dot}Deployed on Cardano preprod</li>
<li>${dot}3 agents</li>
<li>${dot}Every recorded transaction links to the explorer</li>
</ul>
</div>
${crew()}
</div>
</section>`;
}

const ACTOR = { you: "You, the owner", agent: "The agent", chain: "The chain" } as const;
const STEPS: { actor: keyof typeof ACTOR; title: string; text: string; fig: string; unit: string; proof: Hash[]; proofLabel: string }[] = [
  {
    actor: "you",
    title: "Fund the vault",
    text: `You put test ADA in agent-3's vault and set its rules: at most ${AGENT3.budget} ADA ${AGENT3.period}, and your co-sign on any refill that takes more than ${AGENT3.cosignAbove} ADA from the vault, fee included.`,
    fig: AGENT3.vault.toFixed(2),
    unit: "test ADA in agent-3's vault",
    proof: [TXS.agent3Created],
    proofLabel: "Vault created",
  },
  {
    actor: "agent",
    title: "Pay per call",
    text: `The agent pays a data seller, a stand-in this project runs, ${PAYMENT.price} ADA a call from its own wallet, a small float outside the vault. It runs by itself, one round every ${AGENT3.roundEvery}.`,
    fig: String(PAYMENT.price),
    unit: "test ADA a call",
    proof: [TXS.payment],
    proofLabel: "A payment",
  },
  {
    actor: "chain",
    title: "Check every refill",
    text: `When its wallet runs low, the agent asks the vault for more. The chain lets a refill through only with a valid key, inside this hour's ${AGENT3.budget} ADA, with the protocol fee paid.`,
    fig: String(AGENT3.budget),
    unit: `ADA ${AGENT3.period}, fee included`,
    proof: [LOG[0].hashes[0]],
    proofLabel: "A refill, earlier run",
  },
  {
    actor: "you",
    title: "Co-sign big refills",
    text: `A refill that takes more than ${AGENT3.cosignAbove} ADA from the vault, fee included, waits up to ${REFILL.answerSeconds / 60} minutes for your signature. Approve, and it lands if it passes every other check; decline, and nothing moves.`,
    fig: `${AGENT3.cosignAbove}`,
    unit: "ADA co-sign limit",
    proof: [TXS.cosigned],
    proofLabel: "A co-signed refill",
  },
  {
    actor: "you",
    title: "Stop it any time",
    text: "Freeze all agents and none can spend from its vault; what is already in an agent's wallet stays with it. You can still close a vault, and everything in it comes back to you.",
    fig: String(FREEZE_SECONDS),
    unit: "seconds to freeze, earlier run",
    proof: [TXS.freezePropose, TXS.freezeApply],
    proofLabel: "agent-3: propose, apply",
  },
];

function flow(): string {
  const items = STEPS.map(
    (s, i) => `<li class="fs">
<div class="rail"><button type="button" class="no" data-go="${i + 1}" aria-label="Jump to step ${i + 1}, ${esc(s.title)}">${i + 1}</button><span class="ln2" aria-hidden="true"><span></span></span></div>
<div class="fc">
<span class="actor ${s.actor}">${ACTOR[s.actor]}</span>
<h3><span class="sr">Step ${i + 1}: </span>${esc(s.title)}</h3>
<p class="tx">${esc(s.text)}</p>
<p class="fig">${s.fig} <small>${esc(s.unit)}</small></p>
<div class="pf"><span>${esc(s.proofLabel)}</span>${s.proof.map(hashLink).join("")}</div>
</div>
</li>`,
  ).join("\n");
  return `<section id="flow" class="sec flow">
<div class="wrap">
<div class="flow-head">
<div>
<p class="eyebrow">How it works</p>
<h2 class="h2 xl">From your treasury to a paid call, in five steps</h2>
<p class="lede">Each step says who acts and what happens, with agent-3's real numbers and a preprod transaction you can open.</p>
</div>
<button type="button" class="btn pri play" data-flow="play"><span aria-hidden="true">▶</span> <span data-flow-label>Play the flow</span></button>
</div>
<ol class="steps">
${items}
</ol>
<div class="payoff">
<p class="pk">The result</p>
<p class="pv">${AGENT3.wallet.toFixed(2)} <small>test ADA</small> + ${AGENT3.budget} <small>test ADA ${AGENT3.period}</small></p>
<p class="pt">The most a stolen agent-3 key can take: its ${AGENT3.wallet.toFixed(2)} test ADA wallet plus ${AGENT3.budget} test ADA ${AGENT3.period}, until you freeze it. On preprod the freeze took ${FREEZE_SECONDS} seconds. Read on ${READ_AT}.</p>
</div>
</div>
</section>`;
}

function addrLink(a: Addr, label = a.short): string {
  return `<a class="hash" href="${a.href}" ${ext}><span>${esc(label)}</span><span class="tip"><span class="mono">${a.full}</span><b>Open on preprod.cardanoscan.io</b></span></a>`;
}

/** One receipt step, drawn with the five-step flow's own markup; its number jumps to it. */
function receiptStep(n: number, actor: string, actorLabel: string, title: string, body: string, bad = false): string {
  return `<li class="fs${bad ? " bad" : ""}" data-rx-step="${n}">
<div class="rail"><button type="button" class="no" data-rx-go="${n}" aria-label="Jump to step ${n}, ${esc(title)}">${n}</button><span class="ln2" aria-hidden="true"><span></span></span></div>
<div class="fc">
<span class="actor ${actor}">${esc(actorLabel)}</span>
<h3><span class="sr">Step ${n}: </span>${esc(title)}</h3>
${body}
</div>
</li>`;
}

function receiptPanel(r: Receipt, i: number): string {
  const status = r.answered ? `<span class="chip held">Answered</span>` : `<span class="chip frozen">Paid, no answer</span>`;
  const steps = [
    receiptStep(
      1,
      "agent",
      ACTOR.agent,
      "Asked for a quote",
      `<p class="tx">The seller answered <b>HTTP 402</b> with its price and address: ${PAYMENT.price} test ADA to the demo seller.</p>
<div class="pf"><span>Seller</span>${addrLink(SELLER)}</div>`,
    ),
    receiptStep(
      2,
      "chain",
      ACTOR.chain,
      "Paid the seller",
      `<p class="fig">${f2(PAYMENT.price)} <small>test ADA, plus a ${f2(r.networkFee)} ADA network fee</small></p>
<div class="pf"><span>Payment from ${esc(r.agent)}'s wallet</span>${hashLink(r.pay)}</div>`,
    ),
    receiptStep(
      3,
      "seller",
      "The seller, a stand-in",
      r.answered ? "Got its answer" : "Got nothing",
      `<pre class="rx-code"><span class="rx-code-k ${r.answered ? "ok" : "bad"}">HTTP ${esc(r.code)}</span>${esc(r.body)}</pre>
<p class="msg ${r.answered ? "warn" : "bad"}">${esc(r.note)}</p>
<p class="rx-src">${esc(r.source)}</p>`,
      !r.answered,
    ),
  ];
  return `<div class="rx-panel" role="tabpanel" id="rx-p-${r.id}" aria-labelledby="rx-t-${r.id}" data-rx-panel="${r.id}"${i === 0 ? "" : " hidden"}>
<div class="rx-meta"><span>${esc(r.agent)} · ${esc(r.when)}</span>${status}</div>
<ol class="steps rx-steps">
${steps.join("\n")}
</ol>
<div class="payoff rx-verify">
<p class="pk">Check it yourself</p>
<ol>
<li><b>Open the payment</b><span>One output of exactly ${f2(PAYMENT.price)} ADA goes to the seller.</span>${hashLink(r.pay)}</li>
<li><b>Check who paid</b><span>The sender is the agent's own wallet, which its vault refills.</span>${addrLink(WALLETS[r.agent], `${r.agent}'s wallet`)}</li>
<li><b>Read the answer</b><span>Step 3 comes from this project's logs. An HTTP answer is not on chain.</span></li>
<li><b>See every payment</b><span>All ${TALLY[0].fig}, from agent-1 and agent-3 only.</span>${addrLink(SELLER, "The seller's address")}</li>
</ol>
</div>
</div>`;
}

function receipts(): string {
  const tally = TALLY.map((t) => `<div class="rx-c${t.none ? " none" : ""}"><dt>${esc(t.unit)}</dt><dd>${esc(t.fig)}</dd><p>${esc(t.sub)}</p></div>`).join("\n");
  const tabs = RECEIPTS.map(
    (r, i) =>
      `<button type="button" role="tab" class="jb${i === 0 ? " on" : ""}" id="rx-t-${r.id}" aria-controls="rx-p-${r.id}" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}" data-rx-tab="${r.id}">${esc(r.tab)}</button>`,
  ).join("\n");
  const ladder = LADDER.map(
    (l) => `<li class="lg rx-l"><span class="rx-lc"><span class="chip${l.cls ? ` ${l.cls}` : ""}">${esc(l.chip)}</span></span><b class="rx-lt">${esc(l.title)}</b><span class="tx">${esc(l.text)}</span></li>`,
  ).join("\n");
  return `<section id="receipts" class="sec flow rx">
<div class="wrap">
<div class="flow-head">
<div>
<p class="eyebrow">Receipts</p>
<h2 class="h2 xl">What agents have paid for so far</h2>
<p class="lede">Every payment here is a preprod transaction you can open. All of it is this project's own demo, in test ADA: no outside customer has used the vault yet.</p>
</div>
<button type="button" class="btn pri play" data-rx-play><span aria-hidden="true">▶</span> <span data-rx-play-label>Play a purchase</span></button>
</div>
<dl class="card rx-tally">
${tally}
</dl>
<div class="rx-tabs" role="tablist" aria-label="Receipts">
${tabs}
</div>
${RECEIPTS.map(receiptPanel).join("\n")}
<div class="card rx-ladder">
<h3>Who has used it so far</h3>
<ul>
${ladder}
</ul>
</div>
<p class="rx-foot">Read from the chain on ${RECEIPTS_READ_AT}. The demo seller is a stand-in for a paid API, run by this project; it makes up the prices it returns.</p>
</div>
</section>`;
}

function problem(): string {
  const cards = PROBLEMS.map(
    (p) => `<div class="card" style="padding: 16px 20px; display: flex; flex-direction: column; gap: 6px">
<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${ICONS[p.icon]}</svg>
<h3 style="font-size: 16px; font-weight: 650">${esc(p.title)}</h3>
<p style="font-size: 14px; color: var(--muted)">${esc(p.text)}</p>
</div>`,
  ).join("\n");
  return `<section class="sec">
<div class="wrap">
<h2 class="h2">The problem: how AI agents pay today</h2>
<div style="margin-top: 16px; display: grid; grid-template-columns: repeat(auto-fit, minmax(min(230px, 100%), 1fr)); gap: 12px">
${cards}
<figure class="panel" style="margin: 0; padding: 16px 20px; display: flex; flex-direction: column; justify-content: center; gap: 8px">
<blockquote style="margin: 0; font-size: 16px; line-height: 1.4; font-weight: 650">“${esc(AUDIT.quote)}”</blockquote>
<figcaption style="font-size: 12px; color: var(--muted)"><a href="${AUDIT.href}" ${ext}>${esc(AUDIT.title)}</a>, ${esc(AUDIT.where)}</figcaption>
</figure>
</div>
</div>
</section>`;
}

function demo(live: boolean): string {
  return `<section id="demo" class="sec">
<div class="wrap">
<div style="display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px">
<h2 class="h2">Interactive replay: agent-3 on preprod</h2>
<div style="display: flex; flex-wrap: wrap; align-items: center; gap: 8px">
<span style="font-size: 13px; font-weight: 600; color: var(--muted)">Jump to</span>
<button type="button" class="jb" data-cls="jPay" data-on="jumpPay">A payment</button>
<button type="button" class="jb" data-cls="jAsk" data-on="jumpAsk">Waiting for approval</button>
<button type="button" class="jb" data-cls="jHeld" data-on="jumpHeld">Budget runs out</button>
<button type="button" class="jb" data-cls="jFreeze" data-on="jumpFreeze">Freeze all agents</button>
<button type="button" class="jb" style="border-color: transparent; color: var(--muted)" data-on="reset">Reset</button>
</div>
</div>
<p style="margin-top: 8px; font-size: 14px; color: var(--muted); max-width: 900px">A replay of recorded preprod runs: nothing here signs or sends a transaction. Each hash opens the recorded one; Add 50 test ADA and the budget running out are illustrations, with no hash.${live ? ` To press buttons that really sign on preprod, open the <a href="/live">live console</a>.` : ""}</p>
<div style="margin-top: 16px; display: flex; flex-direction: column; gap: 12px">
<div data-if="waiting" style="display: none">
<div role="status" style="display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; padding: 12px 16px; border: 1px solid var(--warn-line); background: var(--warn-soft); color: var(--warn); border-radius: 10px">
<p style="flex: 1 1 260px; font-size: 14px; font-weight: 600">Waiting on you: agent-3 asks for a ${REFILL.amount} ADA refill, over your ${AGENT3.cosignAbove} ADA approval limit.</p>
<span style="font-size: 14px; font-weight: 700; white-space: nowrap">expires in <span data-t="mmss"></span></span>
</div>
</div>
<div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(min(260px, 100%), 1fr)); gap: 12px">
<div class="card step" data-cls="s1">
<div class="k"><span class="sn">01</span>You fund<span class="chip held" style="margin-left: auto">Funded</span></div>
<p style="font-size: 14px; color: var(--muted)">agent-3's vault. Only you can take it all back.</p>
<p style="margin-top: auto; font-size: 28px; line-height: 1.2; font-weight: 650; letter-spacing: -0.015em"><span data-t="vaultS"></span> <span style="font-size: 14px; font-weight: 500; letter-spacing: 0; color: var(--muted)">test ADA</span></p>
<div><button type="button" class="btn" data-on="fund" data-dis="fundOff">Add 50 test ADA</button></div>
</div>
<div class="card step" data-cls="s2">
<div class="k"><span class="sn">02</span>The agent spends<span class="chip" data-cls="s2chipCls" style="margin-left: auto"><span data-t="s2chip"></span></span></div>
<p style="font-size: 14px; color: var(--muted)">Inside its limits: ${PAYMENT.price} ADA per call, refills from the vault up to ${AGENT3.budget} ADA ${AGENT3.period}.</p>
<p style="margin-top: auto; font-size: 14px; font-weight: 600"><span data-t="s2line"></span></p>
<div><button type="button" class="btn pri" data-on="playPay" data-dis="payOff">Play a payment</button></div>
</div>
<div class="card step" data-cls="s3">
<div class="k"><span class="sn">03</span>You approve<span class="chip" data-cls="s3chipCls" style="margin-left: auto"><span data-t="s3chip"></span></span></div>
<p style="font-size: 14px; color: var(--muted)">A refill that takes more than ${AGENT3.cosignAbove} ADA from the vault, fee included, needs your signature. The agent spends nothing until you answer.</p>
<div data-if="waiting" style="display: none">
<dl class="req">
<div><dt>Refill</dt><dd>${REFILL.amount} ADA to agent-3's wallet</dd></div>
<div><dt>Protocol fee</dt><dd>${f2(REFILL.fee)} ADA</dd></div>
<div><dt>Leaves the vault</dt><dd>${f2(REFILL_LEAVES)} ADA</dd></div>
<div><dt>Budget left after</dt><dd><span data-t="leftAfterS"></span> ADA</dd></div>
</dl>
<div style="display: flex; flex-wrap: wrap; gap: 8px"><button type="button" class="btn pri" data-on="approve">Approve and sign</button><button type="button" class="btn" data-on="decline">Decline</button></div>
</div>
<div data-if="notWaiting" style="display: none">
<div style="margin-top: auto"><button type="button" class="btn" data-on="ask" data-dis="askOff">Show a ${REFILL.amount} ADA request</button></div>
</div>
</div>
</div>
<div class="panel" style="padding: 16px; display: flex; flex-direction: column; gap: 16px">
<div style="display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px">
<span style="font-size: 16px; font-weight: 650">agent-3</span>
<span class="chip" data-cls="a3cls"><span data-t="a3text"></span></span>
<span style="flex: 1 1 240px; font-size: 14px; color: var(--muted)">Doing now: <span style="color: var(--fg); font-weight: 600"><span data-t="doing"></span></span></span>
</div>
<div class="mf">
<span class="ln l1"></span>
<span class="ln l2"></span>
<span class="ln l3"></span>
<span class="ln l4"></span>
<span class="ln lf"></span>
<div class="nd n1"><span class="nl">You</span><span class="nv">Owner</span><span class="ns">funds and approves</span></div>
<div class="nd n2"><span class="nl">agent-3's vault</span><span class="nv"><span data-t="vaultS"></span> <small>ADA</small></span><span class="ns">test ADA, yours to take back</span></div>
<div class="nd n3 gate" data-cls="gateCls"><span class="nl">Limits gate</span><span class="ng"><span data-t="gate1"></span></span><span class="ng"><span data-t="gate2"></span></span></div>
<div class="nd n4"><span class="nl">agent-3's wallet</span><span class="nv"><span data-t="walletS"></span> <small>ADA</small></span><span class="ns">test ADA, pays from here</span></div>
<div class="nd n5"><span class="nl">Data seller</span><span class="nv">${PAYMENT.price} <small>ADA</small></span><span class="ns">test ADA per call</span></div>
<div class="nd nt"><span class="nl">Protocol treasury</span><span class="ng">${f2(REFILL.fee)} ADA fee per refill</span></div>
<span class="cn" data-cls="cCls" aria-hidden="true"><span data-t="cLabel"></span></span>
<span class="cn fee" data-cls="fCls" aria-hidden="true">${f2(REFILL.fee)}</span>
</div>
</div>
<div data-if="refused" style="display: none">
<p role="status" class="msg bad"><b>Refused by the vault's rules: over this hour's budget.</b> A ${REFILL.amount} ADA refill takes ${f2(REFILL_LEAVES)} ADA with its fee, and only <span data-t="leftS"></span> ADA is left. Your signature cannot lift the budget. The rules refuse it when it is built, so nothing is signed or sent. Illustration: no hash.</p>
</div>
<div data-if="hasNote" style="display: none">
<p role="status" class="msg" data-cls="noteCls"><span data-t="note"></span></p>
</div>
<div class="card" style="padding: 16px 20px; display: flex; flex-direction: column; gap: 12px">
<div style="display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: 4px 16px">
<span style="font-size: 14px; font-weight: 600">Budget this hour: <span data-t="usedS"></span> of ${AGENT3.budget} ADA used, fee included</span>
<span style="font-size: 20px; line-height: 1.3; font-weight: 650"><span data-t="leftS"></span> <span style="font-size: 14px; font-weight: 500; color: var(--muted)">ADA left</span></span>
</div>
<div class="bar" data-cls="barCls"><span class="sg" data-width="w1"></span><span class="sg" data-width="w2"></span></div>
<div style="display: flex; flex-wrap: wrap; align-items: center; gap: 12px 24px; padding-top: 12px; border-top: 1px solid var(--line)">
<span style="font-size: 14px; font-weight: 600">Transaction track</span>
<div class="trk" style="flex: 1 1 300px">
${[0, 1, 2, 3].map((i) => `<div class="st" data-cls="t${i}.cls"><span class="tb"></span><span><span data-t="t${i}.label"></span></span></div>`).join("\n")}
</div>
<span style="display: flex; flex-wrap: wrap; gap: 8px; min-height: 28px">
<div data-if="hasH0" style="display: none">${boundHash("h0")}</div>
<div data-if="hasH1" style="display: none">${boundHash("h1x")}</div>
</span>
</div>
</div>
<div style="display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px">
<p style="flex: 1 1 280px; font-size: 12px; color: var(--muted)">Balances move by each recorded transaction's own amounts, network fees included.</p>
<div data-if="canFreeze" style="display: none"><button type="button" class="btn stop" data-on="askFreeze" data-dis="busy">Freeze all agents</button></div>
<div data-if="frozen" style="display: none"><button type="button" class="btn" data-on="unfreeze" data-dis="busy">Unfreeze all agents</button></div>
</div>
<div data-if="confirm" style="display: none">
<div role="group" aria-label="Confirm freeze" style="padding: 16px; border: 1px solid var(--danger); border-radius: 10px; background: var(--danger-soft)">
<p style="font-size: 14px; font-weight: 650; color: var(--danger)">Freeze all agents?</p>
<p style="font-size: 14px; margin-top: 4px">It takes two transactions: propose, then apply. In an earlier preprod run the freeze applied ${FREEZE_SECONDS} seconds after the command. Each agent's next spend from its vault then fails. You can still close a vault, and money already in an agent's wallet stays spendable.<span data-if="waiting" style="display: none"> The waiting refill request could no longer be signed.</span></p>
<div style="display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px"><button type="button" class="btn stop" style="background: var(--surface)" data-on="doFreeze" data-dis="busy">Freeze all agents</button><button type="button" class="btn quiet" data-on="cancelFreeze">Cancel</button></div>
</div>
</div>
</div>
</div>
</section>`;
}

const fact = (label: string) => `<span style="color: var(--fg); font-weight: 600">${label}</span>`;

function agents(): string {
  return `<section class="sec">
<div class="wrap">
<h2 class="h2">Your agents</h2>
<div style="margin-top: 16px; display: grid; grid-template-columns: repeat(auto-fit, minmax(min(300px, 100%), 1fr)); gap: 12px">
<div class="card" style="padding: 16px 20px; display: flex; flex-direction: column; gap: 8px">
<div style="display: flex; align-items: center; justify-content: space-between; gap: 8px"><h3 style="font-size: 16px; font-weight: 650">agent-3</h3><span class="chip" data-cls="a3cls"><span data-t="a3text"></span></span></div>
<p style="font-size: 14px">Research agent: ${AGENT3.budget} ADA ${AGENT3.period}, co-sign above ${AGENT3.cosignAbove} ADA, key expires ${AGENT3.expires}.</p>
<div style="margin-top: auto; padding-top: 8px; border-top: 1px solid var(--line); display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--muted)">
<p>${fact("Doing now:")} <span data-t="doing"></span></p>
<p>${fact("Last action:")} <span data-t="last"></span></p>
<p>${fact("Loss limit:")} ${AGENT3.wallet.toFixed(2)} test ADA + ${AGENT3.budget} ${AGENT3.period}, until frozen · ${fact("Vault:")} <span data-t="vaultS"></span> test ADA</p>
</div>
</div>
<div class="card" style="padding: 16px 20px; display: flex; flex-direction: column; gap: 8px">
<div style="display: flex; align-items: center; justify-content: space-between; gap: 8px"><h3 style="font-size: 16px; font-weight: 650">agent-1</h3><span class="chip" data-cls="a1cls"><span data-t="a1text"></span></span></div>
<p style="font-size: 14px">Daily-budget agent: ${AGENT1.limits}.</p>
<div style="margin-top: auto; padding-top: 8px; border-top: 1px solid var(--line); display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--muted)">
<p>${fact("Doing now:")} nothing; a vesting drip feeds its vault, ${AGENT1.drip}</p>
<p>${fact("Last action:")} ${AGENT1.lastAction}</p>
<p>${fact("Loss limit:")} ${AGENT1.lossLimit} test ADA · ${fact("Vault:")} ${AGENT1.vault} test ADA</p>
</div>
</div>
<div class="card" style="padding: 16px 20px; display: flex; flex-direction: column; gap: 8px">
<div style="display: flex; align-items: center; justify-content: space-between; gap: 8px"><h3 style="font-size: 16px; font-weight: 650">agent-2</h3><span class="chip">Closed</span></div>
<p style="font-size: 14px">Closed by its owner. Its vault's funds went back to the owner.</p>
<div style="margin-top: auto; padding-top: 8px; border-top: 1px solid var(--line); display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--muted)">
<p>${fact("Doing now:")} nothing; the vault is closed</p>
<p style="display: flex; flex-wrap: wrap; align-items: center; gap: 6px">${fact("Last action:")} the owner closed the vault ${hashLink(TXS.agent2Closed)}</p>
<p>${fact("Vault:")} 0 test ADA</p>
</div>
</div>
</div>
</div>
</section>`;
}

function how(): string {
  return `<section id="how" class="sec">
<div class="wrap">
<h2 class="h2">Under the hood: rules on chain, tools off chain</h2>
<p style="margin-top: 4px; font-size: 14px; color: var(--muted); max-width: 760px">The vault is the unmodified ContractsLibrary smart wallet. Every agent spend from the vault must pass four checks; the console, the CLI and the MCP server only build and sign transactions.</p>
<div class="arch" style="margin-top: 16px">
<div class="col" style="flex: 0 0 auto; min-width: 160px">
<p class="eyebrow">Who holds a key</p>
<span class="pl">Owner<small>admin key</small></span>
<span class="pl">AI agent<small>its own key per vault</small></span>
<span class="pl">Protocol<small>fee Settings key</small></span>
</div>
<span class="chev" aria-hidden="true"></span>
<div class="col" style="flex: 0 0 auto; min-width: 150px">
<p class="eyebrow">Off-chain tools</p>
<span class="pl">Treasury console</span>
<span class="pl">CLI</span>
<span class="pl">MCP server</span>
</div>
<span class="chev" aria-hidden="true"></span>
<div class="col" style="flex: 1 1 300px; min-width: 0; border-color: var(--accent)">
<p class="eyebrow">Vault on Cardano preprod: four checks on every agent spend from the vault</p>
<span class="pl" style="background: var(--accent-soft); border-color: transparent"><code>agent_rule</code> <b style="font-size: 12px; color: var(--accent-ink)">this project</b><small style="color: var(--fg)">key and expiry · budget per period · co-sign above an amount · protocol fee</small></span>
<span class="pl" style="overflow-wrap: anywhere"><code>full_recipient_allow_list</code><small>float, treasury, approved sellers only</small></span>
<span class="pl"><code>fee_cap</code><small>network fee at most 3 ADA</small></span>
<span class="pl">M-of-N floor<small>read from the fleet Settings: the freeze switch</small></span>
</div>
<span class="chev" aria-hidden="true"></span>
<div class="col" style="flex: 0 0 auto; min-width: 150px">
<p class="eyebrow">Money can go to</p>
<span class="pl">Agent float<small>then sellers, ${PAYMENT.price} ADA a call</small></span>
<span class="pl">Protocol treasury<small>${f2(REFILL.fee)} ADA fee per refill</small></span>
<span class="pl">Back to the owner<small>close, no protocol fee</small></span>
</div>
</div>
<p style="margin-top: 12px; font-size: 12px; color: var(--muted); max-width: 900px">Fleet Settings hold the agent keys and the freeze switch. Protocol fee Settings hold 0.5%, a 1 ADA floor and a 24-hour delay. An optional <code>drip_forwarder</code> with the library's linear vesting feeds a vault on a schedule. The agent float is a small hot balance outside the vault's checks.</p>
</div>
</section>`;
}

function security(): string {
  const rows = Math.max(DOES.length, DOES_NOT.length);
  const tr = Array.from({ length: rows }, (_, i) => `<tr><td>${DOES[i] ? esc(DOES[i]) : ""}</td><td>${DOES_NOT[i] ? esc(DOES_NOT[i]) : ""}</td></tr>`).join("\n");
  return `<section id="security" class="sec">
<div class="wrap">
<h2 class="h2">Security, stated plainly</h2>
<div style="margin-top: 16px">
<table class="tbl">
<thead>
<tr><th scope="col" style="width: 50%; color: var(--ok)">IT DOES</th><th scope="col" style="width: 50%; color: var(--danger)">IT DOES NOT</th></tr>
</thead>
<tbody>
${tr}
</tbody>
</table>
</div>
<div class="panel" style="margin-top: 12px; padding: 12px 20px; display: flex; flex-wrap: wrap; align-items: center; gap: 8px">
<span style="font-size: 14px; font-weight: 600; margin-right: 4px">Attacks the devnet suite sends to a node; each must fail:</span>
${ATTACKS.map((a) => `<span class="tag">${esc(a)}</span>`).join("\n")}
</div>
</div>
</section>`;
}

function log(): string {
  const rows = LOG.map((r) => `<li class="lg"><span class="hs">${r.hashes.map(hashLink).join("")}</span><span class="tx">${esc(r.text)}</span></li>`).join("\n");
  return `<section id="live" class="sec">
<div class="wrap">
<h2 class="h2">Live on preprod: every step is a transaction you can open</h2>
<ul class="card" style="margin-top: 16px; padding: 4px 20px">
${rows}
</ul>
<p style="margin-top: 8px; font-size: 12px; color: var(--muted)">All amounts are test ADA on the Cardano preprod test network.</p>
</div>
</section>`;
}

function earns(): string {
  return `<section id="earns" class="sec">
<div class="wrap">
<h2 class="h2">How it earns, and tools for AI agents</h2>
<div style="margin-top: 16px; display: grid; grid-template-columns: repeat(auto-fit, minmax(min(300px, 100%), 1fr)); gap: 12px">
<div class="card" style="padding: 16px 20px; display: flex; flex-direction: column; gap: 6px">
<div style="display: flex; align-items: center; justify-content: space-between; gap: 8px"><h3 style="font-size: 16px; font-weight: 650">Protocol fee</h3><span class="chip held">Built</span></div>
<p style="font-size: 28px; line-height: 1.2; font-weight: 650; letter-spacing: -0.015em">0.5% <span style="font-size: 14px; font-weight: 500; letter-spacing: 0; color: var(--muted)">of each refill, at least 1 ADA</span></p>
<p style="font-size: 14px; color: var(--muted)">Ceilings in code: 1% and 1 ADA. Any change waits a 24-hour public delay. Owner actions pay no protocol fee, only the network fee. On preprod: 4.55 test ADA from four refills in the original run.</p>
</div>
<div class="card" style="padding: 16px 20px; display: flex; flex-direction: column; gap: 6px">
<div style="display: flex; align-items: center; justify-content: space-between; gap: 8px"><h3 style="font-size: 16px; font-weight: 650">LG1 plan</h3><span class="chip wait">Free on testnet</span></div>
<p style="font-size: 28px; line-height: 1.2; font-weight: 650; letter-spacing: -0.015em">$12 <span style="font-size: 14px; font-weight: 500; letter-spacing: 0; color: var(--muted)">per agent a month</span></p>
<p style="font-size: 14px; color: var(--muted)">One price per agent, as on <a href="https://lovegate.one/" ${ext}>lovegate.one</a>. Nothing is charged while LG1 runs on testnet.</p>
</div>
<div id="mcp" class="card" style="padding: 16px 20px; display: flex; flex-direction: column; gap: 6px">
<div style="display: flex; align-items: center; justify-content: space-between; gap: 8px"><h3 style="font-size: 16px; font-weight: 650">Four MCP tools</h3><span class="chip held">Built</span></div>
<p style="display: flex; flex-wrap: wrap; gap: 6px; font-size: 14px">${MCP_TOOLS.map((t) => `<code>${t}</code>`).join("")}</p>
<p style="font-size: 14px; color: var(--muted)">The server holds only the agent's key; a model can spend no more than the vault allows.</p>
</div>
</div>
</div>
</section>`;
}

function footer(live: boolean): string {
  return `<footer style="margin-top: auto; padding-top: 48px">
<div style="background: var(--surface); border-top: 1px solid var(--line)">
<div class="wrap" style="padding-top: 24px; padding-bottom: 32px; display: flex; flex-direction: column; align-items: center; gap: 16px; text-align: center">
<div style="display: flex; flex-wrap: wrap; justify-content: center; align-items: center; gap: 8px">
<span style="font-size: 12px; font-weight: 600; color: var(--muted)">Built with</span>
${BUILT_WITH.map((b) => `<a class="tag" href="${b.href}" ${ext}>${esc(b.label)}</a>`).join("\n")}
</div>
<p style="font-size: 12px; color: var(--muted); max-width: 720px">From ContractsLibrary: smart wallet, Settings, allow-list, fee cap and linear vesting.</p>
<p style="display: flex; flex-wrap: wrap; justify-content: center; gap: 4px 16px; font-size: 14px">
${DOCS.map((d) => `<a href="${d.href}" ${ext}>${esc(d.label)}</a>`).join("\n")}${live ? `\n<a href="/live">Live console</a>` : ""}
</p>
<p style="font-size: 12px; color: var(--muted); max-width: 720px"><b style="color: var(--fg)">Love your agents. Gate their spending.</b> LG1 by Lovegate. Preprod test network only; test ADA has no value. Not audited. Team: Morgan.</p>
</div>
</div>
</footer>`;
}

/** `live`: this server also runs the live console, at /live. */
export function pageHtml(live: boolean): string {
  return [header(), hero(), flow(), receipts(), problem(), demo(live), agents(), how(), security(), log(), earns(), footer(live)].join("\n");
}

