# Agent vault (devex-hackathon)

A budget account for AI agents: give your agent a budget, not your wallet.

An **operator** (a developer or small team whose AI agents spend the team's
money) puts funds in one **vault** per agent. The agent holds its own key and a
small hot **float**. It refills the float from the vault, or pays an approved
recipient directly, inside limits the chain enforces. The operator can stop
every agent with one switch and can always close a vault and take the funds
back. Each agent refill pays a small **protocol fee** to the protocol treasury.

The vault is the ContractsLibrary smart wallet, unmodified. This project adds
one own script, the **agent rule**, which every vault runs on every spend.

## Actors

| Actor | Holds | Can do |
|---|---|---|
| Owner (operator) | An Ed25519 key: the wallet admin and the fleet Settings authority | Create, fund, reconfigure, freeze and close vaults; co-sign large spends |
| Agent | An Ed25519 key per vault, and the float address | Spend from its own vault inside the rule; spend its float freely |
| Seller | An address on the vault's allow-list | Receive payments |
| Protocol | The key that governs the protocol Settings instance, and the treasury address | Propose a new fee config, which applies only after the Settings delay; agent spends accept it only within the ceilings |

## Assets and on-chain objects

- **Vault**: a ContractsLibrary smart wallet UTxO identified by its NFT, minted
  once from a seed UTxO. Admin: the owner's key. Its datum lists the delegated
  spender scripts below.
- **Fleet Settings**: a ContractsLibrary Settings instance (untyped variant)
  whose `current` value is the wallet's `WalletConfig { members, threshold }`.
  All of an owner's vaults read it. `members` lists the fleet's agent keys;
  `threshold` is 1 while the fleet runs, including at launch before any agent
  is enrolled; a freeze sets it to at least 2 and above the member count.
- **Protocol Settings**: a second Settings instance, governed by the protocol,
  whose `current` value is `FeeConfig { treasury, rate_bps, floor,
  token_floors }`: `floor` is in lovelace for ADA vaults, and `token_floors`
  lists `TokenFloor { policy, name, floor }` entries for token vaults. Its
  `apply_delay` is a parameter of that Settings script.
- **Treasury**: the address in `FeeConfig.treasury`.

## Scripts every vault spend runs

| Script | Source | Checks |
|---|---|---|
| `smart_wallet` | ContractsLibrary, unmodified | M-of-N floor from fleet Settings; every listed spender runs; the vault survives with no gain in value |
| `full_recipient_allow_list` | ContractsLibrary, unmodified | Every output not at the vault goes to an allowed address (the float, the treasury, approved sellers); no hidden outflows |
| `fee_cap` | ContractsLibrary, unmodified | The transaction fee is at most a set amount |
| `agent_rule` | This project (`on-chain/validators/agent_rule.ak`) | The four rules below |

Owner actions never run the spender scripts: `Deposit` runs only depositors
(none here), and `UpdatePermissions` and `Close` need only the admin key. So
the owner never pays the protocol fee.

## The agent rule

One withdraw-0 script per vault, parameterised by `AgentRule`:

| Parameter | Meaning |
|---|---|
| `wallet`, `wallet_token_name` | The vault it guards |
| `agent` | The agent's key hash |
| `expires_at` | POSIX ms; the agent key cannot spend after it |
| `owner` | The owner's key hash, for co-signs |
| `cosign_above` | Largest outflow of one spend without the owner's signature |
| `budget_policy`, `budget_name` | The budget asset; empty means ADA |
| `interval`, `max_spend` | Period length (ms) and budget per period |
| `max_token_floor` | Highest protocol fee floor a token vault accepts, in its token's units |
| `fee_settings_policy`, `fee_settings_token` | The protocol Settings instance |

State, in the wallet datum's `spenders` map under the rule's own hash:
`BudgetState { period, acc_spend }`, starting at `{ 0, 0 }` (checked when the
script is registered).

Registration uses the library's `reference_publish`. Spends read the state
with the library's `own_withdrawal_data_in` and `own_withdrawal_data` (the
authenticated input and output state) instead of `reference_withdraw`, which
requires the state to stay unchanged: the budget's running total must move.

The four rules live in one script on purpose. The owner can remove any
delegated script with `UpdatePermissions`; a fee in a separate script could be
dropped while the limits stay. Here, no fee means no limits.

### Rule 1: agent key and expiry

- The agent's key is among the transaction's signers.
- The validity range has finite bounds and ends no later than `expires_at`
  (strictly before it when the upper bound is inclusive).

### Rule 2: budget per period

On the library's `lovelace_spending_period_limit` pattern, for any one asset:

- `outflow` is the vault's net outflow of the budget asset: its NFT-bearing
  input minus its NFT-bearing outputs. It includes the protocol fee when the
  vault pays it.
- Periods are `[start, end)` buckets at fixed multiples of `interval`. Both
  validity bounds must fall in one period, whose end is `period`.
- `period >= state.period`: a spend dated in an earlier period than the stored
  one fails (no backdating).
- Spent so far is `state.acc_spend` when `state.period == period`, else 0.
  Spent so far plus `outflow` must be at most `max_spend`, and the new state
  must be exactly `{ period, spent so far + outflow }`.
- Only the budget asset is limited, so an agent spend may not lower the
  vault's holding of any other asset: not the ADA of a token-budget vault (the
  fee is paid in the token, and the minimum ADA of the fee and payout outputs
  comes from the agent's float) and not any other token deposited into any
  vault.

### Rule 3: owner co-sign

- If `outflow > cosign_above`, the owner's key must also sign.

### Rule 4: protocol fee

- The rule reads `FeeConfig { treasury, rate_bps, floor, token_floors }` from
  the protocol Settings reference input. A missing or malformed config fails
  the spend, and so do values above the ceilings: `rate_bps <= 100` (1%) and
  `floor <= 1_000_000` (1 ADA) in code, and a token vault's floor at most the
  vault's own `max_token_floor`, since token units have no common scale.
- The fee output is the output at `treasury` whose inline datum is the vault's
  script hash. That tag stops two vault spends in one transaction from both
  counting one fee output.
- `base = outflow - (budget asset in the fee output)`, the amount paid out
  besides the fee. The rate part is `ceil(base * rate_bps / 10_000)`.
- The fee output holds at least `max(floor, rate part)` of the budget asset,
  both compared in that asset: for an ADA vault the floor is `floor`
  (lovelace); for a token vault it is the token's entry in `token_floors`
  (0 when absent), and the ADA floor does not apply.
- A token vault's fee output also needs the ledger's minimum ADA. The agent's
  float supplies it; it is not part of the fee and does not leave the vault.

In practice the ledger's minimum output value for an ADA fee output (about
1.1 ADA with its tag) is above the 1 ADA floor ceiling, so an ADA vault's
treasury receives at least that much per refill whatever the config says.

## Changing limits

The owner changes a vault's limits (budget, period, co-sign amount, key or
expiry, allowed sellers, network fee cap) with the wallet's
`UpdatePermissions`, which checks only the admin key. The transaction swaps
the rule instance for one with the new parameters: it registers the new
instance (its `publish` accepts only valid parameters and an empty state) and
unregisters the old one, and likewise the allow-list or fee cap when sellers
or the fee cap change. The vault's address, NFT and funds stay. The new
instance starts with `{ period: 0, acc_spend: 0 }`, so the spend already
counted in the current period is not carried over: lowering limits mid-period
can let the agent spend up to the new budget again in that period. The agent
cannot do this; no fee is paid. The budget asset stays: budgeting another asset
takes a new vault. When the key or float changes, the deployment record keeps
the earlier rule instance's agent key and float, so the vault's history names
who signed each earlier spend by the terms then in force.

## Paying from the float

The agent pays sellers from its float, refilling the float from the vault when
it is short (CLI `pay`, MCP `vault_pay`). A float payment is a plain output
with no datum and no redeemer, so the client pays only an address whose
payment part is a key. It refuses a script address before the payment reads
the float or the vault and before any refill is built or sent. At a script address, a validator that expects a datum could
never spend the payment, and the funds would be locked for good. An address
holds only the script's hash, so the client cannot tell such a validator from
one that accepts a datum-less output, or from a native multisig script, and it
refuses them all. An address with a key payment part and a script stake part
is paid. The check runs before the seller allow-list, so it also refuses a
script address the owner listed as a seller. This is a client check, not an on-chain rule: the float is an
ordinary key-held address (see the threat model), and it does not change the
loss limit.

## Fleet freeze

The owner proposes, then applies, a fleet Settings value whose `threshold` is
higher than the number of members, and at least 2 so that a fleet with no
agents yet (threshold 1) is told apart from a frozen one. The client refuses to
change members while the fleet is frozen; only an unfreeze ends it. From the
next spend on, every vault's
M-of-N floor fails, so no agent can spend. The owner can still close any vault:
`Close` checks only the admin. Unfreezing sets `threshold` back to 1.

The owner chooses the fleet Settings delay when launching it; 0 lets a freeze
apply as soon as its proposal window closes.

A Settings proposal (freeze, unfreeze, members, protocol fee) is valid from the
latest block's time. On preprod it stays valid until three minutes after the
client builds it, counted from the client's clock; that start is never more
than five minutes after the latest block the provider reports, so when the
reported block is older than eight minutes the proposal has already expired and
the node refuses it. The Settings validator anchors the apply on the window's
upper bound, so a longer window delays the apply by the same amount. Three
minutes is the trade-off that keeps a proposal alive through most stretches
without blocks (preprod goes 60 s without one about one time in twenty, and
three minutes about one time in ten thousand; a longer stretch still expires
it) while a freeze still applies within minutes. On other networks a proposal
stays valid for 60 s from the latest block's time, as before.

## Vesting drip (optional)

A treasury can feed a vault on a schedule instead of funding it in one go. It
locks ADA in a ContractsLibrary linear vesting lock whose beneficiary is the
vault's **drip forwarder**, a withdraw-0 script parameterised by the vault's
wallet script hash, its NFT name and the vesting script hash. Anyone may claim
the vested part (the crank). The forwarder approves a claim only when:

- the spent locks naming it are grouped by their address and datum (their
  terms: beneficiary, locker and schedule); only outputs with a group's own
  address and datum count as kept back for that group, and each group releases
  ADA only. Any other output naming the forwarder counts as released, so a
  cranker cannot relock the release under terms they control, nor let one
  group keep back what another released; and
- the one output holding the vault's NFT is at the vault's own address and
  holds more ADA than the vault input did by at least the sum of the groups'
  positive ADA releases.

The vault takes the ADA through the wallet's `Deposit`, which needs no
signature. The forwarder's `publish` accepts registration and refuses
unregistration, so no one can turn the drip off by reclaiming its stake
deposit. The forwarder does not touch the agent rule: the vault's spending
limits, fee and freeze are unchanged.

What it gives: the treasury signs once per lock, and the vault holds only what
has vested; the rest stays in the lock. What it does not give: a lock cannot be
cancelled before its recovery time, so the treasury cannot take back the
unvested part early, not even after a theft. If the vault is closed, no crank
can find its NFT, and what is left waits in the lock until the locker recovers
it after the recovery time. The loss limit of a hijacked agent key is still the
float plus the budget per period.

## Transactions

| Transaction | Signed by | Scripts run | Fee to treasury |
|---|---|---|---|
| Launch fleet Settings | Owner | Settings mint | No |
| Create vault (mint NFT, register the three spenders) | Owner | Wallet mint, spender `publish` | No |
| Deposit | Anyone | Wallet `Deposit` | No |
| Refill the float, or pay an allowed seller | Agent (plus owner above `cosign_above`) | Wallet `Spend`, all spenders | Yes |
| Freeze or unfreeze the fleet | Owner | Settings propose, then apply | No |
| Change limits (swap rule instance) | Owner | Wallet `UpdatePermissions`, publish the new instance and unregister the old | No |
| Close vault | Owner | Wallet `Close` and burn, spender unregistration | No |
| Change fee config | Protocol | Settings propose, then apply after the delay | No |
| Lock a drip (vesting to the forwarder) | Treasury | None | No |
| Crank a drip (claim, deposit into the vault) | Anyone | Vesting `Claim`, forwarder withdraw-0, wallet `Deposit` | No |

## Invariants

1. Only the vault's own agent key, before expiry, can move funds out of the
   vault without the owner.
2. Per period, the vault pays out at most `max_spend` of the budget asset,
   fee included. No other asset leaves the vault on an agent spend.
3. A single spend above `cosign_above` needs the owner's signature.
4. Every agent spend pays the treasury at least what the fee config asks, in an
   output tagged to that vault.
5. The protocol cannot make a vault pay a fee above the ceilings, cannot
   change the fee faster than the Settings delay, and cannot move vault funds
   or stop the owner closing a vault. The Settings accept any fee config after
   the delay; the ceilings are checked on each agent spend. It can stop agent
   spends: a missing or malformed fee config, or a rate or ADA floor above the
   ceiling, makes every refill fail until it is fixed; a token floor above a
   token vault's `max_token_floor` stops only the vaults of that token whose
   cap it passes.
6. The owner can always close a vault and take all its funds back, whatever
   state the fee config is in.

## Threat model

**The loss limit.** A hijacked agent key takes at most the float plus
`max_spend` each period, until the key expires or the owner freezes the fleet.
With a 7-day key issued at the start of a period, a 10 ADA float and a 50 ADA
daily budget, that is at most 360 ADA in all. A key issued mid-period touches
one more period (seven days from noon reach eight daily periods), so the bound
is 410 ADA; `lossLimit` in the off-chain client counts the periods this way.
Payments to sellers must also be on the allow-list, so a
thief can only route vault funds to the float, the treasury or approved
sellers.

**Not protected:**

- **The float.** It is an ordinary key-held address. Anything in it is the
  agent's to spend; this is why it should stay small. The agent client (and so
  the MCP server) pays from it only an approved seller, exactly as listed, and
  nothing while the fleet is frozen (`payee-allow-list` and `fleet-freeze`,
  checked before signing). Those checks stop an agent that is talked into a
  payment, such as by a prompt injection; they do not stop a thief holding the
  agent key, who can sign a float payment without the client.
- **A stolen owner (admin) key.** The admin can close a vault and send
  everything anywhere; no rule runs. The admin key must be kept offline.
- **A closed or broken fee config.** If the protocol closes its Settings
  instance or sets a rate or ADA floor above the ceilings, every agent spend
  fails until it is fixed (a token floor above a vault's cap stops only that
  token's vaults with a lower cap). Funds are never stuck: the owner's `Close` does not read it.
- **Post-quantum attackers.** All keys are Ed25519.
- **Unaudited code.** The ContractsLibrary is a preview release, and this rule
  has not been audited.

## Attack catalogue

Every attack this spec's rules refuse, numbered so a review, a test or an
issue can name it. Each row names the script that refuses it and the tests
that send it. Attacks no test sends yet keep a number too, and are listed
under [Gaps](#gaps) with no test named.

Where the tests live:

- **Unit**: an Aiken test that builds the attack transaction and calls the
  validator itself: `on-chain/validators/agent_rule.test.ak` for the agent
  rule, `on-chain/validators/drip_forwarder.test.ak` for the drip forwarder.
  A unit test shows that this script refuses the transaction it builds; it
  does not show which of the script's checks failed.
- **Devnet**: an attack the devnet suite signs and sends to a local Cardano
  node, named by the label it passes to `refused(...)`:
  `off-chain/test/vault.integration.test.ts` for the vault, and
  `off-chain/test/drip.integration.test.ts` for the drip. Such a test passes
  only when local evaluation fails a script, the node refuses the transaction
  for a failing script, and every vault and lock it touches is unchanged. It
  shows the whole transaction is refused on chain; it does not name which
  script, or which check, failed. "Refused by" names the script whose check
  the attack is aimed at.

Both suites run under `just test`; the devnet suites need Yaci DevKit
installed (see `devnet/README.md`), and otherwise skip. The drip's devnet
attacks run inside one test, which passes only when all four are refused.

### Agent key and expiry (agent rule, rule 1)

| ID | Attack | Refused by | Tests that send it |
|---|---|---|---|
| A1 | A spend without the agent's signature, signed by another key instead | `agent_rule` | Unit `wrong_agent_key_rejected`; devnet "wrong agent key" |
| A2 | The owner's key alone spends as if it were the agent | `agent_rule` | Unit `owner_alone_cannot_spend_as_agent` |
| A3 | The agent spends with a validity range that ends after its key expires | `agent_rule` | Unit `expired_key_rejected`, `prop_spend_ending_after_expiry_rejected`; devnet "expired key" |
| A4 | An inclusive upper bound lands exactly on the expiry | `agent_rule` | Unit `inclusive_validity_ending_at_expiry_rejected` |

### Budget per period (agent rule, rule 2)

| ID | Attack | Refused by | Tests that send it |
|---|---|---|---|
| A5 | One spend pays out more than the budget per period, fee included | `agent_rule` | Unit `over_budget_in_one_spend_rejected`; devnet "over the changed budget" (the first spend after the owner lowers the budget) |
| A6 | Spends in one period add up to more than the budget | `agent_rule` | Unit `over_budget_across_spends_rejected`, `prop_period_total_never_exceeds_budget`; devnet "over budget" |
| A7 | A spend is dated in an earlier period than the stored one, to reopen that period's budget | `agent_rule` | Unit `backdated_period_rejected` |
| A8 | The validity range crosses a period boundary | `agent_rule` | Unit `validity_across_period_boundary_rejected`; devnet "backdated period" (its range starts in the previous period and ends in the current one) |
| A9 | The new budget state understates the running total | `agent_rule` | Unit `understated_next_state_rejected` |
| A10 | A non-budget token leaves an ADA vault | `agent_rule` | Unit `other_token_in_ada_vault_cannot_leave`; devnet "non-budget asset taken" |
| A11 | A non-budget token leaves a token vault | `agent_rule` | Unit `other_token_in_token_vault_cannot_leave` |
| A12 | A token vault's ADA leaves it (the fee output's minimum ADA taken from the vault, not the float) | `agent_rule` | Unit `token_budget_vault_ada_cannot_leave` |

### Owner co-sign (agent rule, rule 3)

| ID | Attack | Refused by | Tests that send it |
|---|---|---|---|
| A13 | A spend above `cosign_above` without the owner's signature | `agent_rule` | Unit `large_spend_without_cosign_rejected`, `prop_spend_above_cosign_needs_owner`; devnet "missing co-sign" |

### Protocol fee (agent rule, rule 4)

| ID | Attack | Refused by | Tests that send it |
|---|---|---|---|
| A14 | The fee output pays less than the floor | `agent_rule` | Unit `fee_underpaid_rejected`, `prop_fee_one_lovelace_short_rejected` |
| A15 | The fee output pays less than the rate part | `agent_rule` | Unit `fee_rate_above_floor_applies`, `prop_fee_one_lovelace_short_rejected`; devnet "fee underpaid" |
| A16 | The fee goes to an address other than the treasury | `agent_rule` | Unit `fee_to_wrong_address_rejected`; devnet "fee to the wrong address" |
| A17 | The only fee output is tagged with another vault's hash | `agent_rule` | Unit `fee_tagged_to_another_vault_rejected` |
| A18 | Two vaults spend in one transaction and count one fee output | `agent_rule` | Devnet "one fee output for two vaults" |
| A19 | A token vault pays no fee in its token | `agent_rule` | Unit `token_fee_without_rate_in_token_rejected` |
| A20 | A token vault pays less than its token's floor | `agent_rule` | Unit `token_floor_underpaid_rejected` |
| A21 | The spend leaves out the protocol Settings reference input, so no fee config is read | `agent_rule` | Unit `missing_fee_settings_rejected` |

### Protocol fee config (the protocol against the vault)

The protocol can set a config above the ceilings (the library's Settings do
not check it); what fails is the vault spend that reads it. A rate or ADA
floor above the ceiling fails every vault's spends; a token floor fails only
the spends of vaults budgeting that token whose `max_token_floor` it passes.

| ID | Attack | Refused by | Tests that send it |
|---|---|---|---|
| A22 | A vault spend reads a fee config whose rate is above the 1% ceiling | `agent_rule` | Unit `fee_rate_above_ceiling_refused`; devnet "fee values above the ceiling" (rate 2%) |
| A23 | A vault spend reads a fee config whose ADA floor is above the 1 ADA ceiling | `agent_rule` | Unit `fee_floor_above_ceiling_refused` |
| A24 | A token vault's spend reads a fee config whose token floor is above the vault's `max_token_floor` | `agent_rule` | Unit `token_floor_above_vault_cap_refused` |
| A25 | The protocol applies a fee change before its Settings delay | ContractsLibrary Settings | Devnet "fee change applied before its delay" |

### Registration (agent rule `publish`)

| ID | Attack | Refused by | Tests that send it |
|---|---|---|---|
| A26 | The rule is registered with a state other than `{ 0, 0 }` | `agent_rule` | Unit `register_with_spent_state_rejected` |
| A27 | The rule is registered with a zero period length | `agent_rule` | Unit `register_with_zero_interval_rejected` |
| A28 | The rule is unregistered on its own: the transaction neither removes it from the vault nor registers it again (the owner's `UpdatePermissions` and `Close` remove it from the vault, and may unregister it) | `agent_rule` | Unit `unregister_out_of_band_rejected` |

### ContractsLibrary scripts on a vault spend

| ID | Attack | Refused by | Tests that send it |
|---|---|---|---|
| A29 | The vault pays an address that is not on its allow-list | `full_recipient_allow_list` | Devnet "payee off the allow-list" |
| A30 | An agent spends while the fleet is frozen | `smart_wallet` (M-of-N floor from fleet Settings) | Devnet "frozen fleet" |

### Vesting drip (drip forwarder)

| ID | Attack | Refused by | Tests that send it |
|---|---|---|---|
| A31 | A crank sends the vault less than the lock releases and keeps the rest | `drip_forwarder` | Unit `diverting_part_of_a_release_is_refused`; devnet "a crank that diverts 1 ADA" |
| A32 | A crank relocks the release under terms the cranker controls | `drip_forwarder` | Unit `relocking_the_release_under_the_crankers_terms_is_refused`; devnet "a crank that relocks the release under the cranker's terms" |
| A33 | The cranker's own lock, claimed alongside, keeps back what another lock released | `drip_forwarder` | Unit `a_release_absorbed_by_another_locks_terms_is_refused`; devnet "a claim where the cranker's own lock keeps back another lock's release" |
| A34 | A claim leaves the vault out of the transaction | `drip_forwarder` | Unit `a_claim_that_leaves_the_vault_unspent_is_refused`; devnet "a claim that leaves the vault out" |
| A35 | A claim pays the vault's address in an output without the vault's NFT | `drip_forwarder` | Unit `paying_the_vault_address_without_its_nft_is_refused` |
| A36 | A claim sends the vault's NFT output to another address | `drip_forwarder` | Unit `the_nft_output_away_from_the_vault_address_is_refused` |
| A37 | A lock releases a token, which the claim does not send to the vault | `drip_forwarder` | Unit `a_lock_releasing_a_token_is_refused` |
| A38 | Someone unregisters the forwarder to turn the drip off | `drip_forwarder` | Unit `unregistering_is_refused` |

### Gaps

Attacks this spec's rules refuse that no test sends yet. Each keeps a number
so it can be named; none is shown to be refused until a test sends it.

| ID | Attack | Refused by (by design) | Tests that send it |
|---|---|---|---|
| A39 | A spend with an unbounded validity range (rule 1 asks for finite bounds) | `agent_rule` | None yet |
| A40 | A spend reads a fee config that does not decode, or has a negative rate or floor | `agent_rule` | None yet (only a missing config, A21, and values above the ceilings, A22 to A24, are tested) |
| A41 | A vault spend whose transaction fee is above the fee cap | `fee_cap` | None yet |
| A42 | `UpdatePermissions` or `Close` signed by the agent's key, without the owner's admin key | `smart_wallet` (admin key) | None yet |
| A43 | A fleet Settings change, such as an unfreeze, signed by the agent's key without the owner's | ContractsLibrary Settings (its authority key) | None yet |
| A44 | A vault `Spend` signed by the protocol's key, without the agent's | `agent_rule` (rule 1) | None yet |
| A45 | An agent spend leaves out one of the vault's listed spender scripts | `smart_wallet` (every listed spender runs) | None yet |
| A46 | An agent spend does not continue the vault at its address with its NFT | `smart_wallet` (the vault survives) | None yet |
| A47 | The new budget state names a period other than the spend's | `agent_rule` (rule 2, the exact new state) | None yet (A9 tests an understated total, not the period field) |
| A48 | A vault `Close` signed by the protocol's key, without the owner's admin key | `smart_wallet` (admin key) | None yet |

The threat model's **Not protected** list (the float, a stolen owner key, a
broken fee config, post-quantum attackers, unaudited code) names risks the
scripts do not refuse, so they are not in this catalogue.
