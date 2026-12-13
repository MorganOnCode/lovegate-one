import { addWitnesses, type Cip30WalletApi } from "@meshsdk/core";

// The owner's browser wallet (CIP-30). It signs fleet changes and co-signs
// refills; the console never sees a key.

export type ConnectedWallet = { name: string; api: Cip30WalletApi };

type Cip30Entry = { name?: string; enable(): Promise<Cip30WalletApi> };

function entries(): Record<string, Cip30Entry> {
  return ((window as unknown as { cardano?: Record<string, Cip30Entry> }).cardano ?? {}) as Record<string, Cip30Entry>;
}

export function installedWallets(): string[] {
  return Object.entries(entries())
    .filter(([, w]) => typeof w?.enable === "function")
    .map(([key]) => key);
}

export async function connectWallet(name: string): Promise<ConnectedWallet> {
  const entry = entries()[name];
  if (!entry) throw new Error(`Wallet ${name} not found`);
  return { name, api: await entry.enable() };
}

/**
 * Add the owner's signature to a transaction the agent signed, then submit it
 * through the wallet, or through `fallback` when the wallet cannot submit.
 * The submit route is settled before the wallet is asked to sign, so a wallet
 * never produces a signature that cannot be used. `dispatching` is told just
 * before the signed bytes go to either route: a failure after it may follow
 * a submit that reached the node.
 */
export async function signAndSubmitPartial(
  wallet: ConnectedWallet,
  partialTx: string,
  fallback?: (tx: string) => Promise<string>,
  dispatching: () => void = () => {},
): Promise<string> {
  const submit = wallet.api.submitTx ? (tx: string) => wallet.api.submitTx!(tx) : fallback;
  if (!submit) throw new Error(`${wallet.name} cannot submit transactions and no other route is set`);
  const witnessSet = await wallet.api.signTx(partialTx, true);
  const signed = await addWitnesses(partialTx, witnessSet);
  dispatching();
  return submit(signed);
}

/**
 * After the wallet submitted a co-signed refill. Its queue entry tells the
 * agent the refill still waits, so, as the CLI's co-sign does, it is removed
 * only once the float and the vault both show the request's own transaction
 * (`ready`, given the verified request's hash). A submit whose answer was
 * lost (`answered` undefined) is settled the same way, by that hash. A
 * wallet answer naming another transaction leaves the request's fate
 * unknown, and a removal that fails is reported apart from the refill:
 * either way the entry stays, the agent retires it once the chain settles
 * it, and nothing invites a second signature.
 */
export async function settleWalletCosign(
  request: string,
  answered: string | undefined,
  ready: () => Promise<void>,
  remove: () => Promise<Response>,
  say: (text: string) => void,
): Promise<void> {
  const short = (h: string) => `${h.slice(0, 8)}…${h.slice(-6)}`;
  if (answered !== undefined && answered !== request) {
    return say(`The wallet answered transaction ${short(answered)}, not the request's ${short(request)}: whether the request went is unknown, so it stays in the queue. Check the chain before co-signing it again.`);
  }
  say(
    answered === undefined
      ? `The submit of ${short(request)} got no answer, so it may have gone: it leaves the queue once the float and the vault show it…`
      : `Submitted ${short(request)}; it leaves the queue once the float and the vault show it…`,
  );
  try {
    await ready();
  } catch {
    return say(
      answered === undefined
        ? `The submit of ${short(request)} got no answer and the float and the vault do not show it yet, so whether it went is unknown and it stays in the queue. Do not co-sign it again; the agent retires it once the chain settles it.`
        : `Submitted ${short(request)}, not yet readable at the float and the vault, so it stays in the queue. Do not co-sign it again; the agent retires it once the chain settles it.`,
    );
  }
  let removed: Response;
  try {
    removed = await remove();
  } catch (err) {
    return say(`Co-signed refill ${short(request)} landed, but removing it from the queue got no answer (${(err as Error).message}), so it may still show there. Do not co-sign it again; the agent retires it.`);
  }
  if (!removed.ok) {
    return say(`Co-signed refill ${short(request)} landed, but the queue refused to remove it (status ${removed.status}), so it still shows there. Do not co-sign it again; the agent retires it.`);
  }
  say(`Co-signed refill ${short(request)} landed and left the queue.`);
}
