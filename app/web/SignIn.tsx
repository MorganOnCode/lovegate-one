import { useState } from "react";

import { BrowserWallet } from "@meshsdk/core";

import { api, type Account } from "./api";
import { Icon } from "./brand";
import { errorText, installedWallets } from "./ui";

/** LG1's wallet sign-in: the wallet signs a one-time message from the server. */
export async function walletSignIn(name: string): Promise<Account> {
  const wallet = await BrowserWallet.enable(name);
  const address = await wallet.getChangeAddress();
  const challenge = await api<{ nonce: string; message: string }>("/api/session/nonce", { method: "POST", body: JSON.stringify({ address }) });
  const signed = await wallet.signData(challenge.message, address);
  return api<Account>("/api/session", { method: "POST", body: JSON.stringify({ address, nonce: challenge.nonce, signature: signed.signature, key: signed.key }) });
}

/**
 * Sign-in for people already in the app. Nothing in LG1 waits on it: the
 * wizard and the dashboard open signed out, and only a step that signs on
 * chain or reads an owner's own record needs a session.
 */
export function SignInPage({ setWalletName, onSignedIn }: { setWalletName: (n: string) => void; onSignedIn: (a: Account) => Promise<void> }) {
  const [busy, setBusy] = useState("");
  const [fail, setFail] = useState("");
  const wallets = installedWallets();
  async function sign(name: string) {
    setBusy(name);
    setFail("");
    try {
      const me = await walletSignIn(name);
      setWalletName(name);
      await onSignedIn(me);
    } catch (e) {
      setFail(errorText(e, "Sign-in failed"));
    } finally {
      setBusy("");
    }
  }
  return (
    <div className="page">
      <h1>Sign in</h1>
      <p className="lede">Sign in to see your own account, vaults and approvals.</p>
      <section className="panel" aria-labelledby="signin-wallet">
        <h2 id="signin-wallet">With a Cardano wallet</h2>
        <p className="mu">Your wallet signs a one-time message. There is no password, and LG1 never sees your keys.</p>
        <div className="acts">
          {wallets.map((name) => (
            <button key={name} className="btn blue" disabled={busy !== ""} onClick={() => sign(name)}>
              <Icon name="wallet" size={16} />{busy === name ? "Sign the message in your wallet" : `Sign in with ${name.charAt(0).toUpperCase()}${name.slice(1)}`}
            </button>
          ))}
        </div>
        {wallets.length === 0 && <p className="mu">No CIP-30 wallet is installed in this browser. Install Lace or Eternl, then reload this page.</p>}
        {fail && <div role="alert" className="err">{fail}</div>}
      </section>
      {/* Email sign-in with a one-time code goes here, as a second panel beside the wallet one. */}
    </div>
  );
}
