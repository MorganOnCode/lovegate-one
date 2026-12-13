import { useEffect, useState, type ReactNode } from "react";

import heroUrl from "../brand/cast/hero.png";
import capsuleUrl from "../brand/cast/capsule.png";
import rocketUrl from "../brand/cast/rocket.png";
import { DEMO_ONLY, WIZARD_DEPOSITS, walletNeed } from "../src/shared/session";
import { api, type Account, type Agent, type Config } from "./api";
import { Wordmark } from "./brand";
import { fundVault, launchFleet, makeAgentKey, ownerOf, reachable, type Step } from "./chain";
import type { Live } from "./data";
import { walletSignIn } from "./SignIn";
import { Copy, Download, Steps, errorText, installedWallets, savePayeeNames, short, tada, upsert } from "./ui";

const LABELS = ["Welcome", "Connect an agent", "Connect wallet", "Fund it", "Set the limits", "Review and sign", "Done"];
const UP_NEXT = [
  "connect your agent and choose its key.",
  "connect the wallet that will own the account.",
  "fund the account with test ADA.",
  "set what the agent may spend and who it may pay.",
  "review the policy in plain words before you sign.",
  "your agent gets its key and setup is done.",
  "your dashboard, where the agent's first payment will appear.",
];
const NEXT_LABEL = ["Get started", "Continue", "Continue", "Continue", "Review", "Sign and start"];
const DEPOSITS = WIZARD_DEPOSITS;
const PERIOD_HOURS = { hour: 1, day: 24, week: 168 } as const;
// The agent's float: the address its key spends from, refilled from the vault.
const FLOAT_ADA = 10;

type Period = keyof typeof PERIOD_HOURS;
type Payee = { name: string; address: string };
type Made = { agent: Agent; words: string[]; token: string };

export function Wizard({ config, account, live, walletName, setWalletName, onSignedIn, onDone, onDemo, startAt }: {
  config: Config | null;
  account: Account | null;
  live: Live;
  walletName: string;
  setWalletName: (n: string) => void;
  onSignedIn: (a: Account) => Promise<void>;
  onDone: () => void;
  /** Opens the dashboard on the server's view-only demo wallet; absent when the server has none. */
  onDemo?: () => Promise<void>;
  startAt: number;
}) {
  const o = live.overview;
  const [step, setStep] = useState(startAt);
  const [reached, setReached] = useState(startAt);
  const [accountName, setAccountName] = useState(account?.name ?? "Team treasury");
  const [deposit, setDeposit] = useState(0);
  const [budget, setBudget] = useState("100");
  const [period, setPeriod] = useState<Period>("hour");
  const [cosign, setCosign] = useState("25");
  const [expiryDays, setExpiryDays] = useState(7);
  const [payees, setPayees] = useState<Payee[]>([]);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState("");
  const [steps, setSteps] = useState<Step[]>([]);
  const [made, setMade] = useState<Made | null>(null);
  const [key, setKey] = useState<{ words: string[]; keyHash: string; floatAddress: string } | null>(null);
  // The on-chain signatures run after the Done screen opens: each one waits for a block, minutes on preprod.
  const [chain, setChain] = useState<"idle" | "running" | "done" | "error">("idle");
  useEffect(() => { if (account?.name) setAccountName(account.name); }, [account?.name]);

  const devnet = config?.network === "devnet";
  const netName = config?.network ? config.network.charAt(0).toUpperCase() + config.network.slice(1) : "Preprod";
  const network = devnet ? "Local devnet" : netName;
  const netShort = devnet ? "Devnet" : netName;
  const balance = o?.ownerLovelace ? BigInt(o.ownerLovelace) : null;
  const need = deposit ? walletNeed({ depositAda: deposit, floatAda: FLOAT_ADA, hasProtocol: Boolean(o?.protocol), hasFleet: Boolean(o?.fleet) }) : null;
  const periodHours = PERIOD_HOURS[period];
  const [newName, setNewName] = useState("");
  const agentName = made?.agent.name ?? (newName.trim() || `agent-${(o?.agents.length ?? 0) + 1}`);
  const payeeText = [...payees.map((p) => p.name), "its own float"].join(", ");

  function go(n: number) {
    setStep(n);
    setReached((r) => Math.max(r, n));
    setNotice("");
    setSteps([]);
  }

  function check(): string {
    if (step === 1 && !/^[a-z0-9][a-z0-9-]{0,40}$/.test(agentName)) return "Name the agent with lowercase letters, numbers and hyphens.";
    if (step === 1 && o?.agents.some((a) => a.name === agentName)) return `An agent named ${agentName} is already registered. Pick another name.`;
    if (step === 2 && !accountName.trim()) return "Give the account a name.";
    if (step === 3 && !deposit) return "Pick an amount to deposit.";
    if (step === 3 && account && need !== null && (balance === null || balance < need)) return `Your wallet needs about ${tada(need)} tADA for this deposit, with what a vault sets aside and the fees. Add test ADA first.`;
    if (step === 4 && !(Number(budget) > 0)) return "Enter a budget above zero.";
    if (step === 4 && !(Number(cosign) >= 0)) return "Enter an ask-first amount of zero or more.";
    if (step === 4 && Number(cosign) > Number(budget)) return "Ask me first above must be at most the budget.";
    return "";
  }

  async function run(kind: string, work: () => Promise<void>) {
    setBusy(kind);
    setNotice("");
    try {
      await work();
    } catch (e) {
      setSteps((prev) => prev.map((s) => (s.state === "signing" || s.state === "waiting" ? { ...s, state: "error" } : s)));
      setNotice(errorText(e, "The wallet step failed"));
    } finally {
      setBusy("");
    }
  }

  async function owner() {
    if (!account) throw new Error("Connect your wallet at step 3 first.");
    if (account.demo) throw new Error(DEMO_ONLY);
    if (!config?.chainWrites || !reachable(config) || !o?.networkClock) throw new Error("This server has no chain connection for signing.");
    const name = walletName || installedWallets()[0];
    if (!name) throw new Error("Connect a CIP-30 wallet first.");
    return ownerOf(name, account.address, config, o.networkClock);
  }

  async function signIn(name: string) {
    await run(`wallet:${name}`, async () => {
      const me = await walletSignIn(name);
      setWalletName(name);
      await onSignedIn(me);
    });
  }

  async function addTestAda(depositAda?: number) {
    await run("fund", async () => {
      await api("/api/devnet/fund", { method: "POST", body: JSON.stringify(depositAda ? { depositAda } : {}) });
      await live.reload();
    });
  }

  async function signAndStart() {
    await run("sign", async () => {
      const signer = await owner();
      await api<Account>("/api/me", { method: "PATCH", body: JSON.stringify({ name: accountName.trim() }) });
      // The agent is registered before any chain step, so a refusal (a name already taken) spends nothing.
      let registered = made;
      if (!registered) {
        const agentKey = key ?? (await makeAgentKey(config?.networkId ?? 0));
        setKey(agentKey);
        setSteps((prev) => upsert(prev, { id: "key", label: "Make the agent's key in this browser", state: "done", detail: `key hash ${agentKey.keyHash.slice(0, 16)}` }));
        const res = await api<{ agent: Agent; token: string }>("/api/agents", {
          method: "POST",
          body: JSON.stringify({ name: agentName, keyHash: agentKey.keyHash, floatAddress: agentKey.floatAddress }),
        });
        registered = { agent: res.agent, words: agentKey.words, token: res.token };
        setMade(registered);
      }
      // On a public network the fee settings every vault shares come only from LG1's operator wallet.
      if (!o?.fleet && !o?.protocol && !devnet && config?.operatorAddress !== account?.address) {
        throw new Error("LG1's fee settings on this network launch from the operator's wallet first; your vault can start once they are on chain.");
      }
      go(6);
      void storeOnChain(signer, registered);
    });
  }

  async function retryChain() {
    if (!made || chain === "running") return;
    setNotice("");
    setChain("running");
    try {
      await storeOnChain(await owner(), made);
    } catch (e) {
      setNotice(errorText(e, "The wallet step failed"));
      setChain("error");
    }
  }

  async function storeOnChain(signer: Awaited<ReturnType<typeof owner>>, registered: Made) {
    setChain("running");
    try {
      // The fleet the vault joins is launched here the first time, in the same list of signatures.
      let protocol = o?.protocol;
      let fleet = o?.fleet;
      if (!fleet) {
        await launchFleet(signer, Boolean(protocol), (s) => setSteps((prev) => upsert(prev, s)));
        // Reload at once, so a retry after a later failure sees the fleet and does not launch another.
        await live.reload();
        const fresh = await api<{ protocol: typeof protocol; fleet: typeof fleet }>("/api/overview");
        protocol = fresh.protocol;
        fleet = fresh.fleet;
      }
      if (!protocol || !fleet) throw new Error("The fleet launch did not reach the server's record.");
      savePayeeNames(Object.fromEntries(payees.map((p) => [p.address, p.name])));
      await fundVault(signer, registered.agent, {
        maxSpendAda: Number(budget),
        periodHours,
        cosignAda: Number(cosign),
        expiryDays,
        depositAda: deposit,
        floatAda: FLOAT_ADA,
        sellers: payees.map((p) => p.address),
      }, protocol as never, fleet as never, (s) => setSteps((prev) => upsert(prev, s)));
      await live.reload();
      setChain("done");
    } catch (e) {
      setSteps((prev) => prev.map((s) => (s.state === "signing" || s.state === "waiting" ? { ...s, state: "error" } : s)));
      setNotice(errorText(e, "The wallet step failed"));
      setChain("error");
    }
  }

  function next() {
    const m = check();
    if (m) return setNotice(m);
    // Signed out, the steps that sign on chain wait for a wallet; the rest can be tried first.
    if (step === 5 && !account) return go(2);
    if (step === 5) return void signAndStart();
    go(step + 1);
  }

  function restart() {
    setDeposit(0);
    setMade(null);
    setKey(null);
    setSteps([]);
    setNotice("");
    setStep(0);
    setReached(account ? 3 : 0);
  }

  const fundHelp = (needed: bigint | null, depositAda?: number) => {
    const faucet = <>Get free test ADA from the <a href="https://docs.cardano.org/cardano-testnets/tools/faucet" target="_blank" rel="noreferrer" style={{ color: "#6B4200" }}>Cardano testnet faucet</a> for <span className="mono">{account ? short(account.address) : "your wallet address"}</span>{account && <> <Copy text={account.address} label="Copy address" /></>}</>;
    if (needed === null || balance === null || balance >= needed) return devnet ? null : <p className="fine">{faucet}</p>;
    return (
      <div className="notice">
        <p>Your wallet holds {tada(balance)} tADA. This needs about {tada(needed)}.</p>
        {devnet ? (
          <div className="acts" style={{ marginTop: 10 }}>
            <button className="btn sm light" disabled={busy !== ""} onClick={() => addTestAda(depositAda)}>{busy === "fund" ? "Adding test ADA" : "Add devnet test ADA"}</button>
          </div>
        ) : (
          <p style={{ marginTop: 8 }}>{faucet}</p>
        )}
      </div>
    );
  };

  const pill = (on: boolean) => ({ "aria-pressed": on });
  const setup: [string, string, boolean][] = [
    ["Agent", `${agentName}, new key in this browser`, reached >= 2],
    ["Wallet", account ? `${walletName || "Wallet"} · ${short(account.address)}` : "", Boolean(account)],
    ["Account", accountName, reached >= 3],
    ["Balance", `${deposit} tADA`, reached >= 4 && deposit > 0],
    ["Budget", `${budget} tADA per ${period}, ask first above ${cosign}`, reached >= 5],
    ["Payees", payeeText, reached >= 5],
    ["Key expiry", `${expiryDays} day${expiryDays === 1 ? "" : "s"} after you sign`, reached >= 5],
  ];

  let body: ReactNode = null;
  if (step === 0) {
    body = (
      <div className="wz-step start">
        <img className="mascot" src={heroUrl} alt="" aria-hidden="true" style={{ width: "min(280px, 80%)", height: "auto", alignSelf: "center" }} />
        <h1 className="big">Welcome to LG1.</h1>
        <p className="lead">In about two minutes you will have a smart account, and an agent key that can only spend inside limits you set. You stay in control the whole time.</p>
        <ul className="pills">
          <li style={{ background: "var(--t-blue)" }}>Free to open</li>
          <li style={{ background: "var(--t-gold)" }}>{netShort} test funds</li>
          <li style={{ background: "var(--t-mint)" }}>Revoke any time</li>
        </ul>
        {onDemo && (
          <div className="demo-pass">
            <b>Just looking?</b>
            <div className="acts">
              <button className="btn blue" disabled={busy !== ""} onClick={() => run("demo", onDemo)}>I'm a judge, let me in</button>
              <button className="btn light" disabled={busy !== ""} onClick={() => run("demo", onDemo)}>Use demo wallet</button>
              <button className="btn light" disabled={busy !== ""} onClick={() => run("demo", onDemo)}>Skip for demo</button>
            </div>
            <span className="fine">Opens the full dashboard on a funded preprod wallet, view only. No sign-in.</span>
          </div>
        )}
        {!account && <p className="fine">Already set up? <a href="#sign-in" onClick={(e) => { e.preventDefault(); go(2); }}>Sign in</a></p>}
      </div>
    );
  } else if (step === 1) {
    body = (
      <div className="wz-step">
        <h1>Connect an agent</h1>
        <p className="mu">Your agent gets a key of its own that can only spend inside the limits you set. It never holds your wallet key.</p>
        <div className="field">
          <label htmlFor="agentname" className="label">Agent name</label>
          <input id="agentname" type="text" maxLength={41} value={newName} placeholder={`agent-${(o?.agents.length ?? 0) + 1}`} onChange={(e) => setNewName(e.target.value.toLowerCase())} />
        </div>
        <div className="facts">
          <div><span>Key</span><b>Made in this browser when you sign</b></div>
          <div><span>Key words</span><b>Shown once at the end</b></div>
        </div>
      </div>
    );
  } else if (step === 2) {
    const wallets = installedWallets();
    body = (
      <div className="wz-step">
        <h1>Connect your wallet</h1>
        <p className="mu">This wallet becomes the owner. It can always override, pause or revoke the agent.</p>
        <div className="wz-wallets">
          {wallets.map((w) => {
            const on = Boolean(account) && walletName === w;
            return (
              <button key={w} className="choice" {...pill(on)} disabled={busy !== ""} onClick={() => signIn(w)}>
                <span>{w}</span><span>{busy === `wallet:${w}` ? "Sign the message in your wallet" : on ? "Connected" : "Connect"}</span>
              </button>
            );
          })}
        </div>
        {wallets.length === 0 && <div className="notice">No CIP-30 wallet is installed in this browser. Install Lace or Eternl, then reload this page.</div>}
        <div className="field">
          <label htmlFor="acct" className="label">Account name</label>
          <input id="acct" type="text" maxLength={60} value={accountName} onChange={(e) => setAccountName(e.target.value)} />
        </div>
        <div className="facts">
          <div><span>Owner</span><b>{account ? walletName || "Connected" : "Not connected"}</b></div>
          <div><span>Modules</span><b>agent_rule, recipient allow-list, fee_cap</b></div>
          <div><span>Account fee</span><b>None</b></div>
        </div>
        <p className="fine">Any CIP-30 browser wallet set to {devnet ? "the local devnet" : netName} works. Your wallet signs a one-time message; LG1 never sees your keys.</p>
      </div>
    );
  } else if (step === 3) {
    body = (
      <div className="wz-step">
        <h1>Fund it</h1>
        <p className="mu">Put test ADA in the account. The agent can only ever spend from here, never from your wallet.</p>
        <div className="wz-deposits">
          {DEPOSITS.map((d) => <button key={d} className="choice" {...pill(deposit === d)} onClick={() => { setDeposit(d); setNotice(""); }}>{d} tADA</button>)}
        </div>
        {deposit > 0 && balance !== null && need !== null && balance >= need && <p className="fine">Your wallet holds {tada(balance)} tADA, enough for this deposit with about 76 tADA a vault sets aside and the fees.</p>}
        {fundHelp(need, deposit)}
        <div className="tip">The deposit goes in when you sign at step 6. Tip: later you can keep most funds in a cold treasury and drip them in on a schedule, so the hot account never holds much.</div>
      </div>
    );
  } else if (step === 4) {
    body = (
      <div className="wz-step">
        <h1>Set the agent's limits</h1>
        <div className="row">
          <div className="field">
            <label htmlFor="budget" className="label">Budget (tADA)</label>
            <input id="budget" type="number" min={1} value={budget} onChange={(e) => setBudget(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="period" className="label">Every</label>
            <select id="period" value={period} onChange={(e) => setPeriod(e.target.value as Period)}>
              <option value="hour">Hour</option>
              <option value="day">Day</option>
              <option value="week">Week</option>
            </select>
          </div>
        </div>
        <div className="row">
          <div className="field">
            <label htmlFor="cosign" className="label">Ask me first above (tADA)</label>
            <input id="cosign" type="number" min={0} value={cosign} onChange={(e) => setCosign(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="expiry" className="label">Key expires after</label>
            <select id="expiry" value={expiryDays} onChange={(e) => setExpiryDays(Number(e.target.value))}>
              <option value={1}>1 day</option>
              <option value={7}>7 days</option>
              <option value={30}>30 days</option>
            </select>
          </div>
        </div>
        <PayeePicker payees={payees} setPayees={setPayees} />
        <div className="check">
          <input id="alert" type="checkbox" disabled />
          <label htmlFor="alert">Alert me when the agent spends fast <span className="mu">(comes with the hosted plan)</span></label>
        </div>
      </div>
    );
  } else if (step === 5) {
    const feeLine = live.chain?.fee ? `${live.chain.fee.rateBps} bps on agent payments, min ${tada(live.chain.fee.floor)} tADA` : "Read from the chain at signing";
    body = (
      <div className="wz-step">
        <h1>Review and sign</h1>
        <div className="gold-box">Your agent may spend up to {budget} tADA every {period}, fees included. It may pay {payeeText}. Anything above {cosign} tADA waits for your signature. You can override, pause or revoke at any time.</div>
        <div className="facts">
          <div><span>Deposit</span><b>{deposit} tADA, plus a {FLOAT_ADA} tADA float for the agent</b></div>
          <div><span>Key expires</span><b>{expiryDays} day{expiryDays === 1 ? "" : "s"} after you sign</b></div>
          <div><span>Protocol fee</span><b>{feeLine}</b></div>
          <div><span>Anything else</span><b>Needs your signature</b></div>
        </div>
        <p className="fine">{o?.fleet ? "Four" : o?.protocol ? "Five" : "Six"} signatures store this policy on-chain: {o?.fleet ? "" : "launch your account's fleet the first time, then "}add the agent to the fleet, apply that change, create and fund the vault, publish its reference scripts. The validator enforces it, not this app.</p>
        {!account && <p className="fine">Signing needs your wallet: Connect a wallet to sign takes you to step 3, and your choices stay as they are.</p>}
        <Steps steps={steps} />
      </div>
    );
  } else {
    body = (
      <div className="wz-step start">
        <img className="mascot" src={capsuleUrl} alt="" aria-hidden="true" style={{ width: 180, height: "auto", alignSelf: "center" }} />
        <h1 className="big">Your agent has its key.</h1>
        <p className="lead">{chain === "done"
          ? `${accountName} is live with ${deposit} tADA. Give your agent its key words below. It can spend only inside the limits you set.`
          : `Give your agent its key words below. Your wallet now asks for each signature that stores the policy on chain; the vault goes live with ${deposit} tADA once they land, and you can open the dashboard meanwhile.`}</p>
        <Steps steps={steps} />
        {chain === "error" && <button className="btn lg" onClick={() => void retryChain()}>Try the signatures again</button>}
        {made ? (
          <div className="secret" style={{ alignSelf: "stretch" }}>
            <b>Key words for {made.agent.name}</b>
            <span className="mu">Shown once. LG1 keeps neither the key words nor the agent token. Save them where only your agent can read them.</span>
            <pre data-key-words>{made.words.join(" ")}</pre>
            <span className="label">Agent token</span>
            <pre data-agent-token>{made.token}</pre>
            <div className="acts">
              <Copy text={made.words.join(" ")} label="Copy key words" />
              <Copy text={made.token} label="Copy token" />
              <Download text={JSON.stringify({ agent: made.agent.name, keyWords: made.words.join(" "), token: made.token }, null, 2)} file={`lg1-${made.agent.name}-key.json`} />
            </div>
          </div>
        ) : null}
        <div className="acts">
          <button className="btn lg blue" onClick={onDone}>Open the dashboard</button>
          <button className="btn lg" disabled={chain === "running"} onClick={() => { setMade(null); setKey(null); setNewName(""); setDeposit(0); go(1); }}>Run the wizard again</button>
        </div>
      </div>
    );
  }

  const done = step === 6;
  const pct = `${Math.round((100 * step) / 6)}%`;
  return (
    <div className="sky wz">
      <header className="wz-top">
        <Wordmark />
        <div className="right">
          <span className="mu">{done ? "Setup complete" : `Step ${step + 1} of 6`}</span>
          {!done && (onDemo
            ? <button className="btn sm" disabled={busy !== ""} onClick={() => run("demo", onDemo)}>Skip for demo</button>
            : <button className="btn sm" onClick={onDone}>See the dashboard</button>)}
          <button className="btn sm" disabled={chain === "running"} onClick={restart}>Start over</button>
        </div>
      </header>
      <div className="wz-body">
        <nav className="wz-rail" aria-label="Setup steps">
          {LABELS.map((l, i) => {
            const open = i <= reached && !busy;
            const cls = [i === step ? "cur" : "", i < step || done ? "done" : "", i <= reached ? "open" : ""].join(" ");
            return (
              <button key={l} className={cls} disabled={!open} aria-current={i === step ? "step" : undefined} onClick={() => { if (open && !done) { setStep(i); setNotice(""); } }}>
                <span className="n">{i + 1}</span><span>{l}</span>
              </button>
            );
          })}
        </nav>
        <div className="wz-dots" aria-hidden="true">
          {LABELS.map((l, i) => <i key={l} className={i === step ? "cur" : i < step || done ? "done" : ""} />)}
        </div>
        <main className="wz-main">
          {body}
          {notice && <div role="status" className="notice">{notice}</div>}
          {!done && (
            <div className="wz-nav">
              <button className="btn lg" disabled={step === 0 || busy !== ""} onClick={() => go(step - 1)}>Back</button>
              <button className="next" disabled={busy !== ""} onClick={next}>
                {busy === "sign" ? "Signing" : !account && step === 5 ? "Connect a wallet to sign" : NEXT_LABEL[step]}
              </button>
            </div>
          )}
          <div className="wz-progress">
            <div className="meta"><span>{done ? "Setup complete" : `Step ${step + 1} of 6`}</span><span>{pct} done</span></div>
            <div className="bar" role="img" aria-label="Setup progress"><i style={{ width: pct }} /></div>
            <p>Up next: {UP_NEXT[step]}</p>
          </div>
        </main>
        <aside className="wz-aside" aria-label="Your setup so far">
          <div className="label" style={{ letterSpacing: ".08em" }}>Your setup so far</div>
          {setup.map(([k, v, ok]) => (
            <div className="item" key={k}><span>{k}</span><b className={ok && v ? "" : "not"}>{ok && v ? v : "Not yet"}</b></div>
          ))}
          <div className="item"><span>Network</span><b>{network}</b></div>
          <img className="mascot" src={rocketUrl} alt="" aria-hidden="true" style={{ width: 110, height: "auto", alignSelf: "flex-end" }} />
        </aside>
      </div>
    </div>
  );
}

function PayeePicker({ payees, setPayees }: { payees: Payee[]; setPayees: (p: Payee[]) => void }) {
  const [name, setName] = useState("");
  const [address, setAddress] = useState("");
  const [fail, setFail] = useState("");
  function add() {
    const a = address.trim();
    if (!name.trim()) return setFail("Name the payee.");
    if (!/^addr(_test)?1[0-9a-z]{20,}$/.test(a)) return setFail("Paste a Cardano address that starts with addr_test1.");
    if (payees.some((p) => p.address === a)) return setFail("That address is already listed.");
    setPayees([...payees, { name: name.trim(), address: a }]);
    setName("");
    setAddress("");
    setFail("");
  }
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div className="label">Who the agent may pay</div>
      <div className="pills">
        <span className="choice pill locked" aria-pressed="true" title="The agent's float is always allowed">Agent's float · always</span>
        {payees.map((p) => (
          <button key={p.address} className="choice pill" aria-pressed="true" onClick={() => setPayees(payees.filter((x) => x.address !== p.address))} aria-label={`Remove ${p.name}`}>{p.name} ×</button>
        ))}
      </div>
      <div className="payee-add">
        <div className="field small"><label htmlFor="pname" className="label">Payee name</label><input id="pname" value={name} onChange={(e) => setName(e.target.value)} placeholder="Vendor A" /></div>
        <div className="field small addr"><label htmlFor="paddr" className="label">Address</label><input id="paddr" className="mono" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="addr_test1…" /></div>
        <button className="btn sq raised" type="button" onClick={add}>Add payee</button>
      </div>
      {fail && <p className="fine" role="status" style={{ color: "#FFB4B4" }}>{fail}</p>}
    </div>
  );
}
