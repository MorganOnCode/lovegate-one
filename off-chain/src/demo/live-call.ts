import { KoiosProvider, type NetworkInput, output, type Signer, TxBuilder, validity } from "@meshsdk/core";

import { addressReflects, type ChainProvider } from "../node.js";
import { absentOrUnknown, type RefillHold, type Seen, signCallKeepingReserve } from "./live-round.js";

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
 * The live agent's payment for one call, sent through the payment hold: built,
 * checked and signed as `checkedCallPayment` does, on the hold's watched
 * provider, so its hash and validity end are saved before its bytes go to the
 * submitter. A failure after that is an unknown outcome, already held.
 */
export async function sendCallPayment(
  hold: RefillHold,
  chain: { network: NetworkInput; provider: ChainProvider },
  wallet: Signer & Parameters<TxBuilder["readPayer"]>[0],
  seller: string,
  price: bigint,
  tipSlot: number,
  onSigned: (txHash: string) => void = () => {},
) {
  const call = await checkedCallPayment({ network: chain.network, provider: hold.watch(chain.provider) }, wallet, seller, price, tipSlot);
  if ("refused" in call) return call;
  const payment = call.signed;
  // Signed, not yet sent: the panel's Signed stage is this moment.
  onSigned(payment.txHash);
  return hold.send(() => payment.submit().then(() => ({ status: "submitted" as const, txHash: payment.txHash, fee: BigInt(payment.fee) })), {
    amount: price.toString(),
  });
}

/**
 * One transaction's own lookup: true when it answers with that transaction
 * and its scripts passed, "failed" when it is on chain with failed scripts
 * (only its collateral moved), false only when the provider says plainly
 * that there is none (a 404 for its path; on Koios, an empty answer to
 * tx_info for that one hash), null for anything else, a missing validity
 * included. Mesh's fetchTxInfo also reads the outputs path, so its 404 could
 * come from that second read; it is not used.
 */
export async function txLookup(provider: ChainProvider, txHash: string): Promise<Seen> {
  const valid = (v: unknown): Seen => (v === true ? true : v === false ? "failed" : null);
  try {
    if (provider instanceof KoiosProvider) {
      const rows = (await provider.post("tx_info", { _tx_hashes: [txHash] })) as { tx_hash?: unknown; valid_contract?: unknown }[];
      if (!Array.isArray(rows)) return null;
      if (rows.length === 0) return false;
      const row = rows.find((r) => r?.tx_hash === txHash);
      return row ? valid(row.valid_contract) : null;
    }
    const tx = (await provider.get(`txs/${txHash}`)) as { hash?: unknown; valid_contract?: unknown } | undefined;
    return tx?.hash === txHash ? valid(tx.valid_contract) : null;
  } catch (err) {
    return provider instanceof KoiosProvider ? null : absentOrUnknown(err);
  }
}

/**
 * Whether a held call payment is on chain where the agent's next payment
 * reads: its own lookup (as txLookup), then the float's spendable outputs
 * past it (see addressReflects); anything unreadable is null.
 */
export async function paymentSeen(provider: ChainProvider, txHash: string, float: string): Promise<Seen> {
  const found = await txLookup(provider, txHash);
  if (found !== true) return found;
  try {
    return (await addressReflects(provider, float, txHash)) ? true : null;
  } catch {
    return null;
  }
}

/**
 * Whether a held refill is on chain where the agent's next decision reads:
 * true once its own lookup finds it and both the float's and the vault's
 * spendable outputs are past it (see addressReflects); false only for that
 * lookup's plain "none"; null for anything else, which proves nothing.
 */
export async function refillSeen(
  provider: ChainProvider,
  txHash: string,
  vault: { address: string; deployment: { float: string } },
): Promise<Seen> {
  const found = await txLookup(provider, txHash);
  if (found !== true) return found;
  try {
    return (await addressReflects(provider, vault.deployment.float, txHash)) && (await addressReflects(provider, vault.address, txHash)) ? true : null;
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
