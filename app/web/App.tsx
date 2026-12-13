import { useEffect, useState } from "react";
import { NavLink, Navigate, Route, Routes, useLocation, useNavigate } from "react-router-dom";

import { entryFor } from "../src/shared/session";
import { api, type Account, type Config } from "./api";
import { Icon, Mark, Wordmark } from "./brand";
import { useLive } from "./data";
import { ActivityPage, AgentsPage, ApprovalsPage, DashboardPage, PlanPage, SessionsPage, SettingsPage } from "./Screens";
import { SignInPage } from "./SignIn";
import { short } from "./ui";
import { Wizard } from "./Wizard";

const CRUMBS: Record<string, string> = {
  "/": "Dashboard",
  "/sessions": "Sessions",
  "/approvals": "Approvals",
  "/activity": "Activity trail",
  "/agents": "Agents",
  "/plan": "Plan and billing",
  "/settings": "Settings",
  "/signin": "Sign in",
};

export function App() {
  const [account, setAccount] = useState<Account | null>(null);
  const [checked, setChecked] = useState(false);
  const [demo, setDemo] = useState(false);
  const [config, setConfig] = useState<Config | null>(null);
  const [walletName, setWalletNameState] = useState(() => {
    try { return localStorage.getItem("lg1.wallet") ?? ""; } catch { return ""; }
  });
  // Once the wizard is open it stays until its last step's "Open the dashboard",
  // so funding the vault at step 6 does not jump past step 7.
  const [wizard, setWizard] = useState<number | null>(null);
  // The address /app/ opens the wizard once, on the first load, for a visitor
  // without a vault; after that only /setup opens it.
  const [decided, setDecided] = useState(false);
  // The wizard closes once the address has left /setup, so the effect below does not reopen it on the old address.
  const [closing, setClosing] = useState(false);
  const live = useLive(account ? config : null, Boolean(account));
  const location = useLocation();
  const nav = useNavigate();

  useEffect(() => {
    api<Config>("/api/config").then(setConfig).catch(() => setConfig(null));
    api<{ account: Account | null; demo?: boolean }>("/api/session")
      .then((r) => { setAccount(r.account); setDemo(Boolean(r.demo)); })
      .catch(() => setAccount(null))
      .finally(() => setChecked(true));
  }, []);

  const setWalletName = (n: string) => {
    setWalletNameState(n);
    try { localStorage.setItem("lg1.wallet", n); } catch { /* storage blocked */ }
  };

  const o = live.overview;
  const ready = checked && (!account || o !== null || live.error !== "");
  // The demo wallet has no vault of its own to set up; its visitors came to see the dashboard.
  const entry = demo ? "dashboard" : entryFor({ signedIn: Boolean(account), vaults: o?.vaults.length ?? 0 });
  useEffect(() => {
    if (closing && location.pathname !== "/setup") {
      setWizard(null);
      setClosing(false);
    }
  }, [closing, location.pathname]);
  useEffect(() => {
    if (!ready || wizard !== null) return;
    // Opening at /setup also spends the one automatic opening, so leaving the wizard for / does not reopen it.
    setDecided(true);
    if (location.pathname === "/setup") return setWizard(account ? 1 : 0);
    if (decided) return;
    if (entry === "wizard" && location.pathname === "/") setWizard(account ? 1 : 0);
  }, [ready, wizard, entry, decided, location.pathname, account]);

  const opening = location.pathname === "/setup" || (!decided && entry === "wizard" && location.pathname === "/");
  if (wizard === null && (!ready || opening)) {
    return <div className="boot sky"><Mark size={44} /></div>;
  }

  // Every demo button lands on the dashboard at once, signed in to the shared view-only wallet.
  const enterDemo = config?.demo ? async () => {
    const r = await api<{ account: Account }>("/api/session/demo", { method: "POST" });
    setAccount(r.account);
    setDemo(true);
    setClosing(true);
    nav("/");
  } : undefined;
  const leaveDemo = async () => {
    await api("/api/session", { method: "DELETE" });
    setAccount(null);
    setDemo(false);
    nav("/signin");
  };

  if (wizard !== null) {
    return (
      <Wizard
        key={wizard}
        config={config}
        account={account}
        live={live}
        walletName={walletName}
        setWalletName={setWalletName}
        startAt={wizard}
        onDemo={enterDemo}
        onSignedIn={async (me) => {
          setAccount(me);
          const fresh = await api<{ vaults: unknown[] }>("/api/overview");
          // A returning owner with a live vault skips the rest of the setup.
          if (fresh.vaults.length > 0) {
            setClosing(true);
            nav("/");
          }
        }}
        onDone={() => {
          setClosing(true);
          nav("/");
        }}
      />
    );
  }

  const signedIn = async (me: Account) => {
    setAccount(me);
    const fresh = await api<{ vaults: unknown[] }>("/api/overview");
    if (fresh.vaults.length > 0) nav("/");
    else nav("/setup");
  };
  const pending = live.approvals.filter((a) => a.status === "open").length;
  return (
    <div className="sky shell">
      <aside className="side">
        <Wordmark />
        <nav aria-label="Sections">
          <Item to="/" icon="home">Dashboard</Item>
          <Item to="/sessions" icon="allowance">Sessions</Item>
          <Item to="/approvals" icon="approvals" count={pending}>Approvals</Item>
          <Item to="/activity" icon="activity">Activity trail</Item>
          <Item to="/agents" icon="agents">Agents</Item>
          <Item to="/plan" icon="plan">Plan and billing</Item>
          <Item to="/settings" icon="settings">Settings</Item>
        </nav>
        <div className="side-foot">
          <div className="net">
            <div><span className={config?.chainWrites ? "dotok" : "dotwarn"} aria-hidden="true" />{config?.network === "devnet" ? "Local devnet" : `Cardano ${config?.network ? config.network.charAt(0).toUpperCase() + config.network.slice(1) : "Preprod"}`}</div>
            <span>Test funds only</span>
          </div>
          <a className="site" href="/skill.md">Agent skill file</a>
          <a className="site" href="https://lovegate.one/">lovegate.one</a>
        </div>
      </aside>
      <div className="content">
        <div className="topbar">
          <div className="crumb"><span>Home</span><span aria-hidden="true">›</span><b>{CRUMBS[location.pathname] ?? "Dashboard"}</b></div>
          {account && demo
            ? <span className="acts"><span className="owner" title={account.address}>Demo wallet · {short(account.address)} · view only</span><button className="btn light sm" onClick={leaveDemo}>Connect your own wallet</button></span>
            : account
            ? <span className="owner" title={account.address}>Owner · {short(account.address)}</span>
            : <span className="acts"><button className="btn blue sm" onClick={() => nav("/setup")}>Set up an account</button><button className="btn light sm" onClick={() => nav("/signin")}>Sign in</button></span>}
        </div>
        <main>
          <Routes>
            <Route path="/" element={<DashboardPage config={config} live={live} account={account} walletName={walletName} />} />
            <Route path="/dashboard" element={<DashboardPage config={config} live={live} account={account} walletName={walletName} />} />
            <Route path="/sessions" element={<SessionsPage config={config} live={live} account={account} walletName={walletName} />} />
            <Route path="/approvals" element={<ApprovalsPage config={config} live={live} account={account} walletName={walletName} />} />
            <Route path="/activity" element={<ActivityPage config={config} live={live} account={account} walletName={walletName} />} />
            <Route path="/agents" element={<AgentsPage config={config} live={live} account={account} walletName={walletName} />} />
            <Route path="/plan" element={<PlanPage config={config} live={live} account={account} walletName={walletName} />} />
            <Route path="/settings" element={account
              ? <SettingsPage account={account} onAccount={setAccount} onOut={() => { setAccount(null); setDemo(false); nav("/"); }} walletName={walletName} setWalletName={setWalletName} />
              : <SignInPage setWalletName={setWalletName} onSignedIn={signedIn} />} />
            <Route path="/signin" element={account ? <Navigate to="/" replace /> : <SignInPage setWalletName={setWalletName} onSignedIn={signedIn} />} />
            <Route path="/budget" element={<Navigate to="/sessions" replace />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </main>
      </div>
    </div>
  );
}

function Item({ to, icon, count, children }: { to: string; icon: string; count?: number; children: string }) {
  return (
    <NavLink to={to} end={to === "/"} className={({ isActive }) => (isActive ? "on" : "")}>
      <Icon name={icon} />
      <span>{children}</span>
      {count ? <span className="count" aria-label={`${count} waiting`}>{count}</span> : null}
    </NavLink>
  );
}
