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
  REFILL,
  REFILL_LEAVES,
  REPO,
  TXS,
  type Hash,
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
const gateRule = `${AGENT3.budget} ADA ${AGENT3.period} · co-sign above ${AGENT3.cosignAbove} ADA`;

function header(): string {
  return `<header style="background: var(--surface); border-bottom: 1px solid var(--line)">
<div class="wrap" style="display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 16px; padding-top: 10px; padding-bottom: 10px">
<div style="display: flex; align-items: center; gap: 10px">
<span style="font-size: 16px; font-weight: 700; letter-spacing: -0.01em">devex-hackathon</span>
<span class="chip held">Preprod test network</span>
</div>
<nav class="nav" aria-label="Sections">
<a href="#demo">Demo</a>
<a href="#how">How it works</a>
<a href="#security">Security</a>
<a href="#live">Live on preprod</a>
<a href="#earns">How it earns</a>
<a href="#mcp">MCP tools</a>
</nav>
<div style="display: flex; align-items: center; gap: 8px">
<button type="button" class="btn quiet" data-on="toggleTheme"><span data-t="themeLabel"></span></button>
<a class="btn" href="${REPO}" ${ext}>Repository ↗</a>
</div>
</div>
</header>`;
}

function hero(): string {
  return `<section class="wrap" style="padding-top: 48px">
<div style="display: flex; flex-direction: column; align-items: center; gap: 20px; text-align: center">
<span class="pill">Cardano preprod test network · agent vaults</span>
<h1 style="max-width: 760px; font-size: clamp(36px, 5cqi, 56px); line-height: 1.08; font-weight: 700; letter-spacing: -0.025em; text-wrap: balance">Give the agent a budget, not the treasury.</h1>
<p style="max-width: 640px; font-size: 20px; line-height: 1.45; color: var(--muted); text-wrap: pretty">Each AI agent gets a vault on Cardano with a budget, an approval limit and an off switch that the chain enforces, so a stolen agent key can take only so much.</p>
<div style="display: flex; flex-wrap: wrap; justify-content: center; gap: 12px">
<a class="btn pri" href="#demo" style="min-height: 48px; padding: 0 20px; font-size: 16px">Watch the demo ↓</a>
<a class="btn" href="${TXS.agent3Created.href}" ${ext} style="min-height: 48px; padding: 0 20px; font-size: 16px">See it on chain ↗</a>
</div>
</div>
<div style="margin-top: 40px; display: flex; flex-wrap: wrap; gap: 16px">
<div class="card" style="flex: 3 1 760px; min-width: 0; padding: 20px; display: flex; flex-direction: column; gap: 12px">
<div style="display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px">
<h2 style="font-size: 16px; font-weight: 650">Where the test ADA can go</h2>
<span class="chip">agent-3 · recorded</span>
</div>
<div class="vzw">
<div class="vz">
<svg class="vs" viewBox="0 0 800 250" aria-hidden="true">
<path class="pa" d="M 100 125 L 175 125"></path>
<path class="pa" d="M 169 120 L 176 125 L 169 130"></path>
<path class="pa d" d="M 312 125 L 483 125"></path>
<path class="pa" d="M 477 120 L 484 125 L 477 130"></path>
<path class="pa" d="M 612 116 C 640 116 634 58 659 58"></path>
<path class="pa" d="M 653 53 L 660 58 L 653 63"></path>
<path class="pa d" d="M 423 131 C 450 205 560 192 659 192"></path>
<path class="pa" d="M 653 187 L 660 192 L 653 197"></path>
<rect class="gp" x="407" y="96" width="8" height="54" rx="2"></rect>
<rect class="gp" x="381" y="87" width="36" height="10" rx="2"></rect>
<path class="gs" d="M 388 95 L 391 89 M 396 95 L 399 89 M 404 95 L 407 89"></path>
<rect class="gp" x="383" y="97" width="8" height="57" rx="2"></rect>
<path class="pa" d="M 377 154 L 397 154 M 402 150 L 421 150"></path>
</svg>
<div class="vb" style="left: 0; top: 38.4%; width: 12.5%; height: 23.2%"><b>Owner</b><span>DAO treasury</span></div>
<div class="vl" style="left: 12.5%; width: 9.75%; top: calc(50% - 24px)">Fund deposit</div>
<div class="vb" style="left: 22.5%; top: 38.4%; width: 16.5%; height: 23.2%"><b>Vault, agent-3</b><span>${AGENT3.vault.toFixed(2)} test ADA</span></div>
<div class="vl" style="left: 38.6%; width: 22.5%; top: 3%; display: flex; flex-direction: column; align-items: center; gap: 2px"><b style="font-size: 13px; line-height: 18px; font-weight: 650; color: var(--fg)">Limits gate</b><span>${gateRule}</span><span class="hb" style="width: 72px; margin-top: 2px" aria-hidden="true"><span data-cls="hSeg"></span><span></span><span></span></span></div>
<div class="vb" style="left: 61%; top: 38.4%; width: 15.5%; height: 23.2%"><b>Agent wallet</b><span>${AGENT3.wallet.toFixed(2)} test ADA</span></div>
<div class="vl" style="left: 68.5%; width: 13.5%; top: 5%; text-align: right">${PAYMENT.price} ADA a call</div>
<div class="vb" style="left: 83%; top: 12%; width: 17%; height: 22.4%"><b>Data seller</b><span>HTTP 402 API</span></div>
<div class="vl" style="left: 60%; width: 22%; top: 85%">${f2(REFILL.fee)} ADA protocol fee</div>
<div class="vb" style="left: 83%; top: 65.6%; width: 17%; height: 22.4%"><b>Protocol treasury</b><span>fee per refill</span></div>
<span class="cn" data-cls="hc" aria-hidden="true">${REFILL.amount}</span>
<span class="cn fee" data-cls="hf" aria-hidden="true">${f2(REFILL.fee)}</span>
<span class="cn" data-cls="h1" aria-hidden="true">${PAYMENT.price}</span>
</div>
</div>
<div class="mf sm vzn">
<span class="ln l1"></span>
<span class="ln l2"></span>
<span class="ln l3"></span>
<span class="ln l4"></span>
<span class="ln lf"></span>
<div class="nd n1"><span class="nl">You</span><span class="nv">Owner</span><span class="ns">DAO or team treasury</span></div>
<div class="nd n2"><span class="nl">Vault, agent-3</span><span class="nv">${AGENT3.vault.toFixed(2)}</span><span class="ns">test ADA</span></div>
<div class="nd n3 gate"><span class="nl">Limits gate</span><span class="ng">${AGENT3.budget} ADA / hour</span><span class="ns">co-sign above ${AGENT3.cosignAbove} ADA</span><span class="hb" aria-hidden="true"><span data-cls="hSeg"></span><span></span><span></span></span></div>
<div class="nd n4"><span class="nl">Agent wallet</span><span class="nv">${AGENT3.wallet.toFixed(2)}</span><span class="ns">test ADA</span></div>
<div class="nd n5"><span class="nl">Data seller</span><span class="nv">${PAYMENT.price}</span><span class="ns">test ADA a call</span></div>
<div class="nd nt"><span class="nl">Protocol treasury</span><span class="ng">${f2(REFILL.fee)} ADA fee per refill</span></div>
<span class="cn" data-cls="nhc" aria-hidden="true">${REFILL.amount}</span>
<span class="cn fee" data-cls="nhf" aria-hidden="true">${f2(REFILL.fee)}</span>
<span class="cn" data-cls="nh1" aria-hidden="true">${PAYMENT.price}</span>
</div>
<p style="font-size: 12px; color: var(--muted); text-align: center">A ${REFILL.amount} ADA refill passes the gate, its ${f2(REFILL.fee)} ADA fee goes to the protocol, and the agent pays a seller ${PAYMENT.price} ADA from its wallet.</p>
</div>
<div class="card" style="flex: 1 1 260px; padding: 20px; display: flex; flex-direction: column; justify-content: center; gap: 8px">
<span class="pill" style="align-self: flex-start">Loss limit, agent-3</span>
<p style="font-size: 40px; line-height: 1.1; font-weight: 700; letter-spacing: -0.03em">${AGENT3.lossLimit}<span style="margin-left: 6px; font-size: 16px; font-weight: 600; letter-spacing: 0; color: var(--muted); white-space: nowrap">test ADA</span></p>
<p style="font-size: 14px; color: var(--muted); text-wrap: pretty">The most a stolen agent-3 key could ever take before it expires on ${AGENT3.expires}: its ${AGENT3.wallet.toFixed(2)} ADA wallet plus ${AGENT3.budget} ADA for each hour left. A freeze stops it sooner.</p>
<p style="font-size: 12px; color: var(--muted)">Read on ${READ_AT}; it falls by ${AGENT3.budget} ADA each hour.</p>
</div>
</div>
<ul class="panel" style="margin-top: 16px; display: flex; flex-wrap: wrap; justify-content: center; gap: 8px 32px; padding: 12px 20px; font-size: 14px; font-weight: 500">
<li style="display: flex; align-items: center; gap: 8px">${dot}Deployed on Cardano preprod</li>
<li style="display: flex; align-items: center; gap: 8px">${dot}3 agents</li>
<li style="display: flex; align-items: center; gap: 8px">${dot}A recorded agent paying a seller</li>
<li style="display: flex; align-items: center; gap: 8px">${dot}Every recorded transaction links to the explorer</li>
</ul>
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
<p style="font-size: 14px; color: var(--muted)">A refill over ${AGENT3.cosignAbove} ADA needs your signature. The agent spends nothing until you answer.</p>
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
<p style="font-size: 14px; margin-top: 4px">It takes two transactions: propose, then apply. On preprod that took ${FREEZE_SECONDS} seconds. Each agent's next spend from its vault then fails. You can still close a vault, and money already in an agent's wallet stays spendable.<span data-if="waiting" style="display: none"> The waiting refill request could no longer be signed.</span></p>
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
<p>${fact("Loss limit:")} ${AGENT3.lossLimit} test ADA · ${fact("Vault:")} <span data-t="vaultS"></span> test ADA</p>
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
<h2 class="h2">How it works: rules on chain, tools off chain</h2>
<p style="margin-top: 4px; font-size: 14px; color: var(--muted); max-width: 760px">The vault is the unmodified ContractsLibrary smart wallet. Every agent spend must pass four checks; the console, the CLI and the MCP server only build and sign transactions.</p>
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
<p class="eyebrow">Vault on Cardano preprod: four checks on every agent spend</p>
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
<span class="pl">Back to the owner<small>close, no fee</small></span>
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
<p style="font-size: 14px; color: var(--muted)">Ceilings in code: 1% and 1 ADA. Any change waits a 24-hour public delay. Owner actions pay no fee. On preprod: 4.55 test ADA from four refills in the original run.</p>
</div>
<div class="card" style="padding: 16px 20px; display: flex; flex-direction: column; gap: 6px">
<div style="display: flex; align-items: center; justify-content: space-between; gap: 8px"><h3 style="font-size: 16px; font-weight: 650">Hosted console</h3><span class="chip wait">Proposed</span></div>
<p style="font-size: 28px; line-height: 1.2; font-weight: 650; letter-spacing: -0.015em">$49 <span style="font-size: 14px; font-weight: 500; letter-spacing: 0; color: var(--muted)">a month per fleet</span></p>
<p style="font-size: 14px; color: var(--muted)">Not built. Break-even: three treasuries with five agents each, against an estimated $200 a month to run. The refill rate is an assumption.</p>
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
<p style="font-size: 12px; color: var(--muted); max-width: 720px">devex-hackathon is a working name. Preprod test network only; test ADA has no value. Not audited. Team: Morgan.</p>
</div>
</div>
</footer>`;
}

/** `live`: this server also runs the live console, at /live. */
export function pageHtml(live: boolean): string {
  return [header(), hero(), problem(), demo(live), agents(), how(), security(), log(), earns(), footer(live)].join("\n");
}

