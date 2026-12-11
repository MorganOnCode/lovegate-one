// What the live demo agent does in a round, apart from the chain reads that
// decide it, so the order of its choices can be checked on its own.

import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";

import { type BuiltTx, core, type IFetcher, type MeshWallet, output, resolveTxHash, SLOT_CONFIG_NETWORK, slotToBeginUnixTime, type TxBuilder, validity } from "@meshsdk/core";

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

/** What the agent means a submit to be, given before it sends anything. */
export type Intent = { kind: "payment" | "refill"; amount: bigint; fee: bigint };

/**
 * A transaction this agent handed to the provider whose outcome it has not
 * settled, kept on disk from just before the submit, so neither a failed
 * read nor a restart lets the agent spend the same float or vault outputs a
 * second time, and a late confirmation is still counted once.
 */
export type Unsettled = {
  txHash: string;
  /** From when it can no longer land; null when it has no end of validity. */
  until: number | null;
  kind: Intent["kind"];
  amount: string;
  fee: string;
  /** The outputs it spends, as hash#index. */
  inputs: string[];
  /** What it pays, by address and lovelace. */
  outputs: { address: string; lovelace: string }[];
  /** Its confirmation is already in the log: settling it only waits for the address indexes. */
  reported?: boolean;
};

/** The record of a preprod transaction about to be submitted, from its bytes and its intent. */
export function unsettledOf(cbor: string, intent: Intent): Unsettled {
  const body = core.deserializeTx(cbor).body();
  const ttl = body.ttl();
  return {
    txHash: resolveTxHash(cbor),
    until: ttl === undefined ? null : slotToBeginUnixTime(Number(ttl), SLOT_CONFIG_NETWORK.preprod),
    kind: intent.kind,
    amount: intent.amount.toString(),
    fee: intent.fee.toString(),
    inputs: body.inputs().values().map((i) => `${i.transactionId()}#${i.index()}`),
    outputs: body.outputs().map((o) => ({ address: o.address().toBech32(), lovelace: o.amount().coin().toString() })),
  };
}

/** The chain reads settling needs; each throws when the chain cannot be read. */
export type SettleReads = {
  /** The outputs a transaction created, or null when the chain does not show it. */
  outputsOf(txHash: string): Promise<{ address: string; lovelace: bigint }[] | null>;
  /** The outputs an address holds now, as hash#index. */
  utxosAt(address: string): Promise<string[]>;
};

/**
 * Where an unsettled transaction stands, read where the next round reads:
 * - landed: the chain shows every output it pays, and none of the outputs it
 *   spends is still listed at the `watched` addresses (the float and the
 *   vault), so balances read now already count it;
 * - lagging: it landed, but an address index still lists what it spent;
 * - failed: the chain shows it without the outputs it pays, so its scripts
 *   failed and only its collateral moved;
 * - lapsed: still not on chain a margin after its end of validity;
 * - open: not on chain yet, and it may still land.
 * A read that fails throws, and the transaction stays unsettled.
 */
export async function settle(u: Unsettled, chain: SettleReads, watched: string[], now: number): Promise<"landed" | "lagging" | "failed" | "lapsed" | "open"> {
  const made = await chain.outputsOf(u.txHash);
  if (made === null) return u.until !== null && now >= u.until + LAPSE_MARGIN_MS ? "lapsed" : "open";
  const left = made.map((o) => `${o.address} ${o.lovelace}`);
  for (const o of u.outputs) {
    const i = left.indexOf(`${o.address} ${o.lovelace}`);
    if (i < 0) return "failed";
    left.splice(i, 1);
  }
  for (const address of watched) {
    const held = await chain.utxosAt(address);
    if (u.inputs.some((i) => held.includes(i))) return "lagging";
  }
  return "landed";
}

/** The reads `settle` needs, through a Mesh provider; a 404 or no outputs for the transaction means the chain does not show it. */
export function chainReads(provider: Pick<IFetcher, "fetchUTxOs" | "fetchAddressUTxOs">): SettleReads {
  return {
    async outputsOf(txHash) {
      try {
        const made = await provider.fetchUTxOs(txHash);
        // A provider may answer an unknown hash with no outputs rather than a
        // 404: that is "not shown", never "shown without what it pays".
        if (made.length === 0) return null;
        return made.map((u) => ({
          address: u.output.address,
          lovelace: BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0"),
        }));
      } catch (err) {
        let status: unknown;
        try {
          status = JSON.parse(String(err))?.status;
        } catch {
          // not the provider's JSON error: rethrown below
        }
        if (status === 404) return null;
        throw err;
      }
    },
    async utxosAt(address) {
      return (await provider.fetchAddressUTxOs(address)).map((u) => `${u.input.txHash}#${u.input.outputIndex}`);
    },
  };
}

export function readJournal(file: string): Unsettled | null {
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Unsettled) : null;
}

function writeJournal(file: string, u: Unsettled): void {
  writeFileSync(`${file}.tmp`, JSON.stringify(u));
  renameSync(`${file}.tmp`, file);
}

/**
 * Record every submit through `provider` in `file` before it is sent, with
 * the intent `intent` gives for it from the outputs it pays. A submit with no
 * intent is refused before anything is sent, as is one while another
 * transaction is unsettled.
 */
export function journalSubmits(
  provider: { submitTx(cbor: string): Promise<string> },
  file: string,
  intent: (outputs: Unsettled["outputs"]) => Intent | null,
): void {
  const submit = provider.submitTx.bind(provider);
  provider.submitTx = async (cbor: string) => {
    const meant = intent(unsettledOf(cbor, { kind: "payment", amount: 0n, fee: 0n }).outputs);
    if (!meant) throw new Error("a submit with no intent recorded; nothing was sent");
    const open = readJournal(file);
    if (open && open.txHash !== resolveTxHash(cbor)) throw new Error(`transaction ${open.txHash} is not settled yet; nothing was sent`);
    writeJournal(file, unsettledOf(cbor, meant));
    return submit(cbor);
  };
}

/** Note that `txHash`'s confirmation is in the log, so settling it adds nothing to the log. */
export function markReported(file: string, txHash: string): void {
  const u = readJournal(file);
  if (u?.txHash === txHash) writeJournal(file, { ...u, reported: true });
}

/**
 * Settle the journal's transaction before a round reads any balance. True
 * while the round must spend nothing. A transaction that landed unreported
 * is handed to `late` once, to log what landed, before the record goes.
 */
export async function holdForJournal(
  file: string,
  chain: SettleReads,
  watched: string[],
  now: number,
  log: (line: string) => void,
  late: (u: Unsettled) => Promise<void>,
): Promise<boolean> {
  const u = readJournal(file);
  if (!u) return false;
  let outcome: Awaited<ReturnType<typeof settle>>;
  try {
    outcome = await settle(u, chain, watched, now);
  } catch (err) {
    console.error(err);
    log(`holding: transaction ${u.txHash} could not be looked up on chain; spending nothing until it can`);
    return true;
  }
  if (outcome === "open") {
    log(`holding: transaction ${u.txHash} was sent and is not seen on chain yet; spending nothing until it lands or lapses`);
    return true;
  }
  if (outcome === "lagging") {
    log(`holding: transaction ${u.txHash} is on chain, but the chain's address index does not show it yet; spending nothing until it does`);
    return true;
  }
  if (outcome === "landed" && !u.reported) await late(u);
  if (outcome === "failed") log(`transaction ${u.txHash} reached the chain but its scripts failed; only its collateral moved`);
  if (outcome === "lapsed") log(`transaction ${u.txHash} sent earlier did not land before it lapsed`);
  rmSync(file, { force: true });
  return false;
}
