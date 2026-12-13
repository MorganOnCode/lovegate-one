import { useState } from "react";
import { useNavigate } from "react-router-dom";

import heroUrl from "../brand/cast/hero.png";
import { sessionStatus, type SessionStatus } from "../src/shared/session";
import { api, type Account, type Agent, type Approval, type Config } from "./api";
import { Icon } from "./brand";
import { changeLimits, closeVault, cosign, depositToVault, ownerOf, steerFleet, type Step } from "./chain";
import { ROLE_COLOR, trail, trailCsv, type Live, type Role } from "./data";
import { Copy, Download, Steps, day, errorText, installedWallets, payeeNames, periodWord, short, tada, upsert, useNow } from "./ui";

// The dashboard screens from the Lovegate prototype (dashboard.html), on the
// chain: Dashboard, Sessions, Approvals and Activity trail, with Agents, Plan
// and billing, and Settings in the same shell.

type Props = { config: Config | null; live: Live; account: Account | null; walletName: string };

/** One signing action at a time, with its live steps, result line and error. */
function useAction(live: Live) {
  const [busy, setBusy] = useState("");
  const [steps, setSteps] = useState<Step[]>([]);
  const [done, setDone] = useState("");
  const [fail, setFail] = useState("");
  async function run(kind: string, work: (onStep: (s: Step) => void) => Promise<string>) {
    setBusy(kind);
    setDone("");
    setFail("");
    setSteps([]);
    try {
      const said = await work((s) => setSteps((prev) => upsert(prev, s)));
      await live.reload();
      setDone(said);
    } catch (e) {
      setSteps((prev) => prev.map((s) => (s.state === "signing" || s.state === "waiting" ? { ...s, state: "error" } : s)));
      setFail(errorText(e, "The wallet step failed"));
    } finally {
      setBusy("");
    }
  }
  const view = (
    <>
      <Steps steps={steps} />
      {done && <div role="status" className="ok-note">{done}</div>}
      {fail && <div role="alert" className="err">{fail}</div>}
    </>
  );
  return { busy, run, view };
}

function useOwner({ config, live, account, walletName }: Props) {
  return () => {
    const o = live.overview;
    if (!account) throw new Error("Sign in with your wallet first.");
    if (!config?.chainWrites || !config.indexerUrl || !o?.networkClock || !o.protocol || !o.fleet) throw new Error("This server has no chain connection for signing.");
    const name = walletName || installedWallets()[0];
    if (!name) throw new Error("Connect a CIP-30 wallet in Settings first.");
    return ownerOf(name, account.address, config.indexerUrl, o.networkClock);
  };
}

function statusOf(live: Live, name: string, now: number): SessionStatus {
  const v = live.overview?.vaults.find((x) => x.name === name);
  return sessionStatus({ hasVault: Boolean(v), expiresAt: v ? Number(v.expiresAt) : null, frozen: live.chain?.frozen ?? null, now });
}

function feeText(live: Live): string {
  const fee = live.chain?.fee;
  return fee ? `${fee.rateBps} bps on agent payments, minimum ${tada(fee.floor)} tADA` : "read from the chain";
}

function payeesOf(v: { sellers?: string[] } | undefined): string {
  const names = payeeNames();
  const list = (v?.sellers ?? []).map((s) => names[s] ?? short(s));
  return [...list, "its own float"].join(", ");
}

export function DashboardPage(props: Props) {
  const { config, live } = props;
  const nav = useNavigate();
  const now = useNow(30_000);
  const owner = useOwner(props);
  const act = useAction(live);
  const o = live.overview;
  const views = live.chain?.vaults ?? [];
  const first = o?.vaults[0];
  const firstView = views.find((v) => v.name === first?.name);
  const balance = views.length ? views.reduce((s, v) => s + (v.balance ?? 0n), 0n) : null;
  const spent = views.reduce((s, v) => s + v.spent, 0n);
  const budget = (o?.vaults ?? []).reduce((s, v) => s + BigInt(v.maxSpend), 0n);
  const loss = views.length && views.every((v) => v.loss !== null) ? views.reduce((s, v) => s + (v.loss ?? 0n), 0n) : null;
  const fees = views.reduce((s, v) => s + (v.history?.spends ?? []).reduce((t, x) => t + x.fee, 0n), 0n);
  const status: SessionStatus | null = first ? statusOf(live, first.name, now) : null;
  const active = status === "Live" || status === "Paused";
  const rows = trail(o, live.chain, live.activity).slice(0, 4);
  const pending = live.approvals.filter((a) => a.status === "open").length;
  const deposit = () => act.run("deposit", async () => {
    if (!first) throw new Error("Start a session first.");
    const tx = await depositToVault(await owner(), o!.protocol as never, o!.fleet as never, first, 500);
    return `Deposited 500 tADA into ${first.name} in transaction ${tx.slice(0, 16)}….`;
  });
  return (
    <div className="page">
      <h1>Dashboard</h1>
      <div className="hero-row">
        <div className="balance">
          <img className="mascot" src={heroUrl} alt="" aria-hidden="true" />
          <div className="k">ACCOUNT BALANCE · {config?.chainWrites ? "LOCAL DEVNET" : "PREPROD"}</div>
          <div className="v">{balance === null ? "—" : tada(balance)} tADA</div>
          <div className="spent"><span className="dotok" aria-hidden="true" /><span>{tada(spent)} of {tada(budget)} tADA spent by the agent this period</span></div>
          <div className="acts">
            <button className="btn light" disabled={!first || act.busy !== ""} onClick={deposit}>{act.busy === "deposit" ? "Depositing" : "Deposit 500 tADA"}</button>
            <button className="btn blue" onClick={() => nav(active ? "/sessions" : "/setup")}>{active ? "Manage session" : "Start a session"}</button>
          </div>
        </div>
        <div className="session-card">
          <div className="k">AGENT SESSION{first ? ` · ${first.name.toUpperCase()}` : ""}</div>
          <div className="v">{status ?? "None"}</div>
          <div className="d">
            {first
              ? `${tada(firstView?.left ?? null)} tADA left this period. Payees: ${payeesOf(first)}. Ask first above ${tada(first.cosignAbove)} tADA.`
              : "No agent session yet. Start one to give an agent its key."}
          </div>
          <div style={{ fontWeight: 700 }}>Fee: {feeText(live)}</div>
        </div>
      </div>
      {act.view}
      <div className="tiles">
        <Tile tone="blue" k="Pending approvals" v={String(pending)} d="requests waiting for your signature" onOpen={() => nav("/approvals")} />
        <Tile tone="mint" k="Loss limit" v={loss === null ? "—" : tada(loss)} d="tADA a stolen agent key could take before it expires" onOpen={() => nav("/sessions")} />
        <Tile tone="pink" k="Fleet state" v={!o?.fleet ? "Not launched" : live.chain?.frozen ? "Paused" : live.chain?.frozen === false ? "Running" : "—"} d="Pause all agents at once from Sessions" onOpen={() => nav("/sessions")} />
        <Tile tone="peach" k="Fees paid" v={tada(fees)} d="tADA of protocol fee, on agent spends only" onOpen={() => nav("/activity")} />
      </div>
      <section className="panel big">
        <div className="panel-head">
          <div className="t"><span className="dotok" aria-hidden="true" /><h2>Recent activity</h2></div>
          <button className="btn sm raised" onClick={() => nav("/activity")}>See all</button>
        </div>
        {rows.length === 0 && <p className="mu">Nothing on-chain yet.</p>}
        {rows.map((r) => (
          <div className="recent" key={r.key}>
            <div className="l">
              <span className="who" aria-hidden="true" style={{ background: ROLE_COLOR[r.role] }}>{r.role[0]}</span>
              <div><b>{r.action}</b><small>{r.role} · {r.payee} · {r.at ? day(r.at) : "time unknown"}</small></div>
            </div>
            <div className="amt">{r.amount === null ? "—" : `${tada(r.amount)} tADA`}</div>
          </div>
        ))}
      </section>
      {live.error && <div className="err">{live.error}</div>}
    </div>
  );
}

function Tile({ tone, k, v, d, onOpen }: { tone: string; k: string; v: string; d: string; onOpen: () => void }) {
  return (
    <div className={`tile ${tone}`}>
      <div className="k">{k}</div>
      <div className="v">{v}</div>
      <div className="d">{d}</div>
      <button className="btn on-tint" onClick={onOpen}>Open</button>
    </div>
  );
}

export function SessionsPage(props: Props) {
  const { live } = props;
  const nav = useNavigate();
  const now = useNow(30_000);
  const owner = useOwner(props);
  const act = useAction(live);
  const o = live.overview;
  const frozen = live.chain?.frozen ?? null;
  const agents = o?.agents ?? [];
  const steer = (kind: "freeze" | "unfreeze") => act.run(kind, async (onStep) => {
    await steerFleet(await owner(), o!.fleet as never, kind, onStep);
    return kind === "freeze" ? "Every agent is paused. No vault pays until you unpause." : "Unpaused. Each vault pays again within its own limits.";
  });
  const raise = (name: string) => act.run(`raise:${name}`, async (onStep) => {
    const v = o!.vaults.find((x) => x.name === name)!;
    onStep({ id: "limits", label: "Raise the budget by 100 tADA", state: "signing" });
    const remaining = Math.max(1, Math.ceil((Number(v.expiresAt) - Date.now()) / 86_400_000));
    const tx = await changeLimits(await owner(), o!.protocol as never, o!.fleet as never, v, {
      maxSpendAda: Number(v.maxSpend) / 1_000_000 + 100,
      cosignAda: Number(v.cosignAbove) / 1_000_000,
      expiryDays: remaining,
    });
    onStep({ id: "limits", label: "Raise the budget by 100 tADA", state: "done", detail: tx });
    return `${name} may now spend ${tada(BigInt(v.maxSpend) + 100_000_000n)} tADA every ${periodWord(Number(v.interval))}.`;
  });
  const revoke = (name: string) => act.run(`revoke:${name}`, async (onStep) => {
    if (!window.confirm(`Revoke ${name}? Its key stops working and the vault's funds return to your wallet.`)) throw new Error("Revoke cancelled. Nothing was signed.");
    const v = o!.vaults.find((x) => x.name === name)!;
    onStep({ id: "close", label: "Close the vault", state: "signing" });
    const tx = await closeVault(await owner(), o!.protocol as never, o!.fleet as never, v);
    onStep({ id: "close", label: "Close the vault", state: "done", detail: tx });
    return `${name} is revoked. The vault's balance and stake deposits are back in your wallet.`;
  });
  return (
    <div className="page">
      <h1>Sessions</h1>
      {!o?.fleet && <div className="empty">Create an account first, in the setup wizard. <a href="/app/setup" onClick={(e) => { e.preventDefault(); nav("/setup"); }}>Open setup</a></div>}
      {o?.fleet && (
        <section className="panel">
          <div className="panel-head">
            <div><div className="title">All agents</div><span className="mu">{frozen ? "Paused: no vault pays until you unpause." : "Pausing stops every vault from paying. Two signatures each way."}</span></div>
            {frozen ? (
              <button className="btn sq blue" disabled={act.busy !== ""} onClick={() => steer("unfreeze")}>{act.busy === "unfreeze" ? "Unpausing" : "Unpause"}</button>
            ) : (
              <button className="btn sq ghost-blue" disabled={act.busy !== "" || frozen === null} onClick={() => steer("freeze")}>{act.busy === "freeze" ? "Pausing" : "Pause all agents"}</button>
            )}
          </div>
        </section>
      )}
      {act.view}
      {agents.map((a) => {
        const v = o?.vaults.find((x) => x.name === a.name);
        const view = live.chain?.vaults.find((x) => x.name === a.name);
        const status = statusOf(live, a.name, now);
        if (!v) {
          return (
            <section className="panel" key={a.id} style={{ alignItems: "flex-start" }}>
              <div className="panel-head" style={{ width: "100%" }}><div className="title">Session closed · {a.name}</div><span className="status Closed">Closed</span></div>
              <p className="mu">The agent key no longer works. Start a new session with a fresh key and policy.</p>
              <button className="btn sq blue" onClick={() => nav("/setup")}>Start a new session</button>
            </section>
          );
        }
        const max = BigInt(v.maxSpend);
        const pct = view && max > 0n ? Math.min(100, Number((view.spent * 100n) / max)) : 0;
        return (
          <section className="panel" key={a.id}>
            <div className="panel-head">
              <div className="t"><div className="title">Agent session · {a.name}</div><span className={`status ${status}`}>{status}</span></div>
            </div>
            {status === "Paused" && <div className="paused-note">Paused from your wallet: the fleet is frozen. Agent spends are refused until you unpause.</div>}
            {status === "Expired" && <div className="notice">The agent key expired on {day(Number(v.expiresAt))}. Revoke the session to take the funds back, then start a new one.</div>}
            <div className="meter-row">
              <div><span>Spent this period</span><b>{view ? tada(view.spent) : "—"} of {tada(max)} tADA</b></div>
              <div className="bar thick" role="img" aria-label="Budget used this period"><i style={{ width: `${pct}%` }} /></div>
            </div>
            <p className="mu">Period: every {periodWord(Number(v.interval))}. Expires {day(Number(v.expiresAt))}. Payees: {payeesOf(v)}. Ask first above {tada(v.cosignAbove)} tADA. Vault balance: {view?.balance != null ? `${tada(view.balance)} tADA` : "—"}.</p>
            <div className="acts">
              <button className="btn sq ghost-blue" disabled={act.busy !== "" || status === "Expired"} onClick={() => raise(a.name)}>{act.busy === `raise:${a.name}` ? "Raising" : "Raise budget by 100"}</button>
              <button className="btn sq ghost-red" disabled={act.busy !== ""} onClick={() => revoke(a.name)}>{act.busy === `revoke:${a.name}` ? "Revoking" : "Revoke session"}</button>
            </div>
          </section>
        );
      })}
      {o?.fleet && agents.length === 0 && (
        <section className="panel" style={{ alignItems: "flex-start" }}>
          <div className="title">Start an agent session</div>
          <p className="mu">Give an agent its key, a budget and the payees it may pay. The vault enforces them on chain.</p>
          <button className="btn sq blue" onClick={() => nav("/setup")}>Start a session</button>
        </section>
      )}
    </div>
  );
}

export function ApprovalsPage(props: Props) {
  const { live } = props;
  const owner = useOwner(props);
  const act = useAction(live);
  const now = useNow(15_000);
  const o = live.overview;
  const open = live.approvals.filter((r) => r.status === "open");
  const past = live.approvals.filter((r) => r.status !== "open");
  const approve = (row: Approval) => act.run(row.id, async () => {
    const v = o?.vaults.find((x) => x.name === row.request.vault);
    if (!v) throw new Error(`No live vault named ${row.request.vault}.`);
    await cosign(await owner(), row.request, o!.protocol as never, o!.fleet as never, v);
    return `Paid ${payeeOf(row, o?.vaults)} ${tada(row.request.amount)} tADA with your co-signature.`;
  });
  const decline = (row: Approval) => act.run(row.id, async () => {
    await api(`/api/approvals/${row.id}/decline`, { method: "POST" });
    return "Request declined. Nothing moved.";
  });
  return (
    <div className="page">
      <h1>Approvals</h1>
      {open.length === 0 && <div className="empty">Nothing is waiting. When the agent asks for a co-sign, the request appears here.</div>}
      {open.map((r) => {
        const v = o?.vaults.find((x) => x.name === r.request.vault);
        const expired = r.request.validUntil <= now;
        return (
          <section className="panel ask" key={r.id}>
            <div className="title">{r.request.vault} asks: pay {payeeOf(r, o?.vaults)} {tada(r.request.amount)} tADA</div>
            <p className="mu">Outside the policy because: it is above your ask-first amount{v ? ` of ${tada(v.cosignAbove)} tADA` : ""}. Your signature co-signs it: it still counts toward the budget and pays the protocol fee of {tada(r.request.fee)} tADA.</p>
            <p className="mu">{expired ? "Expired. The agent must ask again." : `Valid for ${timeLeft(r.request.validUntil - now)} more.`}</p>
            <div className="acts">
              <button className="btn go" disabled={act.busy !== "" || expired} onClick={() => approve(r)}>{act.busy === r.id ? "Waiting for the wallet" : "Approve and sign"}</button>
              <button className="btn sq ghost-red" disabled={act.busy !== ""} onClick={() => decline(r)}>Decline</button>
            </div>
          </section>
        );
      })}
      {act.view}
      {past.length > 0 && (
        <section className="panel">
          <h2>Decided</h2>
          <div className="list">
            {past.map((r) => (
              <div className="item" key={r.id}>
                <div><b>{r.request.vault}: {tada(r.request.amount)} tADA to {payeeOf(r, o?.vaults)}</b><small>{r.submittedTx ? `Transaction ${r.submittedTx.slice(0, 16)}…` : r.createdAt.slice(0, 16).replace("T", " ") + " UTC"}</small></div>
                <span className={`status ${r.status === "submitted" ? "" : "Closed"}`}>{r.status === "submitted" ? "Approved" : r.status === "declined" ? "Declined" : r.status}</span>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

function payeeOf(row: Approval, vaults: { name: string; float: string }[] | undefined): string {
  const v = vaults?.find((x) => x.name === row.request.vault);
  if (v && row.request.to === v.float) return "its float";
  return payeeNames()[row.request.to] ?? short(row.request.to);
}

function timeLeft(ms: number): string {
  const min = Math.floor(ms / 60_000);
  if (min >= 60) return `${Math.floor(min / 60)} h ${min % 60} min`;
  return min >= 1 ? `${min} min` : "under a minute";
}

const FILTERS: ("All" | Role)[] = ["All", "Owner", "Agent", "Anyone"];

export function ActivityPage({ live }: Props) {
  const [filter, setFilter] = useState<"All" | Role>("All");
  const [showCsv, setShowCsv] = useState(false);
  const all = trail(live.overview, live.chain, live.activity);
  const rows = filter === "All" ? all : all.filter((r) => r.role === filter);
  const csv = trailCsv(rows);
  return (
    <div className="page">
      <h1>Activity trail</h1>
      <div className="filters">
        {FILTERS.map((f) => <button key={f} className="f" aria-pressed={f === filter} onClick={() => setFilter(f)}>{f}</button>)}
        <button className="btn sq blue sm" onClick={() => setShowCsv(!showCsv)}>Export CSV</button>
      </div>
      {rows.length === 0 && <div className="empty">No on-chain actions to show yet.</div>}
      {rows.length > 0 && (
        <div className="trail-wrap">
          <table className="trail">
            <thead><tr><th scope="col">Time (UTC)</th><th scope="col">Role</th><th scope="col">Action</th><th scope="col">Payee</th><th scope="col" className="num">Amount</th><th scope="col" className="num">Fee</th><th scope="col" className="num">Budget used</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key}>
                  <td style={{ whiteSpace: "nowrap" }}>{r.at ? new Date(r.at).toISOString().slice(5, 16).replace("T", " ") : "—"}</td>
                  <td><b style={{ color: ROLE_COLOR[r.role] }}>{r.role}</b></td>
                  <td>{r.action}</td>
                  <td>{r.payee}</td>
                  <td className="num">{r.amount === null ? "—" : tada(r.amount)}</td>
                  <td className="num">{r.fee === null ? "—" : tada(r.fee)}</td>
                  <td className="num">{r.used || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {showCsv && (
        <div className="csv">
          <label htmlFor="csv" className="label">CSV for an allocator or auditor (select and copy)</label>
          <textarea id="csv" readOnly value={csv} rows={8} />
          <div className="acts"><Copy text={csv} /><Download text={csv} file="lg1-activity-trail.csv" type="text/csv" /></div>
        </div>
      )}
    </div>
  );
}

export function AgentsPage({ config, live }: Props) {
  const [name, setName] = useState("");
  const [keyHash, setKeyHash] = useState("");
  const [floatAddress, setFloatAddress] = useState("");
  const [made, setMade] = useState<{ token: string; mcp: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [fail, setFail] = useState("");
  const agents: Agent[] = live.overview?.agents ?? [];
  async function add() {
    setFail("");
    setBusy(true);
    try {
      const res = await api<{ agent: Agent; token: string; mcp: unknown }>("/api/agents", { method: "POST", body: JSON.stringify({ name, keyHash, floatAddress }) });
      setMade({ token: res.token, mcp: JSON.stringify(res.mcp, null, 2) });
      setName("");
      setKeyHash("");
      setFloatAddress("");
      await live.reload();
    } catch (e) {
      setFail(errorText(e, "Could not add the agent"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="page">
      <h1>Agents</h1>
      <p className="lede">Each agent has a key of its own and a vault with your rules. It never holds your wallet key.</p>
      <section className="panel">
        <div className="panel-head"><h2>Connected</h2><span className="mu">{agents.length} agent{agents.length === 1 ? "" : "s"} · ${(config?.priceUsdPerAgent ?? 12) * agents.length} a month</span></div>
        {agents.length === 0 ? <p className="mu">None yet. The setup wizard makes the first one.</p> : (
          <div className="list">
            {agents.map((a) => {
              const live1 = live.overview?.vaults.some((v) => v.name === a.name);
              return (
                <div className="item" key={a.id}>
                  <div><b>{a.name}</b><small className="mono">{a.keyHash.slice(0, 20)}… · added {a.createdAt.slice(0, 10)}</small></div>
                  <span className={`status ${live1 ? "" : "Closed"}`}>{live1 ? "Vault live" : "No vault"}</span>
                </div>
              );
            })}
          </div>
        )}
      </section>
      <section className="panel">
        <div className="panel-head"><div><h2>Bring a key made on the agent's machine</h2><p className="mu">Optional: the wizard makes keys in your browser. To keep the key on the agent's machine instead, run keygen there and register its key hash.</p></div><span className="status">MCP</span></div>
        <div className="secret"><pre>just -f app/Justfile keygen</pre></div>
        <div className="row">
          <div className="field small"><label className="label" htmlFor="an">Name</label><input id="an" value={name} onChange={(e) => setName(e.target.value)} placeholder="research-buyer" /></div>
          <div className="field small"><label className="label" htmlFor="ak">Key hash</label><input id="ak" className="mono" value={keyHash} onChange={(e) => setKeyHash(e.target.value.trim())} placeholder="56 hex characters" /></div>
        </div>
        <div className="field small"><label className="label" htmlFor="af">Float address</label><input id="af" className="mono" value={floatAddress} onChange={(e) => setFloatAddress(e.target.value.trim())} placeholder="addr_test1…" /></div>
        <div className="acts"><button className="btn sq blue" disabled={busy || !name || !keyHash || !floatAddress} onClick={add}>{busy ? "Registering" : "Register key hash"}</button></div>
        {fail && <div className="err">{fail}</div>}
        {made && (
          <div className="secret">
            <b>MCP settings, shown once</b>
            <span className="mu">Put the mnemonic keygen printed in place of the placeholder. Then start a session for this agent in the setup wizard.</span>
            <pre>{made.mcp}</pre>
            <div className="acts"><Copy text={made.mcp} label="Copy settings" /><Copy text={made.token} label="Copy token" /></div>
          </div>
        )}
      </section>
    </div>
  );
}

export function PlanPage({ config, live }: Props) {
  const price = config?.priceUsdPerAgent ?? 12;
  const agents = live.overview?.agents.length ?? null;
  return (
    <div className="page">
      <h1>Plan and billing</h1>
      <p className="lede">One price per agent. No free tier, no seats.</p>
      <div className="grid2">
        <section className="panel">
          <div className="label">LG1 plan</div>
          <div className="price">${price} <small>per agent a month</small></div>
          <ul className="ticks">
            <li><Icon name="check" size={14} /> A vault with budget, ask-first and expiry rules</li>
            <li><Icon name="check" size={14} /> Approvals signed from your own wallet</li>
            <li><Icon name="check" size={14} /> Pause every agent at once</li>
            <li><Icon name="check" size={14} /> An activity trail for every transaction</li>
          </ul>
        </section>
        <section className="panel">
          <div className="label">This month</div>
          <div className="price">{agents === null ? "—" : `$${agents * price}`}</div>
          <p className="mu">{agents === null ? "" : `${agents} agent${agents === 1 ? "" : "s"} × $${price}. Five agents cost $${price * 5}.`}</p>
          <div className="notice">While LG1 runs on testnet, nothing is charged.</div>
        </section>
      </div>
    </div>
  );
}

export function SettingsPage({ account, onAccount, onOut, walletName, setWalletName }: { account: Account; onAccount: (a: Account) => void; onOut: () => void; walletName: string; setWalletName: (n: string) => void }) {
  const [name, setName] = useState(account.name ?? "");
  const [email, setEmail] = useState(account.email ?? "");
  const [note, setNote] = useState("");
  const [fail, setFail] = useState("");
  async function save(body: Record<string, string>, said: (a: Account) => string) {
    setFail("");
    setNote("");
    try {
      const me = await api<Account>("/api/me", { method: "PATCH", body: JSON.stringify(body) });
      onAccount(me);
      setNote(said(me));
    } catch (e) {
      setFail(errorText(e, "Could not save"));
    }
  }
  const wallets = installedWallets();
  return (
    <div className="page">
      <h1>Settings</h1>
      <section className="panel">
        <h2>Wallet</h2>
        <p className="mono">{account.address}</p>
        <p className="mu">Sign-in is this wallet. There is no password.</p>
        <div className="field small" style={{ maxWidth: 360 }}>
          <label className="label" htmlFor="ws">Wallet that signs</label>
          <select id="ws" value={walletName} onChange={(e) => setWalletName(e.target.value)}>
            <option value="">Choose</option>
            {wallets.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </div>
      </section>
      <section className="panel">
        <h2>Account</h2>
        <div className="field small" style={{ maxWidth: 360 }}><label className="label" htmlFor="sn">Account name</label><input id="sn" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} /></div>
        <div className="acts"><button className="btn sq blue" onClick={() => save({ name }, () => "Account name saved.")}>Save name</button></div>
        <div className="field small" style={{ maxWidth: 360 }}><label className="label" htmlFor="se">Email for alerts, optional</label><input id="se" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" /></div>
        <p className="mu">Stored on this server only for alerts. LG1 does not send mail yet.</p>
        <div className="acts"><button className="btn sq raised" onClick={() => save({ email }, (me) => (me.email ? "Email saved." : "Email cleared."))}>Save email</button></div>
        {note && <div role="status" className="ok-note">{note}</div>}
        {fail && <div role="alert" className="err">{fail}</div>}
      </section>
      <div className="acts"><button className="btn" onClick={async () => { await api("/api/session", { method: "DELETE" }); onOut(); }}>Sign out</button></div>
    </div>
  );
}

