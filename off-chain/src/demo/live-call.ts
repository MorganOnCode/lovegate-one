import { KoiosProvider, type NetworkInput, output, type Signer, TxBuilder, validity } from "@meshsdk/core";

import { txOutcome } from "../chain-wait.js";
import { addressReflects, type ChainProvider } from "../node.js";
import { type RefillHold, type Seen, signCallKeepingReserve } from "./live-round.js";

/** How long a call payment stays valid, in one-second slots: as long as a refill (SPEND_TTL_MS). */
export const CALL_VALIDITY_SLOTS = 600;

/**
 * The live agent's payment for one call: built from one read of the float's
 * outputs at the provider, valid until `CALL_VALIDITY_SLOTS` after the chain tip `tipSlot`,
 * checked to keep the reserve, then signed by the agent's wallet. A build
 * from that read is a data-only snapshot with nothing to sign with, so the
 * wallet is named as the signer; without it Mesh refuses to sign. The
 * validity end lets a payment whose answer was lost be shown absent later.
 */
export async function checkedCallPayment(
  chain: { network: NetworkInput; provider: ChainProvider },
  wallet: Signer & { getChangeAddress(): Promise<string> },
  seller: string,
  price: bigint,
  tipSlot: number,
) {
  const builder = new TxBuilder({ network: chain.network, provider: chain.provider });
  // The float's outputs as the provider lists them now, not as the wallet
  // read them: Mesh's MeshWallet can answer getUtxos from an earlier read,
  // which still names an output the last payment spent, and the node then
  // refuses the payment as spending spent inputs.
  const changeAddress = await wallet.getChangeAddress();
  const payer = await builder.readPayer({ changeAddress, utxos: await chain.provider.fetchAddressUTxOs(changeAddress) });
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
  wallet: Signer & { getChangeAddress(): Promise<string> },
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
  // What it moves is kept with its hold from before its bytes leave, so a lost answer loses neither.
  return hold.send(() => payment.submit().then(() => ({ status: "submitted" as const, txHash: payment.txHash, fee: BigInt(payment.fee) })), {
    amount: price.toString(),
    fee: BigInt(payment.fee).toString(),
  });
}

/**
 * One transaction's own lookup, as the owner signer reads it (txOutcome):
 * true when it is on chain and its scripts passed, "failed" when it is on
 * chain with failed scripts (only its collateral moved), false only when the
 * provider says plainly that there is none, null for anything else, a
 * validity neither tx_info nor the transaction's own bytes give included.
 */
export async function txLookup(provider: ChainProvider, txHash: string): Promise<Seen> {
  try {
    const outcome = await txOutcome(provider, txHash);
    return outcome === "landed" ? true : outcome === "failed" ? "failed" : false;
  } catch {
    return null;
  }
}

/**
 * Who spent output `ref` (`txHash#index`), as the transaction index says: a
 * transaction hash, null when it is unspent, undefined when it cannot tell
 * (a failed read, or an index that names no spender: Koios says only that
 * it is spent, Yaci nothing). Read after a held transaction's validity
 * ended, it corroborates that the transaction is not on chain: had it
 * landed, its input would be spent by it.
 */
export async function inputSpender(provider: ChainProvider, ref: string): Promise<string | null | undefined> {
  const [tx, index] = [ref.slice(0, 64), Number(ref.slice(65))];
  try {
    if (provider instanceof KoiosProvider) {
      const rows = (await provider.post("utxo_info", { _utxo_refs: [ref], _extended: false })) as { tx_hash?: unknown; tx_index?: unknown; is_spent?: unknown }[];
      const row = Array.isArray(rows) ? rows.find((r) => r?.tx_hash === tx && r.tx_index === index) : undefined;
      return row?.is_spent === false ? null : undefined;
    }
    const t = (await provider.get(`txs/${tx}/utxos`)) as { hash?: unknown; outputs?: { output_index?: unknown; consumed_by_tx?: unknown }[] };
    const out = t?.hash === tx && Array.isArray(t.outputs) ? t.outputs.find((o) => o?.output_index === index) : undefined;
    // Only a transaction hash names a spender: any other value proves nothing.
    const by = out?.consumed_by_tx;
    return typeof by === "string" && /^[0-9a-f]{64}$/.test(by) ? by : by === null ? null : undefined;
  } catch {
    return undefined;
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
