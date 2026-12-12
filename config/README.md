# Mainnet stablecoins for LG1 budgets (LG1 not deployed or tested on mainnet)

**Nothing here is live.** LG1 runs on preprod only. No vault exists on
mainnet, and none of the assets below has been used as a vault budget on any
network. No code in this repository reads this folder; the tools read
`deployments/<network>.json` and `.env`, never `config/`.

`mainnet-stablecoins.json` lists the Cardano mainnet stablecoins a vault would
budget in. Each entry gives the two values a vault's rule takes as its budget
asset (`budget_policy` and `budget_name` in
[`spec/agent-vault.md`](../spec/agent-vault.md); `budget.policyId` and
`budget.assetName` in a deployment record), the token's decimals, and the
public sources that name that policy ID.

| Ticker | Issuer | Policy ID | Asset name (hex) |
|---|---|---|---|
| USDM | Moneta | `c48cbb3d5e57ed56e276bc45f99ab39abe94e6cd7ac39fb402da47ad` | `0014df105553444d` |
| USDCx | Cardano xReserve bridge, backed by Circle's USDC | `1f3aec8bfe7ea4fe14c5f121e2a92e301afe414147860d557cac7e34` | `5553444378` |
| USDA | Anzens | `fe7c786ab321f41c654ef6c1af7b3250a613c24e4213e0425a7ae456` | `55534441` |
| DJED | Djed (COTI) | `8db269c3ec630e06ae29f74bc39edd1f87c819f1056206e879a1cd61` | `446a65644d6963726f555344` |
| iUSD | Indigo Protocol | `f66d78b4a3cb3d37afa0ec36461e51ecbde00f26c8f0a68f94b69880` | `69555344` |

All five use 6 decimals, so one whole token is `1000000` units. The rule
counts units; it does not price the token. A token vault's
`max_spend`, `cosign_above` and `max_token_floor` are counted in those units.

## How each ID was checked

Every policy ID is named by at least two of these public sources, and the
public Koios mainnet API (`asset_info`, read only) returned each policy ID and
asset name with the expected ticker and decimals on the date in the file's
`checked` field:

- the Cardano Foundation token registry, whose entries the policy holder
  signs (all five);
- Minswap's verified token list (USDM, DJED, iUSD);
- Circle's xReserve list of supported chains (USDCx);
- the Sundae Labs audit of the USDM minting policy (USDM);
- Pharos and Cardanoscan token pages (USDA) and IQ.wiki (iUSD).

The exact links are in each entry's `sources`.

## Before anyone uses it

Using one of these on mainnet would need, at least: a fresh check of each ID
against its issuer, a mainnet protocol Settings instance and treasury, an
audit of `agent_rule` and of the ContractsLibrary version it pins, and a
token vault run end to end on preprod with a test stablecoin. None of that
has been done.
