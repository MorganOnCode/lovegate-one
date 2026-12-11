import { KoiosProvider, type NetworkInput, output, type Signer, TxBuilder, validity } from "@meshsdk/core";

import { addressSeesTx, type ChainProvider } from "../node.js";
import { absentOrUnknown, signCallKeepingReserve } from "./live-round.js";

/** How long a call payment stays valid, in one-second slots: as long as a refill (SPEND_TTL_MS). */
export const CALL_VALIDITY_SLOTS = 600;

/**
 * The live agent's payment for one call: built from one read of the float's
 * outputs, valid until `CALL_VALIDITY_SLOTS` after the chain tip `tipSlot`,
 * checked to keep the reserve, then signed by the agent's wallet. A build
 * from that read is a data-only snapshot with nothing to sign with, so the
 * wallet is named as the signer; without it Mesh refuses to sign. The
 * validity end lets a payment whose answer was lost be shown absent later.
 */
export async function checkedCallPayment(
  chain: { network: NetworkInput; provider: ChainProvider },
  wallet: Signer & Parameters<TxBuilder["readPayer"]>[0],
  seller: string,
  price: bigint,
  tipSlot: number,
) {
  const builder = new TxBuilder({ network: chain.network, provider: chain.provider });
  const payer = await builder.readPayer(wallet);
  return signCallKeepingReserve(
    payer,
    price,
    () =>
      builder.build(
        [
          output({ address: seller, value: [{ unit: "lovelace", quantity: price.toString() }] }),
          validity({ invalidHereafter: tipSlot + CALL_VALIDITY_SLOTS }),
        ],
        { payer },
      ),
    (built) => built.sign({ signers: wallet }),
  );
}

/**
 * One transaction's own lookup: true when it answers with that transaction,
 * false only when the provider says plainly that there is none (a 404 for
 * its path; on Koios, an empty answer to tx_info for that one hash), null
 * for anything else. Mesh's fetchTxInfo also reads the outputs path, so its
 * 404 could come from that second read; it is not used.
 */
export async function txLookup(provider: ChainProvider, txHash: string): Promise<boolean | null> {
  try {
    if (provider instanceof KoiosProvider) {
      const rows = (await provider.post("tx_info", { _tx_hashes: [txHash] })) as { tx_hash?: unknown }[];
      if (!Array.isArray(rows)) return null;
      return rows.length === 0 ? false : rows.some((r) => r?.tx_hash === txHash) ? true : null;
    }
    const tx = (await provider.get(`txs/${txHash}`)) as { hash?: unknown } | undefined;
    return tx?.hash === txHash ? true : null;
  } catch (err) {
    return provider instanceof KoiosProvider ? null : absentOrUnknown(err);
  }
}

/**
 * Whether a held refill is on chain where the agent's next decision reads:
 * true once its own lookup finds it and both the float's and the vault's
 * address indexes have taken it in (its outputs listed, or, once spent, its
 * history naming it); false only for that lookup's plain "none"; null for
 * anything else, which proves nothing.
 */
export async function refillSeen(
  provider: ChainProvider,
  txHash: string,
  vault: { address: string; deployment: { float: string } },
): Promise<boolean | null> {
  const found = await txLookup(provider, txHash);
  if (found !== true) return found;
  try {
    return (await addressSeesTx(provider, vault.deployment.float, txHash)) && (await addressSeesTx(provider, vault.address, txHash)) ? true : null;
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
