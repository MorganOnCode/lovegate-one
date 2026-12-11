// What the live demo agent does in a round, apart from the chain reads that
// decide it, so the order of its choices can be checked on its own.

export const ADA = 1_000_000n;

// The float pays each refill's own network fee and change (about 3.3 test ADA
// on preprod, fee bound included). A call that would leave less strands it:
// once an unanswered co-sign request expires, no refill can be built at all.
export const FLOAT_FEE_RESERVE = 4n * ADA;

export type RoundStep = "probe-frozen" | "wait-for-owner" | "refill-reserve" | "ask-cosign" | "buy";

export function roundStep(s: { frozen: boolean; waiting: boolean; round: number; cosignEvery: number; float: bigint; price: bigint }): RoundStep {
  if (s.frozen) return "probe-frozen";
  if (s.waiting) return "wait-for-owner";
  if (s.float < s.price + FLOAT_FEE_RESERVE) return "refill-reserve";
  if ((s.round - 2) % s.cosignEvery === 0) return "ask-cosign";
  return "buy";
}

/**
 * The refill a round asks for when the float is near its reserve: back up to
 * the float's target, and never less than a call plus the reserve, so it is
 * positive whatever the owner's co-sign threshold (zero included). Whether
 * it needs the owner is the vault's own quote: the refill plus its fee
 * against that threshold.
 */
export function reserveRefill(float: bigint, target: bigint, price: bigint): bigint {
  const toTarget = target - float;
  const least = price + FLOAT_FEE_RESERVE;
  return toTarget > least ? toTarget : least;
}
