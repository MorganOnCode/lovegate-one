import {
  type BuiltTx,
  core,
  type InsufficientFundsDetails,
  metadata,
  type MetadataValueInput,
  deserializeDatum,
  minCoin,
  networkConfig,
  output,
  resolveScriptHash,
  serializeRewardAddress,
  signedKeyHashes,
  TxBuilder,
  type Signer,
  type UTxO,
  type TxWallet,
  utxosAfter,
} from "@meshsdk/core";

import { readAddressUTxOs } from "./providers.js";
import { ClientRefusal, type Refusal } from "./refusal.js";
import {
  budgetLeft,
  type SpendQuote,
  chainTime,
  type FeeSnapshot,
  lossLimit,
  periodEnd,
  unitOf,
  type Vault,
} from "./vault.js";

// The agent's side of a vault: what it may still spend, refilling its float,
// and paying sellers from the float. Browser-safe. The agent holds one key: it
// signs vault spends and owns the float address.

/** A refill above the co-sign amount, signed by the agent, waiting for the owner. */
export type PendingCosign = {
  /** The transaction hash: the only id, so it is safe as a file name. */
  id: string;
  vault: string;
  /** Budget units paid to `to`. */
  amount: string;
  /** Budget units of the protocol fee that also leave the vault. */
  fee: string;
  /** The budget asset's unit ("lovelace" or policy id + asset name). */
  unit: string;
  to: string;
  txHash: string;
  /** The transaction with the agent's signature, CBOR hex. */
  partialTx: string;
  /** POSIX ms the transaction is valid until, as it was built. */
  validUntil: number;
  createdAt: number;
};

/** Whether `id` has the one form a pending co-sign id takes. */
/**
 * The CLI's exit codes for a co-sign it refused before anything was signed:
 * the request does not match its transaction or has expired, or the id names
 * no request. The owner signer tells the page nothing was sent only on these
 * codes, never on the command's words, which a provider's error could echo.
 */
export const PRE_SIGN_EXIT = { mismatch: 3, notARequest: 4 } as const;

/**
 * The CLI's exit code when the deployment record names another fleet than
 * the one its caller checked (CARDANO_INIT_EXPECT_FLEET). Read at the start of
 * a command, nothing was signed yet; read later, a step may already be on chain.
 */
export const FLEET_CHANGED_EXIT = 5;

/** A co-sign refused before signing; `exitCode` is the CLI's exit code for it. */
export class RefusedBeforeSigning extends Error {
  constructor(
    message: string,
    readonly exitCode: (typeof PRE_SIGN_EXIT)[keyof typeof PRE_SIGN_EXIT],
  ) {
    super(message);
  }
}

export function isPendingId(id: string): boolean {
  return /^[0-9a-f]{64}$/.test(id);
}

/**
 * One file of the co-sign queue, read on its own. `request` is set only when
 * the file parses, names its own transaction (file name, id and hash agree)
 * and has well-formed amounts and expiry; otherwise `problem` says why, and
 * `vault` names the vault when the file says which.
 */
export type QueueRow = { id: string; request?: PendingCosign; problem?: string; vault?: string };

export function queueRow(id: string, text: string): QueueRow {
  let p: Partial<PendingCosign>;
  try {
    p = JSON.parse(text) as Partial<PendingCosign>;
  } catch (err) {
    return { id, problem: `unreadable (${(err as Error).message})` };
  }
  if (p === null || typeof p !== "object") return { id, problem: "not a request" };
  const vault = typeof p.vault === "string" ? p.vault : undefined;
  if (p.id !== id || p.txHash !== id) return { id, vault, problem: "names another transaction inside" };
  if (!vault || typeof p.amount !== "string" || !/^[0-9]+$/.test(p.amount) || typeof p.fee !== "string" || !/^[0-9]+$/.test(p.fee)) {
    return { id, vault, problem: "malformed amounts" };
  }
  if (typeof p.unit !== "string" || !(p.unit === "lovelace" || /^[0-9a-f]{56}(?:[0-9a-f]{2}){0,32}$/.test(p.unit))) {
    return { id, vault, problem: "malformed asset unit" };
  }
  if (typeof p.to !== "string" || p.to === "" || typeof p.partialTx !== "string" || !/^[0-9a-f]+$/.test(p.partialTx)) {
    return { id, vault, problem: "missing destination or transaction" };
  }
  // A finite number can still be past what a Date holds (8.64e15 ms), and
  // formatting it would throw for the whole list.
  if (typeof p.validUntil !== "number" || !Number.isInteger(p.validUntil) || Math.abs(p.validUntil) > 8_640_000_000_000_000) {
    return { id, vault, problem: "malformed expiry" };
  }
  return { id, request: p as PendingCosign, vault };
}

export type AgentStatus = {
  vault: string;
  /** The budget asset's unit. */
  unit: string;
  /** Budget asset left in the current period. */
  budgetLeft: bigint;
  spentThisPeriod: bigint;
  periodEndsAt: number;
  expiresAt: number;
  /** Budget asset in the vault. */
  vaultBalance: bigint;
  /** Budget asset in the agent's float. */
  float: bigint;
  /** Lovelace in the agent's float (pays network fees; the fee's ADA for token vaults). */
  floatLovelace: bigint;
  /** The most of the budget asset a stolen agent key could still take, float included. */
  lossLimit: bigint;
  frozen: boolean;
};

export type RefillResult =
  | { status: "submitted"; txHash: string; amount: bigint; fee: bigint; networkFee: bigint }
  | { status: "needs-cosign"; pending: PendingCosign };

export type PayResult =
  | { status: "paid"; txHash: string; refill?: RefillResult }
  | { status: "needs-cosign"; pending: PendingCosign }
  /** The refill was sent but not seen landed in time: no payment was sent. */
  | { status: "refill-unconfirmed"; refill: Extract<RefillResult, { status: "submitted" }>; reason: string };

/**
 * Throw unless `to` is an address on network `networkId` whose payment part
 * is a key. A payment from the float is a plain output with no datum and no
 * redeemer: at a script address, a validator that expects a datum (most do)
 * can never spend it, so the funds are locked for good. An address holds only
 * the script's hash, so the float cannot tell such a validator from one that
 * accepts a datum-less output, or from a native multisig script: it pays no
 * script at all. A key address with a script stake part is spendable by its
 * key and allowed.
 */
export function assertKeyPaymentAddress(to: string, networkId: number): void {
  // Only another network's payment prefix is a network mismatch: a reward
  // address (stake_test1...) or text that is no address is not a payment address.
  if (!to.startsWith(networkId === 0 ? "addr_test1" : "addr1")) {
    if (to.startsWith(networkId === 0 ? "addr1" : "addr_test1")) throw new ClientRefusal("network", `${to} is not an address on this network`);
    throw new ClientRefusal("payee-address", `${to} is not a payment address`);
  }
  let address: core.Address;
  try {
    address = core.Address.fromBech32(to);
  } catch {
    throw new ClientRefusal("payee-address", `${to} is not a valid address`);
  }
  // The decoder reads the header byte and does not compare it with the
  // printed prefix, so the network and kind are checked from the bytes too.
  if (address.getNetworkId() !== networkId) throw new ClientRefusal("network", `${to} is not an address on this network`);
  const type = address.getType();
  if (SCRIPT_PAYMENT.has(type)) {
    throw new ClientRefusal(
      "payee-script",
      `${to} is a script address: a contract, not a key, decides who may spend what it holds. ` +
        "A payment from the float carries no datum, and a contract that needs one can never release it, so the " +
        "funds could be locked for good. The float pays key addresses only.",
    );
  }
  if (!KEY_PAYMENT.has(type)) throw new ClientRefusal("payee-address", `${to} is not a payment address`);
}

const KEY_PAYMENT = new Set<number>([
  core.AddressType.BasePaymentKeyStakeKey,
  core.AddressType.BasePaymentKeyStakeScript,
  core.AddressType.PointerKey,
  core.AddressType.EnterpriseKey,
]);
const SCRIPT_PAYMENT = new Set<number>([
  core.AddressType.BasePaymentScriptStakeKey,
  core.AddressType.BasePaymentScriptStakeScript,
  core.AddressType.PointerScript,
  core.AddressType.EnterpriseScript,
]);

/** What a vault's float holds: the budget asset and lovelace. */
export async function floatHoldings(vault: Vault): Promise<{ budget: bigint; lovelace: bigint }> {
  const utxos = await readAddressUTxOs(vault.input.provider, vault.deployment.float);
  const sum = (unit: string) =>
    utxos
      .flatMap((u) => u.output.amount)
      .filter((a) => a.unit === unit)
      .reduce((s, a) => s + BigInt(a.quantity), 0n);
  return { budget: sum(unitOf(vault.deployment.budget)), lovelace: sum("lovelace") };
}

export class AgentClient {
  constructor(
    readonly vault: Vault,
    readonly wallet: TxWallet & Signer,
    readonly opts: {
      /** Where refills that need the owner's co-sign are handed over. */
      onCosign?: (p: PendingCosign) => Promise<void>;
      /** Float, in budget units, the agent tops up to when it refills by itself. */
      floatTarget?: bigint;
    } = {},
  ) {}

  private get unit(): string {
    return unitOf(this.vault.deployment.budget);
  }

  async floatHoldings(): Promise<{ budget: bigint; lovelace: bigint }> {
    return floatHoldings(this.vault);
  }

  async floatBalance(): Promise<bigint> {
    return (await this.floatHoldings()).budget;
  }

  async status(): Promise<AgentStatus> {
    const now = await chainTime(this.vault.input.provider);
    const v = await this.vault.read();
    if (!v) throw new ClientRefusal("vault-closed", `Vault ${this.vault.deployment.name} is closed or not created`);
    const float = await this.floatHoldings();
    const left = budgetLeft(this.vault.deployment, v.state, now);
    const fleet = await this.vault.fleet.read();
    return {
      vault: this.vault.deployment.name,
      unit: this.unit,
      budgetLeft: left,
      spentThisPeriod: this.vault.deployment.maxSpend - left,
      periodEndsAt: periodEnd(now, this.vault.deployment.interval),
      expiresAt: this.vault.deployment.expiresAt,
      vaultBalance: v.balance,
      float: float.budget,
      floatLovelace: float.lovelace,
      lossLimit: lossLimit(this.vault.deployment, v.state, now, float.budget),
      frozen: fleet.frozen,
    };
  }

  /**
   * The quote for a refill of `amount`: what leaves the vault, fee included.
   * Priced from `fees` when given, so the quote and a refill built from the
   * same snapshot agree even if the fee Settings change in between.
   */
  async refillCost(amount: bigint, fees?: FeeSnapshot): Promise<SpendQuote> {
    return this.vault.quote(amount, {}, fees);
  }

  /** One read of the protocol's fee Settings, for `refillCost` and `requestRefill`. */
  async feeSettings(): Promise<FeeSnapshot> {
    return this.vault.protocol.fetch();
  }

  /**
   * Refill the float from the vault. When the built transaction still needs
   * the owner's key after the agent signs, it is handed to `onCosign` for the
   * owner; otherwise it is submitted at once.
   */
  async requestRefill(amount: bigint, fees?: FeeSnapshot): Promise<RefillResult> {
    return this.sendRefill(amount, await this.vault.prepareSpend(await this.floatPayer(), amount, { fees }));
  }

  /**
   * The float as the payer of a build: its change address, and its outputs
   * as the vault's chain provider lists them now, the reader that saw the
   * agent's last transaction land. The wallet's own read can come from
   * another reader still listing an input that transaction spent, and the
   * node refuses a build that spends it again. The wallet signs the build.
   */
  private async floatPayer(changeAddress?: string): Promise<{ changeAddress: string; utxos: UTxO[] }> {
    const address = changeAddress ?? (await new TxBuilder({ network: this.vault.input.network, provider: this.vault.input.provider }).readPayer(this.wallet)).changeAddress;
    return { changeAddress: address, utxos: await readAddressUTxOs(this.vault.input.provider, address) };
  }

  private async sendRefill(
    amount: bigint,
    { built, quote, validUntil }: { built: BuiltTx; quote: SpendQuote; validUntil: number },
  ): Promise<RefillResult> {
    await built.sign({ signers: this.wallet });
    if (built.missing.some((k) => k.keyHash === this.vault.deployment.owner)) {
      const pending: PendingCosign = {
        id: built.txHash,
        vault: this.vault.deployment.name,
        amount: amount.toString(),
        fee: quote.feeFromVault.toString(),
        unit: this.unit,
        to: this.vault.deployment.float,
        txHash: built.txHash,
        partialTx: built.partialTx,
        validUntil,
        createdAt: Date.now(),
      };
      if (this.opts.onCosign) await this.opts.onCosign(pending);
      return { status: "needs-cosign", pending };
    }
    await built.submit();
    return { status: "submitted", txHash: built.txHash, amount, fee: quote.feeFromVault, networkFee: built.fee };
  }

  /**
   * Pay a seller `amount` of the budget asset from the float: only one of the
   * vault's approved sellers, exactly as listed, and never while the fleet is
   * frozen. When the float
   * cannot pay, refill it first: what the payment lacks, or up to
   * `floatTarget` when the budget and the vault allow. A `memo` goes into the
   * payment as transaction metadata (a tool invoice's CIP-20 message). Before a refill is
   * sent or queued, the seller's transaction is built against the float's
   * outputs as they will be after the refill: a refill goes only when the
   * payment would then be affordable, and a payment the budget left cannot
   * cover is refused with no refill. That check is not settlement: the
   * payment is built again and submitted after the refill lands, and can
   * still fail if the float changes in between. The refill is priced from
   * one read of the fee Settings, within the budget left and what the vault
   * can pay above its own minimum ADA. A refill that needs the owner's
   * co-sign is queued through `onCosign` and returned; call `pay` again once
   * the owner has co-signed it. A script address is refused before anything
   * is read or sent (see `assertKeyPaymentAddress`).
   */
  async pay(
    to: string,
    amount: bigint,
    wait: (txHash: string) => Promise<void>,
    opts: { memo?: { label: number; value: MetadataValueInput } } = {},
  ): Promise<PayResult> {
    const d = this.vault.deployment;
    const net = networkConfig(this.vault.input.network);
    // Before any read or refill: a refused payment moves nothing.
    assertKeyPaymentAddress(to, net.networkId);
    // The float is an ordinary key-held address, so no script checks where a
    // payment from it goes, or that the fleet is running: these two checks are
    // the only ones between an agent talked into paying someone else, or
    // paying while frozen, and the payment. The key itself can still sign
    // around them (spec/agent-vault.md, "Not protected").
    if (!d.sellers.includes(to)) throw new ClientRefusal("payee-allow-list", `${to} is not one of vault ${d.name}'s approved sellers`);
    if ((await this.vault.fleet.read()).frozen) throw new ClientRefusal("fleet-freeze", `The owner froze the fleet, so vault ${d.name}'s agent pays no one`);
    const builder = () => new TxBuilder({ network: this.vault.input.network, provider: this.vault.input.provider });
    const payParts = [
      output({ address: to, value: [{ unit: this.unit, quantity: amount.toString() }] }),
      ...(opts.memo ? [metadata({ metadataLabel: opts.memo.label, value: opts.memo.value })] : []),
    ];
    // One read of the float: the payment's affordability, the refill built
    // for it and the check of the float after that refill all use it.
    const floatNow = await this.floatPayer();
    const payer = await builder().readPayer(floatNow);
    // What the payment lacks from these float outputs, or null when it builds.
    const lacks = async (utxos: typeof payer.utxos): Promise<InsufficientFundsDetails | null> => {
      try {
        await builder().build(payParts, { payer: { changeAddress: payer.changeAddress, utxos } });
        return null;
      } catch (err) {
        const e = err as { code?: string; message?: string; details?: InsufficientFundsDetails };
        if (e.code === "INSUFFICIENT_FUNDS" && e.details) return e.details;
        if (e.code === "OUTPUT_BELOW_MIN_COIN") Object.assign(err as object, { refusal: { rule: "payment-minimum", by: "client", why: String(e.message) } satisfies Refusal });
        throw err;
      }
    };
    const refillable = (l: InsufficientFundsDetails) => {
      if (l.unit !== this.unit) {
        throw new ClientRefusal("float-asset", `The float lacks ${l.missing} ${l.unit} for this payment, which a refill of ${this.unit} cannot add`);
      }
      return l.missing;
    };
    let refill: RefillResult | undefined;
    const lack = await lacks(payer.utxos);
    if (lack) {
      const missing = refillable(lack);
      const fees = await this.vault.protocol.fetch();
      const params = await this.vault.input.provider.fetchProtocolParameters(Number.NaN);
      const now = await chainTime(this.vault.input.provider);
      const v = await this.vault.read();
      if (!v) throw new ClientRefusal("vault-closed", `Vault ${d.name} is closed or not created`);
      const left = budgetLeft(d, v.state, now);
      // An ADA vault keeps its continuation's minimum ADA; a token vault's ADA
      // never moves on a spend.
      const keep =
        this.unit === "lovelace"
          ? minCoin(output({ address: this.vault.address, value: v.utxo.output.amount, datum: { type: "inline", data: v.utxo.output.plutusData! } }), {
              coinsPerUtxoSize: params.coinsPerUtxoSize,
            })
          : 0n;
      const spendable = v.balance - keep;
      const outflow = async (want: bigint) => (await this.vault.quote(want, {}, fees)).outflow;
      // Sized from the same float outputs the refill is built and checked on.
      const float = floatNow.utxos
        .flatMap((u) => u.output.amount)
        .filter((a) => a.unit === this.unit)
        .reduce((sum, a) => sum + BigInt(a.quantity), 0n);
      const target = this.opts.floatTarget !== undefined && this.opts.floatTarget > float ? this.opts.floatTarget - float : 0n;
      let want = missing;
      if (target > missing) {
        const o = await outflow(target);
        if (o <= left && o <= spendable) want = target;
      }
      // The refill's own network fee comes out of the float too, so the first
      // try can fall short by about that much: add what is still lacking.
      for (let attempt = 0; ; attempt++) {
        const o = await outflow(want);
        if (o > left || o > spendable) {
          throw new ClientRefusal(
            o > left ? "budget-per-period" : "vault-balance",
            `A refill of ${want} ${this.unit} with its fee exceeds the budget left this period (${left}) or what the vault can pay (${spendable})`,
          );
        }
        const prepared = await this.vault.prepareSpend(floatNow, want, { fees });
        const after = utxosAfter(payer.utxos, prepared.built, (o) => o.address === payer.changeAddress);
        const still = await lacks(after);
        if (!still) {
          refill = await this.sendRefill(want, prepared);
          break;
        }
        if (attempt === 2) throw new ClientRefusal("float-shortfall", `After a refill of ${want} the float would still lack ${still.missing} ${still.unit}`);
        want += refillable(still);
      }
      if (refill.status === "needs-cosign") return { status: "needs-cosign", pending: refill.pending };
      try {
        await wait(refill.txHash);
      } catch (err) {
        // The refill may still land: a payment now could spend the input it
        // spent, and a second refill would pay the fee twice. Hand back its
        // receipt and send nothing more.
        return { status: "refill-unconfirmed", refill, reason: err instanceof Error ? err.message : String(err) };
      }
    }
    const built: BuiltTx = await builder().build(payParts, { payer: await this.floatPayer(payer.changeAddress) });
    await built.sign({ signers: this.wallet });
    await built.submit();
    return { status: "paid", txHash: built.txHash, refill };
  }
}

type CoreTxBody = ReturnType<ReturnType<typeof core.deserializeTx>["body"]>;

function quantityIn(value: { coins: bigint; assets?: Map<string, bigint> }, unit: string): bigint {
  return unit === "lovelace" ? value.coins : (value.assets?.get(unit) ?? 0n);
}

/** Inputs in the ledger's order: by transaction id, then index. */
function sortedInputs(inputs: { txId: string; index: number }[]) {
  return [...inputs].sort((a, b) => (a.txId === b.txId ? a.index - b.index : a.txId < b.txId ? -1 : 1));
}

/**
 * A wallet datum's permissions: every spender and its value except this
 * rule's own state, which a Spend updates, plus the depositors. A Spend must
 * leave these unchanged.
 */
function permissionsOf(datumCbor: string | undefined, ruleHash: string): string {
  if (!datumCbor) return "";
  type Json = { fields?: Json[]; map?: { k: Json; v: Json }[]; bytes?: string };
  const json = deserializeDatum<Json>(datumCbor);
  const spenders = (json.fields?.[0]?.map ?? []).map((p) => [p.k.bytes, p.k.bytes === ruleHash ? "state" : p.v]);
  return JSON.stringify({ spenders, depositors: json.fields?.[1] }, (_k, x) => (typeof x === "bigint" ? x.toString() : x));
}

/**
 * Check a pending refill against the transaction the owner is asked to sign,
 * so that a signature approves that one refill and nothing else:
 * - its hash, vault, budget unit, and a live validity window no longer than
 *   the request's;
 * - every input, collateral included, is the vault's current output or the
 *   agent's float; the vault is spent with the wallet's Spend action and
 *   continues at its address with its NFT and its permissions unchanged;
 * - the vault loses exactly the amount plus the fee; one output pays the
 *   recipient exactly the amount; one tagged output pays the treasury exactly
 *   the fee; every other output goes to the float;
 * - it carries the agent's signature, names exactly the agent and the owner
 *   as signers, is for this network, mints nothing, carries no certificate,
 *   vote or proposal, and withdraws only zero from the vault's own scripts.
 * Returns the problems found; an empty list means the transaction is the
 * refill it claims to be.
 */
export async function verifyPending(vault: Vault, pending: PendingCosign, now: number): Promise<string[]> {
  const problems: string[] = [];
  const tx = core.deserializeTx(pending.partialTx);
  const body = (tx.body() as CoreTxBody).toCore();
  const inlineDatums = tx.body().outputs().map((o) => o.datum()?.asInlineData()?.toCbor());
  const d = vault.deployment;
  const unit = unitOf(d.budget);
  const provider = vault.input.provider;
  const net = networkConfig(vault.input.network);

  if (tx.getId() !== pending.txHash || pending.id !== pending.txHash) problems.push("the transaction hash does not match the request");
  if (pending.vault !== d.name) problems.push(`the request names vault ${pending.vault}, not ${d.name}`);
  if (pending.unit !== unit) problems.push("the request's budget unit is not this vault's");
  // A queued refill goes to the agent's registered float, never elsewhere.
  if (pending.to !== d.float) problems.push("the request pays somewhere other than the agent's float");

  // Validity: live now, and no longer than the request says.
  const slots = net.slotConfig;
  const toMs = (slot: number) => slots.zeroTime + (slot - slots.zeroSlot) * slots.slotLength;
  const from = body.validityInterval?.invalidBefore;
  const until = body.validityInterval?.invalidHereafter;
  if (until === undefined) problems.push("it has no end of validity");
  else {
    if (toMs(Number(until)) > pending.validUntil) problems.push("it stays valid longer than the request says");
    if (toMs(Number(until)) <= now || now >= pending.validUntil) problems.push("it has expired");
  }
  if (from !== undefined && toMs(Number(from)) > now) problems.push("it is not valid yet");

  // Network.
  if (body.networkId !== undefined && Number(body.networkId) !== net.networkId) problems.push("it is for another network");
  const prefix = net.networkId === 0 ? "addr_test1" : "addr1";
  for (const o of body.outputs) if (!o.address.startsWith(prefix)) problems.push(`it pays ${o.address}, on another network`);

  const v = await vault.read();
  if (!v) {
    problems.push("the vault is closed or not created");
    return problems;
  }
  const fee = (await vault.protocol.read()).current;

  // Inputs and collateral: the vault's current output, else the float's.
  const isVaultInput = (i: { txId: string; index: number }) => i.txId === v.utxo.input.txHash && i.index === v.utxo.input.outputIndex;
  if (!body.inputs.some(isVaultInput)) problems.push("it does not spend the vault's current output");
  for (const i of [...body.inputs, ...(body.collaterals ?? [])]) {
    if (isVaultInput(i)) continue;
    const found = (await provider.fetchUTxOs(i.txId, i.index)).find((u) => u.input.outputIndex === i.index);
    if (!found) problems.push(`input ${i.txId}#${i.index} was not found`);
    else if (found.output.address !== d.float) problems.push(`it spends ${found.output.address}'s funds, not only the float's`);
  }

  // The vault's action: Spend (constructor 0, no fields) on its input.
  const vaultIndex = sortedInputs(body.inputs).findIndex(isVaultInput);
  const redeemers = tx.witnessSet().redeemers()?.values() ?? [];
  const vaultRedeemer = redeemers.find((r) => Number(r.tag()) === 0 && Number(r.index()) === vaultIndex);
  if (!vaultRedeemer || vaultRedeemer.data().toCbor() !== "d87980") problems.push("it does not spend the vault with the Spend action");

  // Continuation: one output at the vault, with its NFT and permissions.
  const vaultOut = body.outputs.filter((o) => o.address === vault.address);
  const cont = vaultOut[0];
  if (vaultOut.length !== 1 || !cont || (cont.value.assets?.get(vault.nftUnit as never) ?? 0n) !== 1n) {
    problems.push("the vault does not continue with its NFT");
  } else {
    if (permissionsOf(inlineDatums[body.outputs.indexOf(cont)], vault.ruleHash) !== permissionsOf(v.utxo.output.plutusData, vault.ruleHash)) {
      problems.push("it changes the vault's permissions");
    }
  }

  // Amounts.
  const vaultIn = BigInt(v.utxo.output.amount.find((a) => a.unit === unit)?.quantity ?? "0");
  const left = cont ? quantityIn(cont.value, unit) : 0n;
  const expected = BigInt(pending.amount) + BigInt(pending.fee);
  if (vaultIn - left !== expected) problems.push(`the vault loses ${vaultIn - left} ${unit}, not the ${expected} requested`);
  const tag = `581c${vault.walletHash}`;
  const feeOuts = body.outputs.filter((o, i) => o.address === fee.treasury && inlineDatums[i] === tag);
  if (feeOuts.length !== 1 || quantityIn(feeOuts[0]!.value, unit) !== BigInt(pending.fee)) problems.push(`it does not pay the treasury exactly the ${pending.fee} ${unit} fee in one tagged output`);
  const payouts = body.outputs.filter(
    (o) => o !== cont && !feeOuts.includes(o) && o.address === pending.to && quantityIn(o.value, unit) === BigInt(pending.amount),
  );
  if (payouts.length === 0) problems.push(`it has no output paying ${pending.to} exactly ${pending.amount} ${unit}`);
  for (const o of body.outputs) {
    if (o === cont || feeOuts.includes(o) || o === payouts[0] || o.address === d.float) continue;
    problems.push(`it pays ${o.address}, which the request does not name`);
  }

  // Signers, minting, stake and governance.
  const signed = await signedKeyHashes(pending.partialTx);
  if (!signed.includes(d.agent)) problems.push("it does not carry the agent's signature");
  const required = [...(body.requiredExtraSignatures ?? [])].map(String).sort();
  if (JSON.stringify(required) !== JSON.stringify([d.agent, d.owner].sort())) problems.push("it does not name exactly the agent and the owner as signers");
  if (body.mint && body.mint.size > 0) problems.push("it mints or burns tokens");
  if (body.certificates && body.certificates.length > 0) problems.push("it carries certificates");
  if (body.votingProcedures && body.votingProcedures.length > 0) problems.push("it votes");
  if (body.proposalProcedures && body.proposalProcedures.length > 0) problems.push("it makes a governance proposal");
  const s = vault.scripts;
  const own = new Set(
    [s.rule, s.allowList, s.feeCap].map((x) => serializeRewardAddress(resolveScriptHash(x.code, x.version), true, net.networkId)),
  );
  for (const w of body.withdrawals ?? []) {
    if (!own.has(w.stakeAddress) || w.quantity !== 0n) problems.push(`it withdraws from ${w.stakeAddress}`);
  }
  return problems;
}

/**
 * After the owner's co-sign of queued request `request` went to the submitter,
 * which answered `answered`: the queue entry, the agent's sign that the refill
 * still waits, goes only once the chain shows the request's own transaction
 * where the agent's next spend reads (`ready`). That transaction is what was
 * checked and signed, so a submitter naming another one retires nothing by it.
 */
export async function retireCosigned(
  request: string,
  answered: string,
  ready: (txHash: string) => Promise<void>,
  remove: () => void,
  say: (line: string) => void,
): Promise<void> {
  if (answered !== request) say(`the submitter answered ${answered}, not the signed request ${request}; waiting for ${request} itself`);
  await ready(request);
  remove();
}

/**
 * The owner's side of a pending refill: check it against the transaction
 * (see `verifyPending`), then add the owner's signature and submit. Works with
 * any wallet whose `signTx(tx, partial)` returns the full transaction (Mesh's
 * MeshWallet and BrowserWallet).
 */
export async function cosignAndSubmit(
  ownerWallet: { signTx(tx: string, partial?: boolean): Promise<string>; submitTx(tx: string): Promise<string> },
  vault: Vault,
  pending: PendingCosign,
  selectedId: string = pending.id,
): Promise<string> {
  const problems = await verifyPending(vault, pending, await chainTime(vault.input.provider));
  // The request the owner picked must be the transaction they sign: the id
  // inside a queue file is the agent's word, the transaction's own hash is not.
  const txId = core.deserializeTx(pending.partialTx).getId();
  if (selectedId !== txId) problems.push(`the selected request ${selectedId} is not the transaction ${txId}`);
  if (problems.length > 0) throw new RefusedBeforeSigning(`Refusing to co-sign: ${problems.join("; ")}`, PRE_SIGN_EXIT.mismatch);
  const signed = await ownerWallet.signTx(pending.partialTx, true);
  return ownerWallet.submitTx(signed);
}
