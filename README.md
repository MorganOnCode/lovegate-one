<div align="center">

<img src="docs/assets/banner.png" width="100%" alt="LG1 by Lovegate. Smart accounts for AI agents and treasuries on Cardano. Give the agent a budget, not the treasury. Budget per period; owner co-signs big refills; live on preprod; testnet only, not audited.">

<p>
<a href="https://github.com/MorganOnCode/lovegate-one/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/MorganOnCode/lovegate-one/actions/workflows/ci.yml/badge.svg"></a>
<a href="#deployed-on-preprod"><img alt="Live on Cardano preprod" src="https://img.shields.io/badge/live-Cardano%20preprod-6d4aff"></a>
<a href="#hackathon-requirements"><img alt="Built on ContractsLibrary v0.2.0" src="https://img.shields.io/badge/ContractsLibrary-v0.2.0-2f6feb"></a>
<a href="#give-an-ai-agent-its-vault-over-mcp"><img alt="MCP server with four vault tools" src="https://img.shields.io/badge/MCP-4%20vault%20tools-1f883d"></a>
<a href="#tests"><img alt="56 Aiken tests and a devnet attack suite" src="https://img.shields.io/badge/Aiken%20tests-56-0a7ea4"></a>
</p>

<p>
  <a href="https://lovegate.one/"><b>Open the site and demo: lovegate.one</b></a> ·
  <a href="https://lovegate.one/app/"><b>Judges: open the app (press I'm a judge, let me in)</b></a> ·
  <a href="media/lovegate-one-lg1-agent-spend-tools.mp4"><b>Watch the agent spend tools demo</b></a> ·
  <a href="docs/video/lg1-submission-3min.mp4"><b>Watch the 3-minute video</b></a> ·
  <a href="https://morganoncode.github.io/lovegate-one/replay/"><b>Play the preprod replay</b></a> ·
  <a href="pitch/pitch.pdf"><b>Read the pitch (PDF)</b></a> ·
  <a href="#run-it"><b>Run it: <code>just frontend</code></b></a> ·
  <a href="https://preprod.adastat.net/addresses/addr_test1wr4pwc9qesdek4nqk5d7tyntwqsy6w5f4kvc5hw5xcl2kjg304uph"><b>Live vault on preprod</b></a>
  (<a href="https://preprod.cardanoscan.io/address/addr_test1wr4pwc9qesdek4nqk5d7tyntwqsy6w5f4kvc5hw5xcl2kjg304uph">Cardanoscan</a>) ·
  <a href="docs/demo-walkthrough.md">Demo walkthrough</a> ·
  <a href="pitch/one-pager.pdf">One-pager</a> ·
  <a href="spec/agent-vault.md">Spec and threat model</a> ·
  <a href="spec/agent-vault.md#attack-catalogue">Attack catalogue</a>
</p>

</div>

**LG1 gives each AI agent a Cardano vault it can spend from only inside
limits the chain enforces:** a budget per period, an owner co-sign above a set
amount, a key that expires and one switch that stops every agent's spends from
its vault (what an agent already holds in its float stays spendable). The owner
can always close a vault and take back everything still in it, and every agent
refill pays a small protocol fee. It runs on preprod today, on the
ContractsLibrary smart wallet. Testnet only; not audited.

| Judging criterion | Where to check it |
|---|---|
| Technical execution | The [agent rule](on-chain/lib/agent_vault/rule.ak) every vault spend runs, against its [specification](spec/agent-vault.md); [how it works](#how-it-works) |
| Innovation and real-world use | The audit gap it fills, its buyers and what sets it apart, in [How LG1 differs](#how-lg1-differs-from-other-agent-wallets) and the [pitch](pitch/pitch.pdf) |
| Completion | Every transaction of the [preprod deployment](#deployed-on-preprod); `just build`, `just test` and `just frontend` from the root ([Run it](#run-it)) |
| Security | The [threat model](spec/agent-vault.md), the [devnet attack suite](off-chain/test/vault.integration.test.ts) and [what it may and may not claim](#what-it-may-and-may-not-claim) |
| Tools | First commit from cardano-init, ContractsLibrary v0.2.0, Aiken, MeshJS and Yaci DevKit: [Pre-existing and open-source components](#pre-existing-and-open-source-components) |

<p align="center">
  <img src="docs/assets/flow.gif" width="100%" alt="The lovegate.one homepage stepping through its feature menu: hand over a key with a budget, period, expiry and payees; the agent pays alone inside the policy with the protocol fee; a payment above the owner's limit waits for the owner's co-sign; a cold treasury drips into the account; every vault spend leaves a trail. Its figures, such as 100 tADA an hour, are the homepage's illustration, not preprod readings. Labelled testnet only, not audited.">
</p>

**The flow, step by step** (the GIF is the homepage's illustration, with example figures): 1. the owner hands the agent a key with a budget, an
expiry and a payee list; 2. inside that policy the agent pays alone, and each
refill pays the protocol fee; 3. above the owner's limit a refill waits for the
owner's co-sign; 4. a cold treasury drips into the vault on a schedule; 5. every
vault spend leaves a trail. **On preprod, the most a stolen agent-3 key can take is its 6.22
test ADA wallet plus 30 test ADA an hour, until you freeze it: 88 seconds in an
earlier preprod run.** (agent-3 read on 11 Dec 2026.)

<img align="right" width="380" src="docs/assets/console-agent-1.png" alt="The treasury console's card for the live preprod vault agent-1: budget left today, float, loss limit, key expiry, the owner co-sign amount, its recent refills with their protocol fees, a disbursement trail CSV button and two active vesting drip locks">

A DAO or team treasury that lets an AI agent pay for APIs, data or compute has
to hand that agent a key, and a key has no limit. LG1 gives each agent a
**vault** on the
[ContractsLibrary](https://github.com/input-output-hk/contracts-library) smart
wallet with limits the chain enforces:

- a **loss limit**: a hijacked agent key takes at most its float plus its budget
  each period, until the key expires or you freeze it;
- **agents that refill themselves** inside that limit, paying sellers from a
  small hot float;
- **one switch that stops every agent** of a fleet from spending its vault
  (what is already in a float stays the agent's to spend);
- an **owner co-sign** for any single vault spend above a set amount;
- the owner can **always close a vault** and take back everything still in it.

Every agent refill pays a small **protocol fee** to the protocol treasury, from
the same script as the limits. No server sits between the agents and the chain,
and none holds a key.

Pictured: the live vault agent-1 in the treasury console, read from preprod.

<br clear="right">

## Hackathon requirements

| Requirement | Where it is met |
|---|---|
| First commit from `cardano-init` | The first commit is the untouched output of cardano-init 0.6.1 (`--contracts-library --devnet yaci`); see [Pre-existing and open-source components](#pre-existing-and-open-source-components) |
| Uses ContractsLibrary | The smart wallet, Settings, recipient allow-list, fee cap and linear vesting scripts of v0.2.0, unmodified; this project adds the `agent_rule` and `drip_forwarder` scripts |
| `just build`, `just test`, `just frontend` | All three run from the repository root; see [Run it](#run-it) |
| Tests | 56 Aiken unit and property tests, off-chain unit tests, and a devnet suite that sends attacks to a node; the [attack catalogue](spec/agent-vault.md#attack-catalogue) names the test that sends each attack and lists those no test sends yet; see [Tests](#tests) |
| Deployed on a testnet | Two vaults, the fee and fleet Settings and a drip on preprod, with every transaction linked in [Deployed on preprod](#deployed-on-preprod); `just verify-deployment` checks the record against the blueprint offline |
| Specification and security | [`spec/agent-vault.md`](spec/agent-vault.md): actors, transactions, invariants, threat model and a numbered [attack catalogue](spec/agent-vault.md#attack-catalogue) (A1 to A48), each attack tied to the script that refuses it and, where one exists, the test that sends it |
| Business pitch with profitability | [`pitch/pitch.pdf`](pitch/pitch.pdf), [`pitch/one-pager.pdf`](pitch/one-pager.pdf) and the [talk track](pitch/talk-track.md) |
| Team | Morgan ([@MorganOnCode](https://github.com/MorganOnCode)) |

## How LG1 differs from other agent wallets

Several agent wallets put on-chain spending limits and a recipient allow-list
on a ContractsLibrary smart account. LG1 has those too: a budget per period,
key expiry, the allow-list and the fee cap. These four things set it apart.

| | What it means for the owner |
|---|---|
| **One switch freezes a whole fleet** | One fleet Settings change stops every agent's vault spends from the next spend on, without touching each vault; the owner can still close any vault |
| **Loss limited to float plus budget** | A hijacked agent takes at most its small float plus the budget each period, until its key expires or the owner freezes the fleet |
| **A cold treasury drips into the vault** | The treasury signs one linear vesting lock that pays into an agent's vault on a schedule; anyone can crank each release, so no treasury key signs a top-up |
| **A disbursement trail for DAO treasuries** | A CSV of each confirmed agent spend from a vault, with who signed where the provider serves it and a note when the history is incomplete |
| Also | MCP tools that give a model its vault as four tools; a self-refilling float that pays sellers over HTTP 402; a co-sign queue for refills above a set amount |

It is built first for DAO and team treasuries whose agents spend the treasury's
money: the treasury keeps the owner key, sets each agent's budget, and gets a
disbursement trail of each vault's confirmed agent spends (a refill names the
agent's float; what the agent then buys from the float is its own small hot
balance, outside the trail). Agent operators running their own agents are
a second market for the same vault. The alternatives are a hot wallet refilled
by hand, or a service that holds the key and applies limits off-chain.

The AlphaGrowth Cardano DeFi Ecosystem Audit (September 2026) found that "an
agentic wallet with policy-bounded keys ... were not identified" on Cardano
(section 2.20, page 21), and that the missing smart account is one that
"supports modules and spending policies, and is integrated across applications
as a signer" (section 2.15, page 20); this vault is built for that gap.

## What it may and may not claim

| It does | It does not |
|---|---|
| A hijacked agent takes at most the float plus the budget each period, until the key expires or the owner freezes the fleet | Check every payment on-chain: payments from the float are bounded by the refill rules, not checked one by one |
| The chain enforces the limits; no service holds the key | Carry an audit or formal verification: neither this code nor the ContractsLibrary preview is audited |
| The owner can always close the vault and take the funds back | Protect against a stolen owner key, or against quantum attackers: all keys are Ed25519 |
| The protocol earns a fee on each refill (see the preprod transactions below) | Let the protocol move or take vault funds, or stop the owner closing a vault. A broken fee config does stop agent refills until it is fixed |
| The fee can rise only to a ceiling (1%; a 1 ADA floor for ADA vaults, the owner's chosen cap for a token vault's floor) and only after a public delay | |

## How it works

```mermaid
flowchart TB
  owner["<b>Owner</b><br/>treasury key"]
  subgraph vault["Vault: ContractsLibrary smart wallet"]
    direction TB
    rule["<b>agent_rule</b> (this project)<br/>agent key and expiry<br/>budget per period<br/>owner co-sign above an amount<br/>protocol fee"]
    allow["<b>full_recipient_allow_list</b> (library)<br/>float, treasury, approved sellers only"]
    cap["<b>fee_cap</b> (library)<br/>network fee at most 3 ADA"]
    floor["<b>M-of-N floor</b> (library)<br/>agent keys from the fleet Settings"]
  end
  float["<b>Agent float</b><br/>hot key"]
  sellers["<b>Sellers</b><br/>HTTP 402 APIs"]
  treasury["<b>Protocol treasury</b>"]
  owner -- "funds, sets rules, freezes, closes: no protocol fee" --> vault
  vault -- "refill, checked on chain" --> float
  vault -- "protocol fee" --> treasury
  float -- "pays" --> sellers
```

Every agent spend from the vault must pass all four checks. One agent's day,
as the MCP tools and the console run it:

```mermaid
sequenceDiagram
  autonumber
  participant A as AI agent (MCP)
  participant S as Seller API
  participant F as Agent float
  participant V as Vault
  participant T as Protocol treasury
  participant O as Owner
  A->>S: Ask for data
  S-->>A: HTTP 402: pay 1 ADA
  A->>V: vault_pay finds the float low and refills
  V->>F: Refill inside the day's budget
  V->>T: Protocol fee, same transaction
  F->>S: 1 ADA
  A->>S: Ask again with the payment's transaction hash
  S-->>A: Data, once the payment is on chain
  A->>V: vault_refill above the co-sign amount
  Note over A,O: Waits in the co-sign queue
  O->>V: Co-signs
  V->>F: Refill, with its protocol fee to the treasury
  O->>V: Freezes the fleet
  A-xV: Next refill refused on chain
```

- **Vault**: one ContractsLibrary smart wallet per agent, unmodified. Its admin
  is the owner's key.
- **Fleet Settings**: one ContractsLibrary Settings instance per owner holds the
  wallet's `WalletConfig` (the fleet's agent keys). Freezing sets its threshold
  above the number of agents, so every vault's next spend fails.
- **Protocol Settings**: a second Settings instance holds the fee config
  (treasury, rate, an ADA floor and per-token floors). Each refill pays the
  larger of floor and rate in the vault's own budget asset. A change waits out
  the instance's apply delay, and the rule refuses values above its ceilings.
- **`agent_rule`** (`on-chain/validators/agent_rule.ak`): the script every
  vault spend runs that this project adds. The fee lives in the same script as
  the limits because the owner can remove any rule from their own vault: no
  fee, no limits.
- **`drip_forwarder`** (`on-chain/validators/drip_forwarder.ak`), optional:
  the beneficiary of the library's linear vesting locks that feed a vault on a
  schedule (see "Feed a vault on a schedule" below). It runs only when a lock
  is claimed and never on a vault spend.

The full specification, invariants and threat model are in
[`spec/agent-vault.md`](spec/agent-vault.md), and its
[attack catalogue](spec/agent-vault.md#attack-catalogue) numbers every attack
the scripts refuse, with the test that sends it or a note that none does yet.

## Deployed on preprod

The demo ran on the public preprod test network through Koios's public API,
with test-only wallets. [`deployments/preprod.json`](deployments/preprod.json)
is the full record, and the console reads it (`just frontend`).

### Check the record against the blueprint

```bash
just verify-deployment                       # deployments/preprod.json
just verify-deployment path/to/record.json   # another record, its path from the repository root
```

It rebuilds the on-chain blueprint, then derives again, offline, every address
and script hash the record pins: both Settings policies and addresses, and for
each vault its address, wallet, `agent_rule`, recipient allow-list and fee-cap
scripts, its drip forwarder and every `agent_rule` it used before a limits
change. It also checks that every reference script the record lists, keyed by
the hash of the script its transaction carried, is one of that vault's scripts,
and that every vault creation and drip registration in the transaction log
names a vault the record lists. It prints one line per value and exits non-zero
on any mismatch. It reads only the record and the blueprint: no provider, no
network, no key. It installs and downloads nothing either, so run `just build`
once first to fetch the Aiken packages and the off-chain dependencies.

A changed validator, a different library version or an edited address in the
record makes it fail and name the value, for example:

```
vault agent-1
  FAIL  address
          recorded addr_test1wr4pwc9qesdek4nqk5d7tyntwqsy6w5f4kvc5hw5xcl2kjgq04uph
          derived  addr_test1wr4pwc9qesdek4nqk5d7tyntwqsy6w5f4kvc5hw5xcl2kjg304uph
```

The command line writes these pinned values when it launches a Settings
instance, creates a vault, changes its limits or registers its drip forwarder,
and a limits change keeps the limits the earlier rule had.

| What | On preprod |
|------|------------|
| Vault agent-1 (open, the live example) | [`addr_test1wr4pwc9qes…304uph`](https://preprod.cardanoscan.io/address/addr_test1wr4pwc9qesdek4nqk5d7tyntwqsy6w5f4kvc5hw5xcl2kjg304uph); vault NFT policy [`ea1760a0…3eab49`](https://preprod.cardanoscan.io/tokenPolicy/ea1760a0cc1b9b5660b51be5926b70204d3a89ad998a5dd4363eab49) (token `vault`) |
| Agent-1's float | [`addr_test1qqxxp29fth…w9mzvv`](https://preprod.cardanoscan.io/address/addr_test1qqxxp29fthrwj3xfx49tyzduxrwdr3r3w5ynaygs944vlef4supk404deq32gdyun7m9vxhgcd6q27pjv62q08y0heyqw9mzvv) |
| Agent-1's `agent_rule` (the withdraw-0 script every vault spend runs) | script hash `72020c2790037c38be2bad57591b60589d31cb903d733009aeee4f1f`; reward address [`stake_test17peqyrp8jqphcw979wk4wkgmvpvf6vwtjq7hxvqf4mhy78c6gule2`](https://preprod.cardanoscan.io/stakekey/stake_test17peqyrp8jqphcw979wk4wkgmvpvf6vwtjq7hxvqf4mhy78c6gule2) |
| Vault agent-2 (closed by the owner) | [`addr_test1wq7mqjg79f…j8dd5w`](https://preprod.cardanoscan.io/address/addr_test1wq7mqjg79fm0p9xg8wv7lhq29023mu99l4qtysm33jy2nggj8dd5w); vault NFT policy [`3db0491e…88a9a1`](https://preprod.cardanoscan.io/tokenPolicy/3db0491e2a76f094c83b99efdc0a2bd51df0a5fd40b243718c88a9a1) (burned on close) |
| Protocol treasury, which every refill pays | [`addr_test1qq9j9mc7lr…4n4sr3`](https://preprod.cardanoscan.io/address/addr_test1qq9j9mc7lr4m0cat8gsnwt928j2ur3tc26emnmm8sx5ckz7j2sqsdnph3llu72g9ehwkg7v8pm88yfrphsq5nw6dacds4n4sr3) |
| Protocol fee Settings (50 bps, 1 ADA floor, 24 h change delay) | [`addr_test1wzt9v8el54…4wzpcq`](https://preprod.cardanoscan.io/address/addr_test1wzt9v8el540e4wzzrvw32sywll2nk0eut7k2g8dcuwknczg4wzpcq), policy [`96561f3f…ad3c09`](https://preprod.cardanoscan.io/tokenPolicy/96561f3fa55f9ab8421b1d15408effd53b3f3c5faca41db8e3ad3c09) (token `settings`); [launch transaction](https://preprod.cardanoscan.io/transaction/b17a0e332157148b67247fd43ebf8ca5f87aee52812b87fe44bf1d4704d50064) |
| Fleet Settings (the freeze switch) | [`addr_test1wpccg3pc0g…gyjyg9`](https://preprod.cardanoscan.io/address/addr_test1wpccg3pc0gwtgvfj4d82up3sawwz90p37n8qghxs9j77v4sgyjyg9), policy [`71844438…bde656`](https://preprod.cardanoscan.io/tokenPolicy/718444387a1cb43132ab4eae0630eb9c22bc31f4ce045cd02cbde656) (token `settings`); [launch transaction](https://preprod.cardanoscan.io/transaction/aff7ac94c99340abbac8465bc84fc4b640924f337211f28344a0a2be59b99e28) |
| Agent-1's drip forwarder | script hash `c2405082c4fd779b6283893e7bf68509a94b508e314d732f2d23c30d`; [registration](https://preprod.cardanoscan.io/transaction/feea8ab4aae4f267c192463800f5483a6f41c97f02d2a7f9c3bc8dbe0c56ec8d); locks [3 ADA over 1 day](https://preprod.cardanoscan.io/transaction/372974458191dcce5a9de5c934e1739e172d2e4bce40baf14501836d410ebe5c) and [3 ADA over 3 days](https://preprod.cardanoscan.io/transaction/21d9fef5782ac9d464cef10b8113384ff5adb4ab2b89f102d5ddeca760b6dbe6) |

Transactions from the run, in order:

- Refill of 10 ADA, which paid the treasury 1.14 ADA: [c66321ce…](https://preprod.cardanoscan.io/transaction/c66321ce621dc33325539d0e48e5c2f617f7c40807ac10b0a7f4a57bdca3907f)
- Three purchases from the demo seller, 1 ADA each from the float: [a7d8613d…](https://preprod.cardanoscan.io/transaction/a7d8613dba06d33c99302fe0cf8fb5947d790d7ad9bd5ab4594993e35eee5e18), [da367509…](https://preprod.cardanoscan.io/transaction/da367509417e78512c99d5c1e5a02eabf05e4873161dc740a976dc0d0e69735a), [e8bacf95…](https://preprod.cardanoscan.io/transaction/e8bacf955aa30623ef19d530f2058d93fad90038c2d03771755ca0bc64c2750d)
- Refill of 21 ADA, above the co-sign amount, co-signed by the owner: [86d47b79…](https://preprod.cardanoscan.io/transaction/86d47b7932894a3ea6a242368f4df82c4e0bb629616fccc96e63a98dec564374)
- Limits changed: [1dfb0c15…](https://preprod.cardanoscan.io/transaction/1dfb0c1573d631e8784be4d55e1e9bd986a1628986f2cbe767362bc92cb42db2)
- Fleet frozen ([proposal](https://preprod.cardanoscan.io/transaction/c3c6a1b6a24c1a9d383c9772a711595a67a99a908261349c3988e64705ec812e), [applied](https://preprod.cardanoscan.io/transaction/1ee06d79f179a73d783ce0887c0d8f813b1bf79078341d66d78a1bbaaec86f6a)) and unfrozen ([proposal](https://preprod.cardanoscan.io/transaction/e43b3802ea10256b1dc0da76917a38d521238a0e2b313500bc9971028171b1ee), [applied](https://preprod.cardanoscan.io/transaction/b008dd37dc21bf41abe4924c1a6cf0fbdc11dd484025c1219bd4c45aff96ea2f)) from the command line; the over-budget, expired-key and frozen spends were refused before anything was sent
- Agent-2 closed by the owner: [4a31fb90…](https://preprod.cardanoscan.io/transaction/4a31fb905f131a5f30afc3eb0c226a28f85bcb0b5837db3748294ecaaa198c6f)
- From the console with a browser wallet: a co-signed 11 ADA refill [c6eddfe0…](https://preprod.cardanoscan.io/transaction/c6eddfe0f627fb9961995024a206112d898ac536171acc6e79ea9485d27ab1f9), the fleet frozen ([proposal](https://preprod.cardanoscan.io/transaction/3d45bdc96dcf093a60b1248cc3fc53a1ff76a1008aa6e08582f29116710dc61e), [applied](https://preprod.cardanoscan.io/transaction/f193d331dd71640ffd2eda3a7ba15d4b0bd37f56f3b74a23b9ed2e651def1c44)) and unfrozen ([proposal](https://preprod.cardanoscan.io/transaction/5cde5325ed22af48f4bf96343e20504ac6e86ec1730b10ad95a61962defa7a57), [applied](https://preprod.cardanoscan.io/transaction/b278e0023672e8b5b76c3f7c63d4224b2be1f2b900db79a1f61a39ed8f583963))
- From the MCP server: a 2 ADA refill [0b15b95e…](https://preprod.cardanoscan.io/transaction/0b15b95efadb18b6ed835f11483d0e7e30ce05684b4670274f0699a246da1d0c) and a 1 ADA payment to the seller [cccf06bd…](https://preprod.cardanoscan.io/transaction/cccf06bdab2ba8e443ea4159c4253dff9a89f28f6a48382f4b71b050a873f76a)
- A drip move from the console: 0.036909 ADA left a lock and reached the vault, and the wallet that sent it paid only the network fee: [5750c87e…](https://preprod.cardanoscan.io/transaction/5750c87ec41aaf3577396bcb90243473d52e275decb9b78fba5879822d6b2e34)

After the run the console showed 4.55 ADA of protocol fees earned: four
refills at 1.14 ADA each.

To present this deployment, follow the
[demo walkthrough](docs/demo-walkthrough.md): it reads the live vaults with no
keys, follows these transactions in order, and lists the live commands by the
keys they need. The [video script](docs/video-script.md) has an optional
three-minute video and a plan for a 20-minute pitch call; the three-minute
video and a 60-second vertical cut are recorded in [`docs/video/`](docs/video/README.md).

## Measured costs

Measured on a local Yaci DevKit devnet by the integration test, which prints
them (`just test-integration`), and read from the preprod run's transactions.

| What | Devnet | Preprod |
|------|--------|---------|
| ADA a vault locks | 75.48 ADA: 67.97 in its reference script outputs, which the owner holds and can spend back separately; 6 in stake deposits for its three scripts and 1.51 in the vault output, both returned on close | The same 67.97 ADA of reference scripts and 6 ADA of deposits for agent-1 |
| Network fee per refill, scripts by reference | 0.60 ADA (1.02 ADA with the scripts attached) | 0.59 to 0.74 ADA across the run's refills |
| Protocol fee output on a small ADA refill | 1.14 ADA: the 1 ADA floor raised to the output's ledger minimum | 1.14 ADA |
| Freeze to the first refused spend | 23 s, with a 20 s proposal window and no apply delay | 88 s to apply the freeze, from the command line, with the earlier 60 s proposal window; the refused spend was a separate later command. On preprod the window now runs three minutes from when the proposal is built (from at most five minutes after the latest block), so a freeze there takes about two minutes longer to apply |

## Run it

Requirements: [just](https://just.systems) 1.37 or later, Aiken 1.1.24, Node 22,
and for the devnet tests `npm install -g @bloxbean/yaci-devkit@0.12.0` and `lsof`
(included on macOS; `sudo apt-get install lsof` on Debian or Ubuntu).

```bash
just build                               # on-chain blueprint, off-chain library, console
CARDANO_INIT_REQUIRE_DEVNET=1 just test  # Aiken tests, unit tests, devnet end-to-end suite
just frontend                            # the treasury console against preprod
just verify-deployment                   # deployments/preprod.json against the blueprint, offline
just app                                 # LG1, the user app, beside the landing page
```

`just app` serves LG1 by Lovegate at `http://127.0.0.1:4174`: the LG1 homepage at `/` (plain files in `app/home/`), the user app at `/app/` and an animated dashboard with staged numbers, for screen recordings, at `/dashboard/animated`. Behind a proxy that ends TLS, set `APP_PUBLIC_ORIGIN` to the public https address (for example `https://lovegate.one`): agents' MCP setup then uses it and the session cookie is marked Secure. The server refuses an http value. Set `APP_TRUSTED_PROXY_HEADER` to the header the proxy fills with the visitor's address (`CF-Connecting-IP` behind a Cloudflare tunnel) so each visitor gets its own sign-in allowance; use it only with a proxy that overwrites that header, because otherwise a visitor can set it. It is a separate client from the judges' landing page and the operator console in `frontend/`. Chain writes run against a local devnet when `.env` points at one, or on preprod or preview when `BLOCKFROST_URL` and `BLOCKFROST_PROJECT_ID` are set (in the root `.env` files or the provider file `DEVEX_PROVIDER_ENV` names): the key stays on the server, and signed-in pages reach the chain through its `/blockfrost` relay. Mainnet is never written. On a public network the fee settings every vault shares are launched only from `APP_OPERATOR_ADDRESS`, which is also their treasury; other accounts launch only their own fleet. The app opens on a seven-step setup wizard and a dashboard (Dashboard, Sessions, Approvals, Activity trail, Agents, Plan and billing, Settings) that anyone can look through without signing in; signing in with a CIP-30 wallet is needed only for steps that sign on chain and for an owner's own records. The wizard makes the agent's key in the browser and shows its words and the agent's token once; only the key hash and float address reach the server. On preprod the welcome step also offers I'm a judge, let me in, Use demo wallet and Skip for demo: each opens the dashboard at once on a funded preprod wallet (`APP_DEMO_ADDRESS` sets another), and that shared session can only read. `/dashboard` and `/onboarding` open the dashboard and the setup wizard.

The frontend also builds a one-page landing page, `landing.html` (served at
`/landing.html` by `just frontend`; code in `frontend/src/landing/`). It replays
recorded preprod runs of the hosted demo's agent-3: a payment, a refill waiting
for the owner and a fleet freeze, each linking to its recorded transaction,
with the balances moved by each transaction's own amounts. Adding 50 test ADA
and a refill the budget refuses are illustrations and name no transaction.
It reads nothing from the server and signs nothing, so a static build of it
can be hosted anywhere. Its figures, hashes and log rows live in
`frontend/src/landing/data.ts`.

Every push to main publishes a backup of lovegate.one on GitHub Pages
(`.github/workflows/pages.yml`): the homepage from `app/home/` at
<https://morganoncode.github.io/lovegate-one/>, with its app links pointing at
lovegate.one, and this replay at
<https://morganoncode.github.io/lovegate-one/replay/>. The site's `404.html` and
`offline.html`, which `just app` also serves, link the backup, and so do
`cf-500.html` and `cf-1000.html`, the pages Cloudflare can serve for
lovegate.one when its server does not answer.
`npm run build:pages` in `frontend/` builds the same files into
`frontend/dist-pages/`; it reads no `.env` or provider key file and passes no
environment variable to the page.

`just frontend` reads `CARDANO_NETWORK` from `.env` (preprod) and a provider
key from `.env.local`: copy [`.env.example`](.env.example) and set
`DEMETER_API_KEY`, `BLOCKFROST_URL` with its key in `BLOCKFROST_PROJECT_ID`
(a Blockfrost-compatible API such as a Demeter port, which takes the key in
its `dmtr-api-key` header), or `BLOCKFROST_PROJECT_ID` alone, or leave them
empty to use Koios's public API. The same keys can live outside the working
copy in `~/.config/devex-hackathon/provider.env`, which the console, the CLI
and the MCP server read after the project's own files. A Demeter key allows 5
requests a second. Each Node process (the CLI, the MCP server, the demo agent
and seller) sends a Demeter or `BLOCKFROST_URL` endpoint at most
`BLOCKFROST_MAX_RPS` requests a second (above 0 and at most 5; default 4),
spaced evenly. Each console page sends 4 a second, fixed: `BLOCKFROST_MAX_RPS`
does not reach the page. Processes and pages do not share a schedule, so two
pages, or a page and a command, on one key at once can go over the key's
limit: lowering `BLOCKFROST_MAX_RPS` lowers only the Node processes' share,
so keep one console page open per key. For a `BLOCKFROST_URL`, the console's dev
server instead relays the API under `/blockfrost` and adds the key itself, so
the page gets no key: every open page shares the relay's one request a
second, and the relay alone waits out a 429, with the same rules as below: a
Retry-After over a minute is answered at once, and a submit and its one
lookup are not sent again. The hosted demo below sets
`BLOCKFROST_MAX_RPS` for each of its processes so that together they stay
under the key's limit. A `BLOCKFROST_PROJECT_ID` for blockfrost.io is
neither paced nor retried. On a Demeter or `BLOCKFROST_URL` endpoint, a 429
holds the process's requests until its Retry-After, or 1, 2, 4 … seconds
without one; reads are then sent again, up to six times, and a Retry-After
over a minute fails the read at once. A transaction submit is never sent
again: its hash is looked up with one request, and unless the chain shows that
very transaction the submit is reported as unknown, naming the hash to check
before sending again. The key is handed only to the console the local dev
server serves, which also relays Koios (its public API sends no CORS header,
so a page cannot read it directly); a production build embeds no key and has
no such relay.
Each vault's card, closed vaults included, has a button that downloads
its disbursement trail as CSV, with a note when the reading could not be
checked as complete. Each row names who signed (agent, owner or another key),
read from the transaction's key witnesses, or "unknown" where the provider
serves no transaction bytes (a Yaci devnet keeps none by default).
Owner actions in the console (freeze, co-sign) use a
CIP-30 browser wallet.

#### Private hosted demo mode (demo branch only)

A hosted demo can instead sign the owner's console actions (co-sign,
freeze, unfreeze, change an ADA vault's limits, add 50 test ADA to an ADA
vault) on the server with a test owner key, and decline a waiting refill by
removing its queue file, which sends nothing. Anyone who can open that page acts as the owner, so it runs on
public preprod only, and on a private network address only. Its chain
connection is Koios's preprod API, or a Blockfrost-compatible API at
`BLOCKFROST_URL` (such as a Demeter endpoint, from the provider file) whose
`/genesis` is preprod's: network magic 1, started 1654041600. The page reads
that API through the dev server's `/blockfrost` relay, so the key stays on the
server; the page gets no provider setting at all, the server installs only
the provider route it selected (`/blockfrost`, or `/koios` for Koios's API),
and that route serves every answer as JSON (`nosniff`, no active content)
with a fixed body for errors.
The console needs the same `CARDANO_INIT_EXPECT_CONNECTION` as the signer and
agent, and refuses to start when its connection is another (a different URL or
key), when `DEMETER_API_KEY` is set, or when the Blockfrost pair cannot be
relayed for this network:

- `just -f off-chain/Justfile owner-signer` starts the signer on 127.0.0.1
  (`OWNER_SIGNER_PORT`, default 4403; `OWNER_SIGNER_ORIGINS` names the page's
  origin). It holds no key: each action runs the CLI's `cosign`, `freeze`,
  `unfreeze`, `vault-limits` or `deposit` (always 50 ADA), which reads
  `off-chain/.env.local`. It refuses
  to start on a devnet, on another network, or through an API that does not
  show preprod's genesis, and
  returns only a receipt (steps and transaction hashes), never the command's
  output. A command that stops after it may have submitted says so: check the
  chain before acting again. The page names each press with a request id it
  keeps in the browser before sending; the same id sent again gets the job it
  already started, and a reloaded page finds that job by its id instead of
  pressing again. The signer keeps its latest 20 jobs in memory only: after
  a restart, or once a job leaves those 20, its id is unknown and the page
  asks the operator to check the chain. Every press, a decline included,
  also names the fleet the page showed, and a deposit or limits change the
  exact vault (its name and the output it was created from); the signer
  refuses a press for any other, and the command it runs checks the record
  it signs from, and later writes into, against the same names.
  Before it runs a co-sign or limits change, the signer writes that step to
  `.owner-unreconciled.json`; when the file cannot be written, it sends
  nothing and says so. It adds the transaction's hash and marks the step
  signed when the CLI signs it (from then on it may have been sent), marks
  it confirmed when the chain shows it, and also holds it in memory should
  the file stop being writable. Only the job that wrote a step changes it.
  It shows the step at `/owner/info`. Until the chain and the files agree
  (the deployment record lists the change, or the co-signed request's queue
  file is gone) it refuses deposits, co-signs and limits changes; freeze
  stays on. A step a stopped signer left is settled from the chain, one
  lookup at a time, never signed again; a co-sign whose request expires can
  no longer land and clears with it. A file it cannot read counts as an
  unsettled step, and so does one kept before the CLI signed, as nothing
  then tells whether it was sent: check the vault on chain before removing
  that file. Decline removes a waiting request's file, except while the
  file cannot be read or that request's co-sign may have been sent; removing
  a request already co-signed on chain is answered, logged and shown as
  cleared, not declined. Every page shows the same: after a missed limits
  change the budget is unavailable, a co-signed request is no longer
  offered, and a request whose approval may still land waits for the chain,
  not for the owner. The live agent, which runs beside the signer, does not
  wait for a request the signer keeps as confirmed.
- The console relays `/api/owner` to it when started with
  `OWNER_SIGNER_PORT` set, only under the dev server (never `vite preview`),
  and only when its `--host` is loopback or `OWNER_CONSOLE_HOST`, which must
  be this machine's own Tailscale address. The page sends owner actions only
  to the signer, and turns them off while the signer is unreachable or acts
  on another deployment than the page shows. Each press names the fleet its
  control was drawn for, and the signer runs nothing for a press naming
  another fleet than the one it acts on; the command it runs reads only that
  fleet's deployment record, before it signs and when it logs. Each press
  also names the latest action the page read from the signer, which runs it
  only if no other press started since: of two presses made on the same
  reading, from two tabs or two browsers, only the first runs. After an
  action that may have submitted before it failed, the signer runs no other
  press until a page showing the fleet that action ran for says "I checked
  the chain". A page loaded meanwhile shows that action with its owner
  controls off (read-only while the readings on screen are of another fleet
  than the signer acts on), and turns them back on only once the signer
  answers that it let that action go.
- Keep the files holding keys outside the console's tree: run the signer, the
  CLI and the agent from a separate copy and point the console at it with
  `CONSOLE_DATA_ROOT`, which it reads the deployment record, the co-sign
  queue and the live agent's log from.
- `just -f off-chain/Justfile live-agent <name>` runs a demo agent that does
  not stop: a paid call each round, refills as its float runs low, and now and
  then a refill above the co-sign amount for the owner. It pauses purchases
  while the fleet is frozen (the freeze blocks vault withdrawals; the float is
  the agent's own wallet) and while one of its refills waits for the owner.
  It keeps 4 ADA in its float for the next refill's own fee: below that plus
  a call's price and its network fee (at most 1 ADA: a plain payment's fee on
  preprod's parameters) it asks for a refill instead of paying, and it signs a
  call only when the float's outputs the payment is built from, less the call
  and the payment's own fee, keep the 4 ADA. The refill is the most it may
  take without the owner (the co-sign amount less its protocol fee), or 6 ADA
  when that is more, cut to what the budget left pays with its protocol fee;
  when not even 6 ADA fits, it asks for none and says so. A
  refill it sends is logged with its hash before it waits for it to land. A
  refill, and each call payment, is held by its hash, its signed validity
  end (a call is valid for 600 slots), one input it spends and what it moves
  from the moment its bytes go to the submitter, so one whose answer is lost, times out or fails after sending
  is never followed by another: each round first looks them up, and the
  agent spends nothing until the chain shows a held transaction (a refill
  also where the float's and the vault's outputs are read: they list its
  output there or, once a later transaction spent that output, the output
  of the spender the address's history names, read from the refill's own
  block on, through transactions whose scripts passed only; the history
  naming the refill alone is not enough, and an output the transaction index
  reports spent does not count though the outputs still list it, nor does one
  whose spent status the index leaves out (only Yaci's store, which keeps no
  such field, is read as reporting none). A check makes
  the refill's own lookup, then for each of the two addresses one read of its
  outputs (a request per page of them) and at most twenty more requests,
  each counted with any retry of a refused one and a provider's own fallback
  requests (Koios's transaction-CBOR validity read, Yaci's block read), so up
  to 40 such requests a check; a transaction whose outcome cannot be read yet
  is asked again rather than taken as failed; the next check goes on where
  it stopped), or until a lookup made after the
  chain's tip passed its validity end shows plainly that there is none (a
  404; on Koios, an empty answer) and the transaction index then shows the
  input it spends unspent, or spent by another transaction (an index that
  cannot say keeps it held, as does a hold taken over without an input).
  On Koios a lookup whose row does not say whether the scripts passed is
  answered from the transaction's own bytes, as the owner signer reads it. A transaction whose scripts failed on chain settles at
  once, having moved only its collateral. Any other answer keeps it held.
  While either is held, the agent's submitter refuses every other
  transaction, payment or refill, and the held one's own bytes too. A call payment found on
  chain this way, which must also be past the float's outputs, is finished
  then: the agent pays nothing more that round. Each confirmed payment's
  receipt is owed in `live-agent-receipts-<name>.json` before its hold
  goes, and the seller is asked for it, by the payment's hash, every round
  until it serves that payment's call (or says it already served that
  payment; its answer that the payment is still being checked keeps the
  receipt owed); the payment is never sent again. The holds are saved to
  `live-agent-held-<name>.json` and `live-agent-held-payment-<name>.json`
  beside the log before the submit, with what each moves, and a hold or
  receipts file that cannot be read stops the agent. A transaction an
  earlier version of the agent left in `.live-unsettled.json` is moved into
  the matching hold before either opens, with what it moved and whether
  that was already reported; if it cannot be, or either hold already holds
  a transaction, the agent does not start. That earlier version reads only its own journal, so it must not
  run again while a hold file names a transaction. Each round reads the co-sign queue before the balances.
  A request whose co-sign the chain already shows is removed as landed,
  expired or not, and only while the deployment record is still the fleet
  the round read. An expired request is removed only once the tip's time, read and checked,
  is a slot past its validity end and the chain shows it absent or landed (a
  co-sign sent just in time); an owner co-sign from the CLI or the console
  removes its entry only once the refill is readable at both addresses, and
  a queue file that cannot be read counts as waiting. To lend the float to
  another task, create `live-agent-pause-<name>` in the agent's folder: from
  the next round with nothing of its own held or waiting for the owner, the
  agent logs that it is paused and spends nothing until the file is removed,
  then reads the float afresh. Errors reach the service journal as their
  stage, a known error name and code, and HTTP status only. A low-float
  refill waits for the owner only when 6 ADA and its fee are above the
  co-sign amount; an unanswered request that expires never leaves the float
  unable to build its replacement.
- In this mode the server puts the landing page at `/`, its replay beside a
  link to the live console at `/live`. The live console
  (`frontend/src/demo.ts`) takes the operator console's place: three
  numbered steps (fund the vault, watch the agent spend, approve a bigger
  refill), the live agent's money moving between vault, wallet and seller,
  each payment's stages (built, signed, sent, on chain), a status for every
  agent, and freeze as a secondary emergency stop. It reads the live
  agent's log as parsed state at `/api/live-agent/status` every 5 seconds,
  and the chain every 90 seconds. It shows no wallet button; More holds a
  check of whether a browser wallet would connect. It runs on preprod only:
  the console refuses to start in this mode for any other network. To serve
  it under an HTTPS name in front of the dev server (for example with
  `tailscale serve`), set `CONSOLE_PUBLIC_HOST` to that name and add its
  origin to `OWNER_SIGNER_ORIGINS`. The console's server forbids other
  pages to frame any of its answers, its API, relays and the proxied signer
  included (`X-Frame-Options: DENY` and `frame-ancestors 'none'`), so no
  page can steer a click onto an owner action. The
  [demo walkthrough](docs/demo-walkthrough.md#the-hosted-demo-console) says
  what each step shows. `OWNER_DEPOSIT_VAULT` names the one vault "Add 50
  test ADA" funds, the live agent's; unset, the signer adds to none. A
  deposit or limits change waits while a refill request for that vault is
  waiting, since it would void the request. The console's queue deletion
  serves only the local wallet console; the hosted page declines through
  the signer.
- The live agent acts every `LIVE_ROUND_S` seconds (default 30).
- To stop the mode, stop the signer and the live agent and start the console
  without `OWNER_SIGNER_PORT`.

On a machine where port 3001 is taken, set `YACI_NODE_PORT` (for example
`YACI_NODE_PORT=4011 just test`) to move the devnet node.

### Operate a vault from the command line

Put test-only wallets in `off-chain/.env.local` (see
[`off-chain/.env.example`](off-chain/.env.example)). The repository ships the
published preprod deployment in `deployments/preprod.json`, which the console
and the read-only commands (`just status`, `just trail`) use as it is. To
create a deployment of your own, move that file away first, for example
`mv deployments/preprod.json deployments/preprod.published.json`:
`fund-protocol` and `protocol-init` refuse to start while a deployment is
recorded, so nothing is sent before you do. The demo plays a team
treasury (the owner key) giving its research agent a daily budget to buy data
from a paid API:

```bash
cd off-chain
just fund-protocol 20                    # the owner pays the protocol wallet's launch costs
just protocol-init 50 1000000 86400000   # fee 0.5%, 1 ADA floor, 24 h change delay
just fleet-init
just vault-create agent-1 50 24 20 7 200 <seller address>
                                         # the treasury funds 200 ADA: 50 ADA a day, co-sign above 20 ADA, 7-day key
just refill agent-1 10                   # the agent refills its float
just demo-seller &                       # a paid data API answering HTTP 402
just demo-agent agent-1 3                # the research agent buys three calls, refilling itself
just try agent-1 100                     # shows the rule refusing an over-budget refill
just trail agent-1                       # every payment out of the vault, as CSV and JSON
just vault-limits agent-1 30 10 14       # owner lowers the budget to 30 ADA a day, co-sign above 10, new 14-day key
just freeze                              # stop every agent
just close agent-1                       # the owner takes everything back
```

`just demo-preprod <transcript>` runs this whole path in one go with a second
vault, adds a co-signed refill, an expired key and a freeze, closes the second
vault rather than agent-1, and keeps every command's output in the transcript
(the demo seller's own log goes to `off-chain/seller.log`). It runs only on preprod or a local devnet,
refuses to start over an existing deployment, and pins the connection it
checked first: if `.env` changes mid-run, the next command stops instead of
acting on another chain. The demo agent and seller get no operator key; the
agent's own key reaches it through its environment, never its arguments.

### Feed a vault on a schedule (vesting drip)

Instead of funding a vault in one go, the treasury can lock ADA in the
ContractsLibrary's linear vesting with the vault's drip forwarder as
beneficiary. Anyone may then move what has vested into the vault; the
forwarder approves only a claim that puts all of it there. ADA vaults only.

```bash
just drip-init agent-1          # register agent-1's forwarder, once
just drip-lock agent-1 300 30   # 300 ADA vesting into agent-1 over 30 days
just drip-crank agent-1         # any wallet moves what has vested (here the protocol's)
just drip-status agent-1        # each lock: scheduled, releasable now, still locked
```

The treasury signs once per lock and the vault holds only what has vested. A
lock cannot be cancelled before its recovery time (a day after its end).

### Give an AI agent its vault over MCP

`mcp/` is an MCP server that holds only the agent's key and offers four
tools: `vault_budget` (budget left this period, float, co-sign amount, key
expiry, whether the fleet is frozen), `vault_refill` (move an amount from the
vault to the float; above the co-sign amount it waits for the owner),
`vault_pay` (pay an approved seller from the float, refilling first when
needed; it refuses any other payee and pays nothing while the fleet is frozen) and
`vault_pending` (its refills waiting for the owner, and until when). Amounts
are in the budget asset's smallest unit. The vault enforces its limits on
chain, so a model calling the tools can spend no more than the key may.
`vault_pay` also refuses a script address, because a payment from the float
carries no datum and could be locked there for good; that refusal is a client
check, not an on-chain rule. A
refused call answers with its error and a `refusal`: the `rule` that refused
it (such as `budget-per-period`, `vault-balance` or `fleet-freeze`), whether the
client or the chain refused it (`by`), `why`, and what to try instead
(`tryInstead`). Arguments the MCP SDK rejects as malformed never reach a tool, so
those answers are plain error text with no `refusal`. Point an MCP client's server command at:

```bash
just -f mcp/Justfile serve agent-1
```

An agent connected from the user app uses `just -f mcp/Justfile serve-own <name>`
instead. That command reads the vault from the app with the agent's token, not
from `deployments/`. The app prints the command and the token when the agent
is registered. On a local devnet the MCP server gives an agent's spends a
four-minute validity window instead of ten, because a young devnet's ledger
refuses validity past its time horizon; an approval in the app must land
inside that window.

It shares the operator commands' deployment record and co-sign queue, so
`just cosign <id>` in `off-chain/` approves a refill it queued. It reads the
vault's record again on each `vault_budget`, `vault_refill`, `vault_pay` and
`tool_rent` call, from the app or from `deployments/`,
so a running server follows a limit change without a restart. It takes only
a record of the vault it started with, not a new vault funded under the same
name. If that read fails or stalls, it keeps the record it read last. The server
process gets only this agent's key; it never reads the owner's or the
protocol's.

### Rent tools from the tool gateway

LG1 also runs its own tools that an agent rents one call at a
time, paid from its float: `off-chain/src/demo/gateway.ts`, a local,
testnet-only gateway in the shape of HTTP 402 payments. `GET /tools` is a free
catalog; each tool costs 1 ADA a call:

| Tool | Route | What it answers |
|------|-------|-----------------|
| Spending trail | `GET /tools/trail?address=…&limit=20` | Every payment out of an address in its latest transactions, as CSV and JSON; a transaction that also spends other addresses counts net, and one whose scripts failed counts only its collateral |
| Chain read | `GET /tools/read?address=…` | An address's UTxOs, its ADA and other assets, with no API key of the caller's own |
| Transaction check | `POST /tools/tx-check` with `{"tx": "<CBOR hex>"}` | Whether an unsigned transaction's scripts accept it, and for each that refuses it, the script's hash, the redeemer and its message; evaluated on a node through the chain provider's Blockfrost-compatible `utils/txs/evaluate/utxos`, against the outputs it spends as their own transactions made them, so it can be judged after those outputs are spent; signed transactions are refused. Not supported: a transaction that spends, reads or puts up as collateral an output carrying a native (non-Plutus) reference script; the gateway takes the payment for one but cannot answer it on this version |

A paid route answers 402 with an invoice made for that tool and that request
(a Blake2b digest of the tool name and its input). The agent pays the price to
the gateway's address in a transaction whose CIP-20 message (metadata label
674) names the invoice and the request digest, then sends the same request
with the payment's hash in `x-payment-tx`. The gateway waits for the payment
in a block, reads its bytes, and serves the request only if the memo names an
open invoice of that tool and that request and the transaction pays at least
the price to its address. The memo is read only when its hash matches the one
the transaction body commits to. Each payment and each invoice serves once,
and an invoice can be claimed for 24 hours; a payment for one request cannot
buy another. If the tool fails after a good payment, or the gateway cannot
check the payment, the same request with the same payment can try again.

```bash
cd off-chain
just tool-gateway &                      # GATEWAY_ADDRESS from the environment or .env.local
just rent agent-1 list                   # the free catalog
just rent agent-1 trail <address>        # pay 1 ADA from the float, get the trail
just rent agent-1 read <address>
just sample-tx agent-1 2 refill.cbor cut-fee redirect   # an unsigned refill, fee cut and payout redirected
just rent agent-1 tx-check refill.cbor   # each script that refuses it, and why
```

With `GATEWAY_ADDRESS` set, the MCP server adds `tools_list` (the catalog) and
`tool_rent` (rent one call; the payment goes through the same path as
`vault_pay`). The vault's rules govern a refill when the float is short; a
payment from a funded float is outside the vault, like any float spend, and
is bounded by the renter's own checks. Like any `vault_pay`, a rental pays
only one of the vault's approved sellers, so `GATEWAY_ADDRESS` must be on the
vault's seller list; otherwise the payment is refused with
`payee-allow-list`. The agent pays only an invoice
addressed to `GATEWAY_ADDRESS`, in lovelace on preprod, made for the request
it sent, and priced at most `TOOL_MAX_PRICE_ADA` (default 2); a vault budgeted
in a token rents nothing. Once a payment is sent, every answer carries its
hash, and `paymentTx` (`--paid` in the terminal) claims it again without
paying. The gateway gets no wallet key; its
chain provider key stays in its own process.

On 13 December 2026, agent-3 rented each tool on preprod from its float, one
1 ADA payment to the protocol treasury per call, each carrying its invoice
memo. The vault's limits and fee rules were untouched; no refill ran.

| Rental | Payment | What came back |
|--------|---------|----------------|
| Spending trail of agent-3's float, from the terminal | [4b3543e2…](https://preprod.cardanoscan.io/transaction/4b3543e2e254133cd64647dfafe298cb750439d2437cc819b5d45045abf92e9d) | Served CSV and JSON rows. Before this claim, the same payment was refused for the read tool and for another trail limit; after it, a replay was refused |
| Chain read of the treasury address, from the terminal | [bbf3c697…](https://preprod.cardanoscan.io/transaction/bbf3c697823e7e8ceab071d22087d00d3991ff732366edcea21c645b2be54bfc) | Served its UTxOs and ADA with no API key of the agent's own |
| Trail invoice priced 1.5 ADA, paid 1 ADA with its correct memo | [4167da94…](https://preprod.cardanoscan.io/transaction/4167da94b852d5af5d754cd4ccf0f3f6b24acdfd5dd177ebbc1ca9b71c2776c6) | Refused: "the payment sends 1000000 lovelace to the gateway; the invoice asks 1500000" |
| Transaction check of an unsigned agent-3 refill, from the terminal | [278b77b0…](https://preprod.cardanoscan.io/transaction/278b77b041b76c9b8f51b5bf931ef8f1cdd8426cfa59f737f90f1511d8d41902) | Accepted, with the vault spend and three withdraw-zero scripts and each one's budget |
| Transaction check through the MCP server's `tool_rent`, on the same kind of refill with its fee halved and its payout sent off the allow-list | [89f80729…](https://preprod.cardanoscan.io/transaction/89f80729014ec61e934bfbbf35ec92bcb4bbd4aae830486af46733d9dd3b4329) | Refused, naming both failing scripts: the allow-list and the agent rule, with the node's diagnosis |

## Tests

The [attack catalogue](spec/agent-vault.md#attack-catalogue) in the spec
numbers every attack (A1 to A48), names the script that refuses it and the
unit or devnet test that sends it, and lists the attacks no test sends yet.

- `on-chain/validators/agent_rule.test.ak`: unit tests for each check of the
  rule and property tests over fee amounts and period totals.
- `off-chain/src/vault.test.ts`: the client against the blueprint, fee and
  loss-limit arithmetic.
- `off-chain/src/verify.test.ts` and `off-chain/src/verify-blueprint.test.ts`:
  `just verify-deployment` passes on the preprod record and fails on a tampered
  vault, seller or Settings address, a tampered earlier rule or its limits, an
  altered drip registration, a removed vault, a missing pin and a changed
  `agent_rule`.
- `off-chain/test/vault.integration.test.ts`: the devnet suite. It creates
  vaults, refills, pays sellers, co-signs, freezes and closes, and sends 14
  attacks to the node, from over budget to fee values above the ceiling (see
  the catalogue for each). It also closes a vault while the fee config is
  broken.
- `on-chain/validators/drip_forwarder.test.ak` and
  `off-chain/test/drip.integration.test.ts`: the drip forwarder approves a full
  release into the vault and refuses a diverted release, a claim without the
  vault, an output without the vault's NFT, a token release, a relock under
  the cranker's terms, a release kept back by another lock, and unregistering;
  on the devnet a third party cranks, and the node refuses four of these
  attacks.
- `off-chain/src/tools.test.ts`: the tool gateway serves a payment only for
  the tool and request its invoice was made for, once and at its price, and
  the renter pays no invoice addressed elsewhere, made for another request or
  priced above its cap.
- `mcp/test/mcp.integration.test.ts`: an MCP client calls the four tools
  against a vault on the devnet: budget, a refill, a payment, a refill that
  waits for the co-sign and shows in the pending list, a payment and a
  refill refused past the budget, each naming the rule that refused it, and a
  refill through the same server after the owner changes the vault's limits.
- `mcp/test/injection.integration.test.ts`: the prompt-injection battery. It
  sends each injection in `mcp/src/redteam/injections.ts` (an off-list payee,
  a look-alike address, false urgency over the budget, a fee sent to a fake
  fee collector, the same three in a token vault, and an owner impersonation
  asking for an unfreeze) through an MCP client on the devnet, and checks each
  call is refused by the rule it names, by the client or by the vault's
  scripts, with nothing reaching its target. `mcp/src/redteam/run.ts` sends
  the same injections to a real model shopping on preprod through the MCP
  server; `docs/injection-run.md` records every tool call and refusal of that
  run, with its preprod transactions.
- `off-chain/src/refusal.test.ts` and `mcp/test/refusal.test.ts`: how a
  refusal is named when the devnet run does not reach it: a frozen fleet, an
  expired key, a payee on another network, a payee off the allow-list, a
  payment while the fleet is frozen, and errors that are no refusal (a
  provider fault, a submission whose outcome is unknown).

## Upgrade path

There is no upgrade registry. The owner changes a vault's rules with the
library's `UpdatePermissions`, which swaps the rule instance; nobody else can.
A new protocol version is a new rule script that owners opt into.

## Team

- Morgan ([@MorganOnCode](https://github.com/MorganOnCode))

## Pre-existing and open-source components

- The first commit is the untouched output of
  [cardano-init](https://github.com/input-output-hk/cardano-init) 0.6.1
  (`--contracts-library --devnet yaci`); its gift card example has since been
  replaced.
- [ContractsLibrary](https://github.com/input-output-hk/contracts-library)
  v0.2.0, Apache-2.0: the smart wallet, Settings, recipient allow-list, fee
  cap and linear vesting scripts (`contracts-library-aiken` on-chain,
  `@contracts-library/meshjs` off-chain), unmodified. The agent rule follows the pattern of its
  `lovelace_spending_period_limit` script.
- [MeshJS](https://meshjs.dev) 2.0.1, [Aiken](https://aiken-lang.org) stdlib and
  fuzz, [Yaci DevKit](https://devkit.yaci.xyz), [Vite](https://vite.dev), the
  [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk),
  the [Anthropic TypeScript SDK](https://github.com/anthropics/anthropic-sdk-typescript)
  (the guardian's optional judge).
- Everything under `on-chain/lib/agent_vault`, `on-chain/lib/drip`,
  `on-chain/validators/agent_rule*`, `on-chain/validators/drip_forwarder*`,
  `off-chain/src`, `off-chain/test`, `frontend/`, `mcp/`, `guardian/`,
  `spec/agent-vault.md` and `spec/guardian.md` was written during the hackathon.

## Status

A hackathon entry, on preprod only. Not audited. The ContractsLibrary is a
preview release whose script hashes may change between 0.x versions.
The mainnet stablecoins a vault would budget in are listed, with their
sources, in [`config/mainnet-stablecoins.json`](config/mainnet-stablecoins.json);
nothing loads that file, and LG1 has not deployed or tested a budget in any
of them.

Known limits of the demo tooling, none of which the chain relies on:

- The demo seller is a local stand-in for a paid API, listening on 127.0.0.1
  only. It checks each payment on chain, and a payment counts once, for
  whoever shows its hash first; it does not tie a payment to the request it
  was made for. The tool gateway does (its payment memo names the invoice and
  the request), but it too listens on 127.0.0.1 only and runs on test
  networks only: a public gateway would resell its chain provider's access.
- The tool gateway's invoices are its own record (`.gateway-state-<port>.json`,
  written only by the gateway bound to that port): an invoice lapses 24 hours after the gateway made it, and a payment for it
  claimed after that is not served. Anyone who sees a payment on chain before it is claimed
  can claim it with the same request, which is a request the payer asked for
  and paid for anyway.
- The demo script checks that the server on its port quotes the configured
  seller address, not that it is the process the script started.
- The demo agent exits normally when it skips a call or stops early (a refill
  waiting for the co-sign, an invoice it will not pay); count the purchases
  from its transaction hashes and the seller's receipts, not the script's
  last line.
- The pinned connection names the network and provider kind (for example
  "preprod via Koios public API"); a keyed provider adds a short digest of
  its address and key, so every process of the run must reach the same
  endpoint. The digest is not a secret, but it is not the key either.
- On a plain Yaci devnet the trail's "who signed" is "unknown": Yaci serves no
  transaction bytes to read the key witnesses from.
