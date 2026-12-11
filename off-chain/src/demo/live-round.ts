// What the live demo agent does in a round, apart from the chain reads that
// decide it, so the order of its choices can be checked on its own.

import { type BuiltTx, core, type MeshWallet, output, resolveTxHash, SLOT_CONFIG_NETWORK, slotToBeginUnixTime, type TxBuilder, validity } from "@meshsdk/core";

export const ADA = 1_000_000n;

// The float pays each refill's own network fee and change (about 3.3 test ADA
// on preprod, fee bound included). A call that would leave less strands it:
// once an unanswered co-sign request expires, no refill can be built at all.
export const FLOAT_FEE_RESERVE = 4n * ADA;

// The most a call's payment can cost in network fee: it is a plain wallet
// transaction with no scripts, so at most minFeeA * maxTxSize + minFeeB.
// Preprod's parameters (44, 16384, 155381) give 0.876277 ADA; a call
// measured on the live float cost 0.17 ADA.
export const PAYMENT_FEE_BOUND = 1n * ADA;

export type RoundStep = "probe-frozen" | "wait-for-owner" | "refill-reserve" | "ask-cosign" | "buy";

export function roundStep(s: { frozen: boolean; waiting: boolean; round: number; cosignEvery: number; float: bigint; price: bigint }): RoundStep {
  if (s.frozen) return "probe-frozen";
  if (s.waiting) return "wait-for-owner";
  if (s.float < s.price + PAYMENT_FEE_BOUND + FLOAT_FEE_RESERVE) return "refill-reserve";
  if ((s.round - 2) % s.cosignEvery === 0) return "ask-cosign";
  return "buy";
}

/** Whether paying `price` with a built payment's `fee` leaves the float its reserve. */
export function keepsReserve(float: bigint, price: bigint, fee: bigint): boolean {
  return float - price - fee >= FLOAT_FEE_RESERVE;
}

/**
 * Build a call's payment to `to` from one read of the float's outputs and
 * sign it with the agent's wallet only when those outputs, less the price
 * and the built payment's own fee, keep the reserve. The build is given that
 * read as data, so it holds no signer of its own: the wallet signs it by name.
 */
export async function signCallKeepingReserve(
  builder: TxBuilder,
  wallet: MeshWallet,
  to: string,
  price: bigint,
): Promise<{ signed: BuiltTx } | { refused: { held: bigint; fee: bigint } }> {
  const payer = await builder.readPayer(wallet);
  const held = payer.utxos.reduce((sum, u) => sum + u.value.lovelace, 0n);
  // A payment with an end of validity can be known to have lapsed (settle).
  const parts = [output({ address: to, value: [{ unit: "lovelace", quantity: price.toString() }] }), validity({ until: Date.now() + PAYMENT_TTL_MS })];
  const built = await builder.build(parts, { payer });
  const fee = BigInt(built.fee);
  if (!keepsReserve(held, price, fee)) return { refused: { held, fee } };
  await built.sign({ signers: wallet });
  return { signed: built };
}

/**
 * The refill to ask for when the float is near its reserve: the co-sign
 * amount, and never less than a call with its fee plus the reserve, so it is
 * positive whatever the co-sign amount (zero included); cut to what the
 * budget left can pay with its protocol fee (`outflowOf`, the vault's quote),
 * as long as it is still that least refill. Null when no such refill fits. Whether it needs the owner is the quote's to say.
 */
export async function reserveRefill(
  s: { cosignAbove: bigint; price: bigint; budgetLeft: bigint },
  outflowOf: (amount: bigint) => Promise<bigint>,
): Promise<bigint | null> {
  const least = s.price + PAYMENT_FEE_BOUND + FLOAT_FEE_RESERVE;
  const wanted = s.cosignAbove > least ? s.cosignAbove : least;
  if ((await outflowOf(wanted)) <= s.budgetLeft) return wanted;
  // The fee on the whole budget left is at least the fee on any smaller amount.
  const most = s.budgetLeft - ((await outflowOf(s.budgetLeft)) - s.budgetLeft);
  // The float also pays the refill's own network fee, so less than the least
  // refill could leave it unable to pay a call while spending the last budget.
  return most >= least && (await outflowOf(most)) <= s.budgetLeft ? most : null;
}

/**
 * Follow a refill the agent sent until it lands, in the lines the console's
 * status feed reads (live-status.ts), the same for every refill the agent
 * sends: its hash, amount and protocol fee once sent; landed once the chain
 * shows it; and, when it is not seen in time, its outcome unknown, never a
 * refusal. True once it landed.
 */
export async function landRefill(
  log: (line: string) => void,
  wait: (txHash: string) => Promise<void>,
  r: { txHash: string; amount: bigint; fee: bigint },
  ada: (q: bigint) => string,
): Promise<boolean> {
  log(`refilling the float with ${ada(r.amount)} from the vault, fee ${ada(r.fee)}: ${r.txHash}`);
  try {
    await wait(r.txHash);
  } catch (err) {
    console.error(err);
    log(`sent a refill of the float (${r.txHash}) but did not see it land in time; no payment this round`);
    return false;
  }
  log(`refilled the float from the vault: ${r.txHash}`);
  return true;
}

const PAYMENT_TTL_MS = 10 * 60_000;

// After a transaction's end of validity, how long a public indexer may still
// lag before "not on chain" is taken as never: the margin Mesh's plans use.
export const LAPSE_MARGIN_MS = 10 * 60_000;

/**
 * A transaction this agent handed to the provider whose landing it has not
 * seen: its hash, and the time from which it can no longer land (null when
 * it has no end of validity). Kept on disk from just before the submit until
 * its outcome is known, so neither a failed read nor a restart lets the agent
 * spend the same float or vault outputs a second time.
 */
export type Unsettled = { txHash: string; until: number | null };

/** The record of a preprod transaction about to be submitted, from its bytes. */
export function unsettledOf(cbor: string): Unsettled {
  const ttl = core.deserializeTx(cbor).body().ttl();
  return { txHash: resolveTxHash(cbor), until: ttl === undefined ? null : slotToBeginUnixTime(Number(ttl), SLOT_CONFIG_NETWORK.preprod) };
}

/**
 * Whether an unsettled transaction has landed, can no longer land, or is
 * still open. A read that fails throws, and the transaction stays unsettled.
 */
export async function settle(u: Unsettled, onChain: (txHash: string) => Promise<boolean>, now: number): Promise<"landed" | "lapsed" | "open"> {
  if (await onChain(u.txHash)) return "landed";
  return u.until !== null && now >= u.until + LAPSE_MARGIN_MS ? "lapsed" : "open";
}
