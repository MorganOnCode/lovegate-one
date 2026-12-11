// What the live demo agent does in a round, apart from the chain reads that
// decide it, so the order of its choices can be checked on its own.

export const ADA = 1_000_000n;

// The float pays each refill's own network fee and change (about 3.3 test ADA
// on preprod, fee bound included). A call that would leave less strands it:
// once an unanswered co-sign request expires, no refill can be built at all.
export const FLOAT_FEE_RESERVE = 4n * ADA;

// The most a call's payment can cost in network fee: it is a plain wallet
// transaction with no scripts, so at most minFeeA * maxTxSize + minFeeB.
// Preprod's parameters (44, 16384, 155381) give 0.876277 ADA.
export const PAYMENT_FEE_BOUND = 1n * ADA;

export type RoundStep = "probe-frozen" | "wait-for-owner" | "refill-reserve" | "ask-cosign" | "buy";

export function roundStep(s: { frozen: boolean; waiting: boolean; round: number; cosignEvery: number; float: bigint; price: bigint }): RoundStep {
  if (s.frozen) return "probe-frozen";
  if (s.waiting) return "wait-for-owner";
  // A call is bought only if the reserve is still whole after its price and fee.
  if (s.float < s.price + PAYMENT_FEE_BOUND + FLOAT_FEE_RESERVE) return "refill-reserve";
  if ((s.round - 2) % s.cosignEvery === 0) return "ask-cosign";
  return "buy";
}

/**
 * The refill a round asks for when the float is near its reserve: back up to
 * the float's target, and never less than a call with its fee plus the
 * reserve, so it is
 * positive whatever the owner's co-sign threshold (zero included). Whether
 * it needs the owner is the vault's own quote: the refill plus its fee
 * against that threshold.
 */
export function reserveRefill(float: bigint, target: bigint, price: bigint): bigint {
  const toTarget = target - float;
  const least = price + PAYMENT_FEE_BOUND + FLOAT_FEE_RESERVE;
  return toTarget > least ? toTarget : least;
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
