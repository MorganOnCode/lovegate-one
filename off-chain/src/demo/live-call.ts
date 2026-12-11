import { KoiosProvider, type NetworkInput, output, type Signer, TxBuilder } from "@meshsdk/core";

import type { ChainProvider } from "../node.js";
import { absentOrUnknown, signCallKeepingReserve } from "./live-round.js";

/**
 * The live agent's payment for one call: built from one read of the float's
 * outputs, checked to keep the reserve, then signed by the agent's wallet. A
 * build from that read is a data-only snapshot with nothing to sign with, so
 * the wallet is named as the signer; without it Mesh refuses to sign.
 */
export async function checkedCallPayment(
  chain: { network: NetworkInput; provider: ChainProvider },
  wallet: Signer & Parameters<TxBuilder["readPayer"]>[0],
  seller: string,
  price: bigint,
) {
  const builder = new TxBuilder({ network: chain.network, provider: chain.provider });
  const payer = await builder.readPayer(wallet);
  return signCallKeepingReserve(
    payer,
    price,
    () => builder.build([output({ address: seller, value: [{ unit: "lovelace", quantity: price.toString() }] })], { payer }),
    (built) => built.sign({ signers: wallet }),
  );
}

/**
 * Whether a held refill is on chain where the agent's next decision reads:
 * true once a lookup of that one transaction answers with its own hash and
 * both the float's and the vault's address views list its outputs; false
 * only for the provider's explicit 404 for that transaction; null for
 * anything else (a failed read, an empty or other answer, or an address view
 * still behind), which proves nothing. Mesh's fetchTxInfo also reads the
 * transaction's outputs, so its 404 could come from that second read: the
 * lookup here is the transaction's own path. Koios has no such path; there a
 * refill can be seen landing but is never shown absent.
 */
export async function refillSeen(
  provider: Pick<ChainProvider, "get" | "fetchTxInfo" | "fetchAddressUTxOs">,
  txHash: string,
  vault: { address: string; deployment: { float: string } },
): Promise<boolean | null> {
  const koios = provider instanceof KoiosProvider;
  let tx: { hash?: unknown } | undefined;
  try {
    tx = koios ? await provider.fetchTxInfo(txHash) : await provider.get(`txs/${txHash}`);
  } catch (err) {
    return koios ? null : absentOrUnknown(err);
  }
  if (tx?.hash !== txHash) return null;
  try {
    const lists = async (address: string) => (await provider.fetchAddressUTxOs(address)).some((u) => u.input.txHash === txHash);
    return (await lists(vault.deployment.float)) && (await lists(vault.address)) ? true : null;
  } catch {
    return null;
  }
}

/** The chain tip's slot: the clock a transaction's validity end is in. */
export async function chainSlot(provider: Pick<ChainProvider, "get">): Promise<number> {
  const slot =
    provider instanceof KoiosProvider
      ? Number(((await provider.get("tip")) as { abs_slot?: unknown }[])?.[0]?.abs_slot)
      : Number(((await provider.get("blocks/latest")) as { slot?: unknown })?.slot);
  if (!Number.isSafeInteger(slot)) throw new Error("the chain tip's slot could not be read");
  return slot;
}

/** Whether a payment is on chain: its own lookup answers with its hash. Anything else is not yet known. */
export async function paymentSeen(provider: Pick<ChainProvider, "get" | "fetchTxInfo">, txHash: string): Promise<boolean> {
  try {
    const tx = provider instanceof KoiosProvider ? await provider.fetchTxInfo(txHash) : await provider.get(`txs/${txHash}`);
    return (tx as { hash?: unknown } | undefined)?.hash === txHash;
  } catch {
    return false;
  }
}
