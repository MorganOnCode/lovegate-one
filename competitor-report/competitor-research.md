---
title: "Cardano DevX Hackathon '26: Competitor Intelligence Report"
subtitle: "Rival entries, threat levels, and what it means for our guarded smart account"
date: "12 December 2026, 15:30 UTC (22:30 Bangkok)"
---

# Latest takeaway (13 Dec 2026)

**13 Dec 13:00 reading** (details in `snapshots/2026-12-13-1300Z.md`): 216 of 276 queried builder-watch repositories pushed in the last 48 h and 178 in the last 24 h. Material change: Tope pushed five commits since 09:00, adding a 15-attack prompt-injection eval suite and dashboard page, two recorded preprod Claude runs and, per a commit message, 122 off-chain tests (README still says 41 guard tests); this is the largest jump among the core rivals. MANDATE's new 2:24 demo film and pitch PDF were already in the 11:00 reading; SAFI and Citax Vault did not push. No new serious rival. The 11:00 reading follows.

**13 Dec 11:00 reading** (details in `snapshots/2026-12-13-1100Z.md`): 214 of 277 queried builder-watch repositories pushed in the last 48 h and 175 in the last 24 h. Among the agent-spending entries, Yada, Tope, AgentSpend, MANDATE and AgentVault pushed again since 09:00. One material change: Tope added a scored prompt-injection eval suite (15 variants) with a page in its dashboard, per its commit message, which widens the gap where LG1 trails on a real-model injection run. Its README test figures are unchanged. MANDATE swapped in a new 2:24 demo film with voice-over and a pitch PDF. No new serious rival. The 09:00 reading follows.

**13 Dec 09:00 reading** (details in `snapshots/2026-12-13-0900Z.md`): 214 of 277 queried builder-watch repositories pushed in the last 48 h and 174 in the last 24 h. Among the agent-spending entries, Yada, AgentVault and MANDATE pushed again since 07:05. The six core rivals' README test figures are unchanged; MANDATE added a link to a hosted live console on Vercel, a demo addition and not a test jump. No new serious rival; no material change to the ranking. The 07:05 reading follows.

**13 Dec 07:05 reading** (details in `snapshots/2026-12-13-0705Z.md`): 215 of 277 queried builder-watch repositories pushed in the last 48 h and 174 in the last 24 h; only AgentVault pushed again among the agent-spending entries since 04:38. The six core rivals' README test and demo figures match this report, and no material change is established. ZyeL13/sentinel-wallet is new and unrated. The 04:38 reading follows.

**04:38 reading:**

Builder-watch lists 279 repositories; 140 of them pushed on 11 Dec and again in the last 24 hours (read 13 Dec 04:38 UTC). Sixteen entries besides LG1 offer agent spending limits or agent treasuries, and, of the nine entries on the captain's pasted list that SCR-279 assessed, four compete directly and seriously: SAFI, Tope, MANDATE and Citax Vault. Ulysses is also a leading rival in the wider comparison. LG1 trails them on test depth, mutation testing, a real-model injection run and GitHub freshness. Only Hyperfluid, which is not an agent-limits entry, reports a mainnet stream (10 USDM, 12 Dec); no agent-limits entry claims mainnet. Details are in the update section below. Everything under "12 Dec baseline" is yesterday's report and is not rewritten.

# Overall executive summary (12 Dec baseline)

**The field is large and our category is the most crowded one in it.** A GitHub sweep found 136 repositories tied to the hackathon, of which roughly 100 look like real entries. At least **14 entries build on-chain spending guardrails for AI agents on the ContractsLibrary smart wallet**, which is exactly what our guarded smart account does. Six of them are strong, finished, and live on preprod.

**The three entries most likely to beat us are all in our lane:**

1. **SAFI** (TomasRex/safi). A solo "firewall for AI agents that hold money". 2-of-3 human quorum with a public wait, one-human pause, stablecoin budget, a live "Try the attack" panel that runs real prompt injections against the preprod wallet, 99 Aiken tests plus 52 devnet tests, 28 attack classes, and a polished pitch PDF. The cleanest, most judge-ready entry seen.
2. **Ulysses** (DecoudJuan/ulysses). 10 custom validators, a 0.3% on-chain protocol fee, an MCP server on npm, a hosted demo, factory limits even the owner cannot change, freeze, and big-payment approval. Feature-for-feature the closest match to our plan, with more validators and more commits (174).
3. **Citax Vault** (Niquinhoo). A 4-person team with multisig treasury, AI agent "budget cards", a 50 bps fee guard, batch payroll into vesting, milestone escrow, a Rust API, and a live Cloudflare deployment. It cites the **same AlphaGrowth gaps we planned to pitch** (2.15 and 2.20).

**Strong non-overlapping threats** that can take a podium place on quality alone: **OneSign** (direct debit, 179 Aiken tests, 16-attack e2e battery, `verify-deployment`), **Writ** (spending permissions, live site, and two pull requests sent upstream to contracts-library), **Kolatra** (P2P lending with a hosted app and a marketing site), **Hyperfluid** (stablecoin streams with a mainnet config), and **Cauce** (x402 payments from Base settled in ADA, 5 developers).

**What this means for us.** On innovation we will be scored against near-identical entries side by side, so "on-chain limits for AI agents" alone is no longer a differentiator. Our unique angles are the **fleet model** (one switch freezes every agent), the **float-and-refill loss limit**, the **drip forwarder** that forces a cold treasury to vest into the hot account, and the **DAO treasury buyer** with a disbursement trail. No rival combines those. To win we must (a) lead the pitch with those differences, (b) match the table stakes the leaders now set (a hosted demo URL, an attack panel, a video, a 2-minute judge summary, deployment verification), and (c) stay squeaky clean on the rules, where several rivals carry visible risk.

**Deadline check:** hacking closes **13 Dec 18:00 UTC (14 Dec 01:00 Bangkok)**, about 27 hours from this report. Our public repo's last commit was 11 Dec 17:47 UTC. Organisers poll repos every 15 minutes for code dumps, so resume small, frequent commits.

## Threat ranking at a glance

| Rank | Entry | Category | Threat to us | Why |
|---|---|---|---|---|
| 1 | SAFI | Agent wallet | **Very high** | Same product, best polish, best security story, clear SaaS pitch |
| 2 | Ulysses | Agent wallet | **Very high** | Same product plus on-chain fee and MCP, 10 validators |
| 3 | Citax Vault | Treasury + agent cards | **Very high** | Same audit framing, team of 4, live hosted app, on-chain fee |
| 4 | OneSign | Direct debit | High | Best-tested entry seen; overlaps our subscription preset |
| 5 | Writ | Spending permissions | High | Live app, upstream contributions to contracts-library |
| 6 | Mandate (edycutjong) | Agent wallet | High | 193 Aiken tests, guardian tighten-only policy |
| 7 | Tope | Agent wallet | High | MCP server, kill switch, human co-sign |
| 8 | DalloPay | Agent payments (x402) | High (pitch) | Claims a production business behind it, 1% fee |
| 9 | Kolatra | Lending | Medium-high | Most polished non-agent dApp, but weak fee story |
| 10 | Hyperfluid | Streams | Medium-high | 1% fee and a mainnet config ready |
| 11 | Cauce | x402 bridge | Medium-high | Ambitious, 5 devs, but work in progress |
| 12 | Allowance, Drip, Grant Milestones, Tranche, Scriven | Various | Medium | Solid and live; different buyers |

# Update: builder-watch results (read 13 Dec 2026)

This section adds the builder-watch sweep to the 12 Dec report below. Every figure carries the date it was read, so a later refresh can be compared against it. The 12 Dec sections are unchanged except where marked (the two dead links to the sweep lists). `competitor-research-12dec.pdf` and `competitor-research-12dec.html` beside this file are the untouched 12 Dec export of the original report, from the same upload, kept for comparison.

- **Source.** The list is [Newman5/builder-watch](https://github.com/Newman5/builder-watch), file `src/_data/hackathon.json`: 279 repositories, snapshot taken about 11 Dec 23:00 UTC. Its author says it is not an official participant list. It has duplicates (two Herd Breaker repositories, three Tanda repositories by one owner).
- **Fresh push times** came from GitHub's public search API, read 13 Dec 04:38 to 04:53 UTC. A push time is not a commit count, and any branch counts.
- **Read, never run.** Only repository metadata for all 279, and the READMEs of 17 repositories (LG1, Tope, Ulysses, Citax Vault, MANDATE, Mandate, AgentSpend, DalloPay, Agent-Leash, Huar, AgentVault, Leash, SAFI, Tripwire, Hyperfluid, Kolatra, TrancheVault), plus Tope's commit feed, lovegate.one and the Hyperfluid dashboard. Every cell in the comparison restates a README claim; no code was run and no screenshot was opened.
- **Different base from the 12 Dec sweep.** The 12 Dec sweep counted 136 repositories from GitHub searches; builder-watch lists 279. SAFI, rated the top threat in the baseline, was classified by SCR-279 only after reading its README, from the captain's pasted list, and added below as a direct rival. The source does not say whether SAFI is among builder-watch's 279 repositories, so how far the two lists overlap is not established. Treat the two as complementary, not as one list that grew.

## Who is still building (read 13 Dec 04:38 UTC)

"Regular" means a push on 11 Dec and another after 12 Dec 04:38 UTC. Of 196 repositories pushed on 11 Dec in the snapshot, 25 of the 165 pushed in the last 24 h had no 11 Dec push, which leaves 140.

| Measure | Count of 279 (read 04:38) | Cut-off (UTC) | Count (read 07:05 to 07:16) | Cut-off (UTC), anchored at 07:05 | Count (read 09:01 to 09:10) | Cut-off (UTC), anchored at 09:00 | Count (read 11:01 to 11:09) | Cut-off (UTC), anchored at 11:00 | Count (anchor 13:00, read 13:14 to 13:21) | Cut-off (UTC), anchored at 13:00 |
|---|---|---|---|---|---|---|---|---|---|---|
| Pushed in the last 48 h | 211 | since 11 Dec 04:38 | 215 | since 11 Dec 07:05 | 214 | since 11 Dec 09:00 | 214 | since 11 Dec 11:00 | 216 | since 11 Dec 13:00 |
| Pushed in the last 24 h | 165 | since 12 Dec 04:38 | 174 | since 12 Dec 07:05 | 174 | since 12 Dec 09:00 | 175 | since 12 Dec 11:00 | 178 | since 12 Dec 13:00 |
| Regular (11 Dec and last 24 h) | 140 | both | Unknown | no 11 Dec push evidence kept | Unknown | no 11 Dec push evidence kept | Unknown | no 11 Dec push evidence kept | Unknown | no 11 Dec push evidence kept |
| No push in 48 h | 68 | before 11 Dec 04:38 | 62 | before 11 Dec 07:05 | 63 | before 11 Dec 09:00 | 63 | before 11 Dec 11:00 | 60 | before 11 Dec 13:00 |

The 13:00 column counts 276 of 279 (the list holds LG1 under its old name, which returns nothing, so LG1 is not counted here and the 11:00 column's 277 includes it; twenty-four pushes after the anchor are counted); per-repository times are in `snapshots/pushed-2026-12-13-1300Z.json`, described in `snapshots/2026-12-13-1300Z.md`. The 09:00 column also counts 277 of 279 (eight pushes after the anchor are counted); per-repository times are in `snapshots/pushed-2026-12-13-0900Z.json`, described in `snapshots/2026-12-13-0900Z.md`. The 07:05 column counts 277 of the 279 listed repositories; two returned no search result. Per-repository push times are in `snapshots/pushed-2026-12-13-0705Z.json`, and the reading is described in `snapshots/2026-12-13-0705Z.md`. Collection ran 07:05 to 07:16, so seven pushes after the anchor are counted. The windows move with the read time, so the columns are not like-for-like growth.
The 11:00 column counts 277 of 279 (three pushes after the anchor are counted; LG1 was read under its new repository name); per-repository times are in `snapshots/pushed-2026-12-13-1100Z.json`, described in `snapshots/2026-12-13-1100Z.md`. The 09:00 column also counts 277 of 279 (eight pushes after the anchor are counted); per-repository times are in `snapshots/pushed-2026-12-13-0900Z.json`, described in `snapshots/2026-12-13-0900Z.md`. The 07:05 column counts 277 of the 279 listed repositories; two returned no search result. Per-repository push times are in `snapshots/pushed-2026-12-13-0705Z.json`, and the reading is described in `snapshots/2026-12-13-0705Z.md`. Collection ran 07:05 to 07:16, so seven pushes after the anchor are counted. The windows move with the read time, so the columns are not like-for-like growth.

Kickoff was 10 Dec 12:00 UTC.

## What the field chose to build (read 13 Dec 04:38 UTC)

Categories come from one-line descriptions and names; each count may be off by about three.

| Category | Count | Notable entries | Hosted demo |
|---|---|---|---|
| AI-agent spending limits (LG1's group) | 17 with LG1, plus 3 named "mandate", unread | SAFI, Tope, Ulysses, Citax Vault, MANDATE, Mandate, AgentSpend, DalloPay, Agent-Leash, Huar, AgentVault, LG1 | Yes for 6 of the 11 rivals opened, and for LG1 |
| Milestone and deliverable escrow | about 28 | Aequitas, 3scrow, Farmgate, ContractStage, KumpulEscrow, [TrancheVault](https://github.com/muse-ebyy-agent/tranchevault-cardano-devx) | Not checked |
| Vesting, launchpads, vesting markets | about 22 | Vestry, Anticipo, Padlock, JujurPad, Rugproof, Cadence | Not checked |
| Streaming, payroll, subscriptions | about 20 | Drip, Accrued, PullPay, Allowance, Adelanto, [Hyperfluid](https://github.com/snehaa-eth/cardano-defi) (not on the list) | Hyperfluid yes; others not checked |
| Lending, bonds, BNPL, invoices | about 13 | Fundora, Bondra, CovenantFi, Canon, [Kolatra](https://github.com/kolatra-hq/kolatra) (not on the list) | Kolatra yes; others not checked |
| Trading, oracles, prediction, cover | about 13 | Moiety, Dwelt, Herd Breaker, K0NGO | Not checked |
| Savings circles and group pots | about 12 | RotaVault, ArisanVault, Gameya Vault, three Tanda repositories | Not checked |
| Other single ideas | about 12 | UTXORA, Estela, OriginX, GiftLock | Not checked |
| Vested rewards, airdrops, loyalty | about 11 | Tenure, Pace, Accrue, Vested Drops | Not checked |
| Treasury, multisig, grants | about 10 | Tabularius, Threshold Treasury, PQ Treasury, PayChain, Payrail, Grant Budget Accounts | Not checked |
| No description, generic name | about 118 | Names like cardano-devx-2026 | n/a |

## Direct rivals: agent spending limits and agent treasuries (read 13 Dec 04:56 UTC)

Sixteen entries, ordered by how close they are to LG1 and how much they show.

| Entry | GitHub | One line |
|---|---|---|
| SAFI | [TomasRex/safi](https://github.com/TomasRex/safi) | Agent firewall with human quorum, pause and stablecoin budgets |
| Tope | [hiveagents-dev/tope](https://github.com/hiveagents-dev/tope) | Agent smart wallet with on-chain guard, MCP, x402, Claude run on preprod |
| Ulysses | [DecoudJuan/ulysses](https://github.com/DecoudJuan/ulysses) | On-chain spending rules for agents, protocol fee, MCP on npm |
| Citax Vault | [Niquinhoo/DevExHackathonCitax](https://github.com/Niquinhoo/DevExHackathonCitax) | Multisig treasury plus AI agent budget cards and escrow |
| MANDATE | [psraghothamrao8/mandate](https://github.com/psraghothamrao8/mandate) | Rolling velocity cap, voucher channels, vesting refill |
| Mandate | [edycutjong/mandate](https://github.com/edycutjong/mandate) | Settings-bound limit with a tighten-only guardian |
| AgentSpend | [Aureliolo/agentspend](https://github.com/Aureliolo/agentspend) | Agent pays only supplier-signed invoices |
| DalloPay | [Xx1132/dallopay-cardano-defi](https://github.com/Xx1132/dallopay-cardano-defi) | Agent spend policy plus streaming escrow, x402 endpoint |
| Agent-Leash | [alkimer/agent-leash](https://github.com/alkimer/agent-leash) | Nested sub-budgets for subagents |
| Huar | [gabrielrios27/huar](https://github.com/gabrielrios27/huar) | Business smart accounts with spending mandates |
| AgentVault | [JC-JorgeConti/agentvault-cardano](https://github.com/JC-JorgeConti/agentvault-cardano) | Owner delegates a capped budget to one agent |
| Leash | [TheDEV111/leash](https://github.com/TheDEV111/leash) | Agent guardrails; README still the scaffold |
| AI Financial Firewall | [pabmena/ai-financial-firewall](https://github.com/pabmena/ai-financial-firewall) | Compromise-resilient treasury |
| Tripwire | [bennytimz/tripwire](https://github.com/bennytimz/tripwire) | Agent treasury with veto window; no push since 10 Dec |
| Treasury Agent | [tomasgarro/treasury-agent](https://github.com/tomasgarro/treasury-agent) | AI treasury manager under a mandate; no push since 10 Dec |
| VestPay | [masboyalexandria/vestpay-cardano](https://github.com/masboyalexandria/vestpay-cardano) | Agent payroll vesting with a guardian wallet; no push since 10 Dec |

Adjacent entries, not counted above:

- Named "mandate", READMEs not opened: [ty45-cyber/MANDATE](https://github.com/ty45-cyber/MANDATE), [MTheMoneyApe/MANDATE](https://github.com/MTheMoneyApe/MANDATE), [georgeonweb3/mandate-cardano](https://github.com/georgeonweb3/mandate-cardano).
- Chat agent with a guarded wallet: [web3xDev/yada](https://github.com/web3xDev/yada).
- Pay-per-call API escrow (x402): [chukwuekeuzoma/Cardano-Metered-API-Escro](https://github.com/chukwuekeuzoma/Cardano-Metered-API-Escro) (name as listed by builder-watch).
- Policy-enforced treasuries with receipts: [azaqero/fiscus](https://github.com/azaqero/fiscus) (not on the builder-watch list), [NSEVEjk0/tabularius](https://github.com/NSEVEjk0/tabularius).

## LG1 against the five closest rivals (README claims, read 13 Dec 04:56 UTC)

LG1 is level on completion, hosted demo and fee model. It trails on test depth, mutation testing, a real-model injection demo and GitHub freshness. SAFI was found after this table was built; its README claims 99 Aiken tests, attacks A1 to A28 each with a test, a six-injection red team and a live preprod deployment, so it would sit beside Ulysses.

| | LG1 by Lovegate | Tope | Ulysses | Citax Vault | MANDATE (psraghothamrao8) | Mandate (edycutjong) |
|---|---|---|---|---|---|---|---|---|
| Completion | Preprod: 2 vaults, fee and fleet settings, drip, MCP refill | Preprod account, Claude run, x402 payment settled | Preprod wallet, MCP on npm, x402 services, self-serve create | 8 verified preprod flows: multisig, agent cards, escrow | 13 preprod transactions, voucher channels, Gemini run | Preprod since 12 Dec, 14-step demo |
| Security | Spec, threat model, honest claims table; no mutation figure | Mutation test 19 of 19 killed | 53 attacks mapped; outside review found 6, all fixed | 63 attack tests; mutation 27 of 27 | Attacks evaluated on live preprod | 11 invariants; mutation 49 of 49 |
| Tests | 56 Aiken plus devnet attack suite | 41 guard tests plus devnet e2e | 156 Aiken, 71 off-chain, 110 frontend | 177 across four stacks | 149 Aiken checks plus e2e | 193 Aiken checks, 111 vitest |
| Hosted preprod demo | Yes, lovegate.one/app | Yes, plus recorded replay | Yes, behind an access code | Yes, tour plus 90 s video | Video only | Local only |
| Mainnet | No | No | No | No | No | No |
| Fee model | 50 bps on-chain, 1 ADA floor; $12 per agent a month | In pitch PDF only | 0.3% on-chain, 1 tADA minimum | 50 bps on-chain, 1.5 ADA minimum | None stated | None stated |
| Design (README evidence) | Landing with 7-step walkthrough, console, app | Site and dashboard on one design system | Landing plus chat app, light and dark | Mobile PWA, bento dashboard | Console with attack lab | Dashboard, architecture diagram |
| Real-model injection run | Not shown | Yes, Claude on preprod | Scripted injection test | Attack sandbox | Yes, Gemini on preprod | Scripted planner |
| Last GitHub push (UTC) | 12 Dec 15:33 | 12 Dec 22:51 | 13 Dec 03:03 | 12 Dec 22:45 | 12 Dec 18:19 | 12 Dec 14:41 |

No agent-limits entry in the table claims mainnet. Hyperfluid, a stream payment entry outside the table, reports a mainnet beta stream of 10 USDM on 12 Dec. LG1's column reflects its public GitHub repository and lovegate.one; local main from b718aed onward was not on GitHub when read.

Last GitHub push across the agent-spending group (read 13 Dec 04:38 UTC; nine rivals pushed after LG1's public repository on the original chart; with SAFI, pushed 12 Dec 19:46, ten displayed entries pushed after it):

| Entry | Last push (UTC) |
|---|---|
| AgentVault | 13 Dec 04:15 |
| AgentSpend | 13 Dec 03:44 |
| Ulysses | 13 Dec 03:03 |
| Agent-Leash | 13 Dec 01:52 |
| Yada | 12 Dec 23:52 |
| Huar | 12 Dec 22:54 |
| Tope | 12 Dec 22:51 |
| Citax Vault | 12 Dec 22:45 |
| SAFI | 12 Dec 19:46 |
| MANDATE | 12 Dec 18:19 |
| LG1 | 12 Dec 15:33 |
| Mandate | 12 Dec 14:41 |
| DalloPay | 12 Dec 07:26 |
| AI Financial Firewall | 11 Dec |
| Leash | 11 Dec 15:22 |
| Tripwire | 10 Dec 19:24 |
| Treasury Agent | 10 Dec |
| VestPay | 10 Dec 14:13 |

## What this adds (inference, read 13 Dec)

- The security and test gaps are the ones judges can count: mutation score, attack tests mapped to the spec, total Aiken checks. SAFI raises the bar: 28 named attacks, each with a test.
- Rivals show attacks on preprod itself: AgentSpend records failed-script transactions, and MANDATE and SAFI evaluate attacks against live UTxOs.
- Still distinct as far as the READMEs show: one freeze across a fleet of agent vaults, the self-refilling hot float, and the disbursement trail CSV.
- Possible LG1 edge: its float is a plain key address. Tope reports the stock Cardano x402 facilitator refuses every ContractsLibrary smart wallet.
- LG1's landing page marked the guardian freeze "coming", which reads as unfinished next to rivals that ship a kill switch.

## Newly seen since the 12 Dec report

**Read 13 Dec 07:05 UTC:** [ZyeL13/sentinel-wallet](https://github.com/ZyeL13/sentinel-wallet) (agent spending authority, last push 13 Dec 04:04) is not on builder-watch's list or the 04:38 roster; only its description, commit list and its own commit text were read, so it is unrated. Detail in `snapshots/2026-12-13-0705Z.md`.

SAFI, Tope (created 11 Dec 13:14), Mandate by edycutjong (created 11 Dec 12:51), Ulysses, MANDATE, AgentSpend, Agent-Leash, Huar, DalloPay and AgentVault were judged new against LG1's README, not against the 12 Dec report, which the builder-watch run could not open. SAFI, Ulysses, Tope, Mandate, DalloPay and Citax Vault already appear in the 12 Dec sections below, so check those before calling them new. The activity counts and the solutions table are new.

## How to refresh

1. Re-read `src/_data/hackathon.json` from builder-watch and note its snapshot time. Keep the list of repository names for each reading.
2. Re-query push times for all repositories with GitHub's search API and record the read time. A latest-push time alone cannot show a push on 11 Dec and another in the last 24 hours, so save each reading's per-repository push times (or query dated push events) and compute "regular" from them as two distinct pushes: one on 11 Dec and a later one inside the last 24 hours.
3. Recount the four activity rows with the same cut-offs (48 h and 24 h before the read time) and add a dated column beside this one.
4. Re-read the rival READMEs (the five compared above, plus SAFI) and update the comparison, keeping the old values in a dated row.

---

## Verdicts on the captain's pasted list (read 13 Dec 2026)

The captain's pasted list holds 18 project repositories. SCR-279's research covered nine (SAFI, Tope, MANDATE, Citax Vault, Leash, Tripwire, Hyperfluid, Kolatra, TrancheVault). The other nine are judged here from the 12 Dec per-repo sections above and, for the four practice repositories, a metadata and README read on 13 Dec 2026. Repository content was treated as outside data; nothing was run.

| Repository | What it is | Verdict | Basis |
|---|---|---|---|
| [lorenzoluna31/DevEx-Hackathon2026](https://github.com/lorenzoluna31/DevEx-Hackathon2026) (OneSign) | Direct debit: merchants pull a capped amount per period from a user's smart wallet | Adjacent | Same smart wallet, but a subscription buyer, not agent limits; overlaps the planned subscription preset. 12 Dec section 3 |
| [theeurbanlegend/nazarick](https://github.com/theeurbanlegend/nazarick) | Loyalty points ledger with Merkle checkpoints on Cardano | Not competing | Different buyer (small shops); no agent or spending-limit logic. 12 Dec section 6 |
| [ZQ051031/devex-cardano-hackathon-2026](https://github.com/ZQ051031/devex-cardano-hackathon-2026) (Tidevest) | Simple ADA vesting app | Not competing | Plain vesting; first commit looks like a code dump, so likely disqualified. 12 Dec section 7 |
| [Rainboy12/devex-cardano-defi](https://github.com/Rainboy12/devex-cardano-defi) (VestLock) | Library linear vesting with a CLI | Not competing | Unmodified library vesting, no agent angle. 12 Dec section 8 |
| [Oceanwavye/cardano-devex-defi](https://github.com/Oceanwavye/cardano-devex-defi) | Untouched cardano-init scaffold | Not competing | Nothing built. 12 Dec section 9 |
| [sant1-10/sena-cardano](https://github.com/sant1-10/sena-cardano) | Merchant deposit contract: merchant collects before a deadline, customer reclaims after | Not competing | Created 3 Dec, before the start; escrow-style deposit, no agent limits. Last push 10 Dec |
| [walteru/cardano-escrow](https://github.com/walteru/cardano-escrow) | Stateful single-owner escrow with a reference script | Not competing | Created 2 Dec, before the start; practice repository. Last push 7 Dec |
| [bayusd/devex-milestone-escrow](https://github.com/bayusd/devex-milestone-escrow) | Freelancer milestone escrow on the ContractsLibrary; one toolchain-spike commit | Not competing | Escrow category, not agent limits; created 1 Dec, last push 1 Dec. The real build may live elsewhere |
| [walteru/cardano-starter](https://github.com/walteru/cardano-starter) | Template generator for Aiken plus React dApps | Not competing | Developer tooling, not a product in our lane; created 3 Dec. Last push 7 Dec |

The nine repositories the builder-watch research covered, read 13 Dec 04:52 UTC:

| Verdict | Repository | Note |
|---|---|---|
| Direct, serious | [TomasRex/safi](https://github.com/TomasRex/safi) (SAFI) | 99 Aiken tests, attacks A1 to A28 each with a test, live on preprod; last push 12 Dec 19:46 |
| Direct, serious | [hiveagents-dev/tope](https://github.com/hiveagents-dev/tope) (Tope) | Mutation 19 of 19, Claude run on preprod; last push 12 Dec 22:51 |
| Direct, serious | [psraghothamrao8/mandate](https://github.com/psraghothamrao8/mandate) (MANDATE) | 149 Aiken checks, 13 preprod transactions; last push 12 Dec 18:19 |
| Direct, serious | [Niquinhoo/DevExHackathonCitax](https://github.com/Niquinhoo/DevExHackathonCitax) (Citax Vault) | 177 tests, mutation 27 of 27; last push 12 Dec 22:45 |
| Direct, weak | [TheDEV111/leash](https://github.com/TheDEV111/leash) (Leash) | README still the scaffold; last push 11 Dec 15:22 |
| Direct, dormant | [bennytimz/tripwire](https://github.com/bennytimz/tripwire) (Tripwire) | Scaffold README; last push 10 Dec 19:24 |
| Not competing | [snehaa-eth/cardano-defi](https://github.com/snehaa-eth/cardano-defi) (Hyperfluid) | Per-second token streams; reports a mainnet beta stream of 10 USDM on 12 Dec (README claim, not checked on chain) |
| Not competing | [kolatra-hq/kolatra](https://github.com/kolatra-hq/kolatra) (Kolatra) | Fixed-rate lending |
| Not competing | [muse-ebyy-agent/tranchevault-cardano-devx](https://github.com/muse-ebyy-agent/tranchevault-cardano-devx) (TrancheVault) | Milestone escrow |

Four serious direct rivals, then, among the pasted list: SAFI, Tope, MANDATE and Citax Vault. None of the nine repositories judged above added a direct rival. Hyperfluid is the only entry seen with a mainnet deployment claim.

---

# Method and scope

- **Sources.** The 13 repositories Morgan listed (Hyperfluid's site is the `snehaa-eth/cardano-defi` repo), plus 10 GitHub searches restricted to repos created since 25 Nov 2026, which returned 136 repositories. 31 of those were cloned for a medium-depth pass: every agent-wallet, treasury, subscription and stream entry, plus the strongest-looking others. Lists: `github-sweep-136-repos.tsv` and `repo-metrics.tsv` (not in the upload that reached this repository, so not linked).
- **Read, never run.** Repos were cloned and read as data. No rival code was built or executed, so "tests pass" claims are the teams' own unless stated. Test counts in tables are a grep of Aiken `test` declarations and may differ slightly from README claims.
- **Snapshot.** State as of 12 Dec 2026 about 15:15 UTC. Entries will keep changing until 13 Dec 18:00 UTC.
- **Scoring.** Each criterion is 1 to 5 using the official judging criteria (technical execution, innovation, completion, security, correct tool use) plus the organiser's two signals from the interview: **profitability** and **mainnet readiness**. Threat level reflects both quality and overlap with our build.

# Per-repo breakdowns: the 13 listed repos

## 1. SAFI Agent Firewall (TomasRex/safi)

**Executive summary.** A Cardano smart wallet for an AI agent where every payment runs through validators the agent cannot remove. It is the most complete, most coherent and best-documented entry we found, and it is a direct competitor to our build. Threat: **very high**.

- **What it does.** The agent key can pay only approved providers, within a per-period ADA budget, a separate per-period stablecoin (tUSD) budget, and a fee cap. Rule or key changes need 2-of-3 humans to propose, a public wait, then 2-of-3 to apply. Any one human can pause instantly; resuming takes the quorum and a wait. The quorum can close the wallet to a recovery address fixed at deployment.
- **Tech stack.** Aiken (5 new validators: `safi_admin`, `human_quorum`, `token_spending_period_limit`, `pause`, `pause_guard`), MeshJS SDK and CLI, a Claude-powered paying agent using the Anthropic SDK, a read-only panel, Docker and Render deploy.
- **ContractsLibrary use.** Excellent. Smart wallet, Settings with `apply_delay`, `full_recipient_allow_list`, `lovelace_spending_period_limit`, `fee_cap`, `asset_allow_list`, all v0.2.0 pinned on both sides. Adds a token period limit the library lacks.
- **Completion.** Live on preprod with a full transaction trail, including governance adding the pause switch, pausing, resuming and a kill-switch closure of an earlier deployment. `just test` runs 99 Aiken tests (10 property tests) and 52 devnet tests in CI. Pitch PDF in the repo.
- **Security.** Threat model with attacks A1 to A28, each tied to the script that refuses it. Red-team battery of six prompt injections. Structured refusal reasons returned to the agent (`blocked_by`, `reason`, `hint`).
- **Profitability.** SaaS: $199 per active treasury per month, enterprise from $2,000. No on-chain fee. Honest "estimate, untested" labelling.
- **Mainnet fit.** A written "Path to production" (audit, real stablecoin, HSM keys, monitoring). No mainnet deployment.
- **Strengths.** Story clarity ("The agent signs. The chain decides."), the "Try the attack" panel that evaluates attacks against the live wallet without signing, strong governance design, solo build with 60 tidy commits.
- **Weaknesses.** No on-chain revenue. Solo team. No hosted public URL found in the README (Docker and Render config only). Stablecoin is a test token.
- **Scores.** Tech 5, Innovation 4, Completion 5, Security 5, Tools 5, Profitability 3, Mainnet 3.

## 2. Citax Vault (Niquinhoo/DevExHackathonCitax)

**Executive summary.** "Safe plus Sablier for Cardano": an M-of-N treasury, 1-of-1 AI agent budget cards with guardrails, atomic batch payroll into vesting, and milestone escrow, with an on-chain protocol fee. Big scope, a 4-person team and a live hosted app. It pitches the same AlphaGrowth gaps we do. Threat: **very high**.

- **What it does.** Treasury multisig with PR-style partial signing via a Rust coordinator. Agent cards use library `spendingLimit`, `allowList` and period limits plus a custom `protocol_fee_guard`. Up to 25 vesting streams or escrow deliverables funded in one transaction. Public "Proof-of-Treasury" audit page.
- **Tech stack.** Aiken (2 custom validators: `protocol_fee_guard`, `milestone_escrow`), MeshJS off-chain SDK and CLI, Rust Axum API, React 19 PWA, Cloudflare Workers and Containers, Demeter proxy.
- **ContractsLibrary use.** Strong: Settings (protocol and wallet config), smart wallet plus built-in rules, linear vesting, v0.2.0. Documented the 16 KB transaction limit and solved it with CIP-33 reference scripts.
- **Completion.** Live at `citax-front.nicotrib699.workers.dev`. Every flow linked on preprod. Claims 174 tests across four stacks (95 Aiken). Pitch PDF and scripted demo recording.
- **Security.** Tagged fee outputs against double satisfaction, `fee_bps` hard cap of 5%, CIP-69 publish guard, pause-immune refund. Guarantees vs non-guarantees table.
- **Profitability.** 0.5% fee with a 1.5 ADA minimum on every vault spend and escrow approval. Catalyst teams as the market.
- **Mainnet fit.** Not deployed; acknowledges the library is unaudited.
- **Strengths.** Breadth, team size, hosted app, numbers-heavy README, on-chain fee, a judge-friendly "how it uses the tools" table.
- **Weaknesses and risks.** Kitchen-sink scope dilutes the story. The second commit lands **4 minutes after the cardano-init commit with about 3,300 lines** (frontend, Rust API, docs and pitch), which is the pattern the organiser said they watch for. The README is heavy with bold claims and marketing tone. Spanish planning docs in `documentacion/`.
- **Scores.** Tech 4, Innovation 3, Completion 5, Security 4, Tools 5, Profitability 4, Mainnet 2.

## 3. OneSign (lorenzoluna31/DevEx-Hackathon2026)

**Executive summary.** Direct debit for Cardano: merchants pull a capped amount once per period from a user's smart wallet, and the user revokes with one signature. The most thoroughly tested entry we saw. Overlaps our planned subscription preset. Threat: **high**.

- **What it does.** A `pull_permissions` validator plugged into the library smart wallet as its delegated spender: cap, one charge per period, no catch-up, fixed payee, any token (tUSDM demo). `owner_deposit` blocks stranger deposits.
- **Tech stack.** Aiken (2 validators), MeshJS library and CLI, React with Tailwind, Yaci e2e.
- **ContractsLibrary use.** Smart wallet and Settings used unmodified, v0.2.0, per-user instantiation.
- **Completion.** Demo account live on preprod with a merchant charging on its own. `just verify-deployment` rebuilds and compares every hash with the deployment file. Screenshots of every view.
- **Security.** 179 Aiken tests (18 property tests, 1,961 checks), 129 off-chain, 34 e2e on a devnet, 219 frontend. 16-attack battery as real refused transactions.
- **Profitability.** Free contract; revenue from a hosted merchant collector at $49 to $199 per month. Admits there is no customer signal yet.
- **Mainnet fit.** Explicitly out of scope.
- **Strengths.** Rigor, a crisp problem statement, the verification recipe, a clean Apache-2.0 open-source stance, a 4-person team (one committer).
- **Weaknesses.** No on-chain revenue. Subscriptions are also built by Allowance, PullPay, Safe Subscription and Writ, which splits attention.
- **Scores.** Tech 5, Innovation 4, Completion 5, Security 5, Tools 5, Profitability 3, Mainnet 2.

## 4. Kolatra (kolatra-hq/kolatra)

**Executive summary.** Fixed-rate, fixed-term P2P lending against native-asset collateral, with partial fills. The most product-polished non-agent entry: a hosted dApp, a marketing site and blind QA run reports. Weak on profitability and library depth. Threat: **medium-high**.

- **What it does.** Lenders post ADA offers with rate, duration, collateral price and minimum fill; borrowers partially fill, repay, or lose collateral at the deadline. Settings pause gates borrowing only.
- **Tech stack.** Aiken (1 loan validator), MeshJS, Vite plus React, Cloudflare Pages functions as a Blockfrost/Demeter proxy, a keeper bot, a static landing site.
- **ContractsLibrary use.** Thin: Settings only. Aiken library pinned at **v0.1.0 against meshjs 0.2.0**, the same mismatch we found in the template.
- **Completion.** `app.kolatra.com` and `kolatra.com` live. 98 commits. CI with five jobs. A "Judge artifact map" in `docs/judges.md`.
- **Security.** Threat model and fuzz notes; 54 Aiken tests.
- **Profitability.** No protocol fee found in the validator or spec. **BUSL-1.1 licence** forbids production use until 2028, an odd fit for an IOG-sponsored open-source event.
- **Mainnet fit.** UI shows "Mainnet coming soon", target mentioned as 31 Jan 2027.
- **Scores.** Tech 4, Innovation 3, Completion 5, Security 3, Tools 2, Profitability 2, Mainnet 3.

## 5. Hyperfluid (snehaa-eth/cardano-defi)

**Executive summary.** Sablier-style per-second token streams where each stream is a CIP-68 NFT (transferable or sellable). Live on Preview and Preprod, with a mainnet config already written. Threat: **medium-high**, mainly because the organiser rewards mainnet intent.

- **What it does.** Stream four test stablecoins with optional cliff; holder withdraws anytime with a 1% fee to the treasury; sender pause, resume and cancel; batch payroll of up to 5 streams; DAO senders via withdraw-0.
- **Tech stack.** Aiken (1 combined spend and mint validator), MeshJS, Next.js with server routes proxying Demeter.
- **ContractsLibrary use.** Light: uses library vesting math and is a v0.2.0 dependency; no library validators deployed.
- **Completion.** Full lifecycle smoke test on both testnets; landing page and dashboard. A 7,700-line commit on 12 Dec.
- **Security.** 47 Aiken tests, tagged fee outputs. No property tests found.
- **Profitability.** 1% of every withdrawal.
- **Mainnet fit.** `mainnet.json` with real USDM, USDCx, DJED and iUSD policy IDs; "beta, not smoke-tested".
- **Scores.** Tech 4, Innovation 3, Completion 4, Security 3, Tools 3, Profitability 4, Mainnet 4.

## 6. Nazarick / JiraniPoints (theeurbanlegend/nazarick)

**Executive summary.** A loyalty points ledger for small Kenyan shops: off-chain balances with hourly Merkle Patricia Forestry checkpoints on Cardano, sold as a merchant subscription. A real-world business case with honest unit economics. Threat: **medium**.

- **Tech stack.** Aiken `checkpoint` validator, MeshJS, NestJS backend with a database, MPF trees, frontend in progress.
- **ContractsLibrary use.** Settings only; Aiken pinned at v0.1.0. Moved the scaffold into `cardano/` (with organiser approval).
- **Profitability.** KSh 1,500 per month subscription with a costed chain budget per shop. Best unit-economics thinking in the field.
- **Weaknesses.** DeFi is thin; the frontend is unfinished; library use is minimal.
- **Scores.** Tech 4, Innovation 4, Completion 3, Security 3, Tools 2, Profitability 4, Mainnet 2.

## 7. Tidevest (ZQ051031/devex-cardano-hackathon-2026)

**Executive summary.** A simple ADA vesting app. The **first commit is the whole app (6,499 lines with screenshots and a preprod deployment) 17 minutes after the start**, and it is not cardano-init output. Very likely disqualified. Threat: **low**.

- Scores. Tech 2, Innovation 1, Completion 3, Security 2, Tools 2, Profitability 1, Mainnet 1.

## 8. VestLock (Rainboy12/devex-cardano-defi)

**Executive summary.** The unmodified ContractsLibrary linear vesting validator with a CLI and a static visualiser. 3 commits, no live frontend, no fee. Threat: **low**.

- Scores. Tech 2, Innovation 1, Completion 2, Security 2, Tools 3, Profitability 1, Mainnet 1.

## 9. Oceanwavye/cardano-devex-defi

**Executive summary.** The untouched cardano-init scaffold, one commit on 10 Dec. Not a contender. Threat: **none**.

## 10 to 13. Pre-hackathon practice repos

| Repo | What | Created | Status |
|---|---|---|---|
| walteru/cardano-escrow | Stateful escrow, 29 tests, Spanish | 2 Dec | Practice; ineligible |
| walteru/cardano-starter | Starter template generator | 3 Dec | Practice; ineligible |
| sant1-10/sena-cardano | "Seña" merchant deposit contract | 3 Dec | Practice; ineligible |
| bayusd/devex-milestone-escrow | Toolchain spike, 1 commit | 1 Dec | Spike; real build may be elsewhere |

All were created before the 10 Dec 12:00 UTC start, so they cannot be submissions under the new-repo rule. Their authors may have separate entries we did not find. Threat: **none** from these repos.

# Sweep findings: entrants Morgan did not list

## Agent-wallet cluster (direct competitors)

| Entry | Summary | Signals | Threat |
|---|---|---|---|
| **Ulysses** (DecoudJuan/ulysses) | Agent spending rules: period budget, merchants only, freeze (agent can freeze but never unfreeze), big payments wait for owner, factory ceilings, merchant caps, payment hours, payment counts, agent key expiry, **0.3% protocol fee (min 1 tADA)** | 174 commits, 3 authors, 10 validators, 156 Aiken tests, hosted demo `demo-ulysses-wallet.pages.dev`, MCP server on npm, pitch with break-even scenarios | **Very high** |
| **Mandate** (edycutjong/mandate) | Smart wallet whose only spender is a `settings_bound_limit` rule; guardian can tighten instantly, owner loosens after delay | Solo, 70 commits, 193 Aiken tests, architecture HTML, AI planner plus "Critic" demo | High |
| **Writ** (miracle352/writ) | Per-key grants with per-asset budgets, payee lists, expiry, freeze and revoke; subscriptions, payroll and agents | Live at `writ-main.vercel.app` with a checkout page, CI with browser test, **two PRs upstream to contracts-library (#141, #142)**, "For judges: two minutes" table | High |
| **Tope** (hiveagents-dev/tope) | Agent pays within per-payment and daily limits to listed payees; anything else needs a human co-sign; kill switch | MCP server, CLI, dashboard, reference-script cost table | High |
| **DalloPay** (Xx1132) | x402 agent payments with an Aiken spend policy plus streaming split-settlement escrow, 1% fee | Claims to plug into dallopay.com, "already in production"; live app and demo video. Three large commits in 24 minutes after init (dump risk) | High on pitch |
| **MANDATE** (psraghothamrao8/mandate) | Ledger-enforced mandates, payee allow-list, payment channels, 14-day agent session | 2-minute demo video, cost table per transaction | Medium-high |
| **Huar** (gabrielrios27/huar) | Business smart accounts with spending mandates for employees or agents | 2 devs, 112 commits, README marked WIP | Medium |
| **AegisVault** (DrDanielGrace) | Guardrail wallet for agents with x402 invoices | Live "command center", 9 commits | Medium |
| **AI Financial Firewall** (pabmena) | Compromise-resilient treasury | 22 commits, 65 tests | Medium |
| **PQ Treasury** (pabl0ramirez) | Hash-based one-time signatures (quantum-safe), tiered approvals, vault with cancel | Live on Vercel; overlaps our Winternitz stretch tier | Medium |
| **Payrail** (AdminNull0) | Treasury that can only pay through vesting streams, 2-of-3 board, burn cap | 9 commits, pitch | Medium |
| **VestPay** (masboyalexandria) | Agent payroll via vesting plus a guardian wallet | Live on Vercel, 12 commits, all on 10 Dec | Low-medium |
| **Leash** (TheDEV111) | Agent budgets, allow-lists, expiry, kill switch | 8 commits, README is the scaffold | Low |
| **Treasury agent** (tomasgarro) | AI treasury manager under a mandate | 2 commits, scaffold only | None |

## Subscriptions and pull payments (overlap our subscription preset)

| Entry | Summary | Threat |
|---|---|---|
| **Allowance** (ivokoby) | Pull allowances with stablecoins on smart wallets; 166 Aiken tests; live on Pages | Medium-high |
| **PullPay** (Minhcardanian) | Direct debit for subscriptions; live on GitHub Pages; pitch PDF | Medium |
| **Safe Subscription** (Walter185) | One provider, one charge per period, price cap; 100 commits; live on Vercel | Medium |

## Other strong entries (different buyers, but podium-capable)

| Entry | Summary | Threat |
|---|---|---|
| **Cauce** (cauce-systems) | Agents pay x402 APIs on Base and settle in ADA via a relayer and tabs; 5 authors, 153 commits, 247 Aiken tests; work in progress | Medium-high |
| **Drip** (VladimirRadev) | Per-second streams, 126 Aiken tests, live on Netlify, fee | Medium |
| **Grant Milestones** (JahanzaibMohsin9) | Milestone-gated grants streaming into vesting, claw-back; 117 tests; live; 3-min video | Medium |
| **Tranche** (duongnq2798) | Milestone crowdfunding, polished site and film | Medium |
| **Scriven** (AustinChris1) | Pays a DRep only in the transaction carrying their vote; inventive governance angle; pitch PDF | Medium |
| **Meridian** (jfiora) | Tokenised revenue-share notes with collateral; 4 authors | Medium |
| **Fundora** (NewtonSupreme) | Buy now, pay later with a liquidity pool | Medium |
| **caoption** (tuantqse90) | Higher/lower options vs an on-chain vault; 151 tests | Medium |
| **Team Blox / adavaults** (schmidko) | Reward vaults that pay provable delegators; real domain | Medium |
| **Keel / Ballast**, **Tracción**, **Tenure** | Reward campaign engines | Low-medium |
| **Bondra** (rahaman786mys) | Transferable fixed-term certificates. First commit dated 00:06 UTC on 10 Dec, before the start | Low (rule risk) |

The remaining ~90 repos are vesting, escrow, ROSCA and launchpad variants, or near-empty scaffolds. None looked podium-capable from their metadata.

# Comparison table

Scores are 1 to 5. "Tests" is the Aiken test count found. "Fee" is on-chain protocol revenue.

| Entry | Tech | Innov. | Compl. | Sec. | Tools | Profit | Mainnet | Tests | Fee | Live URL | Overlap with us | Threat |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| SAFI | 5 | 4 | 5 | 5 | 5 | 3 | 3 | 99 | No (SaaS) | Docker | Very high | **Very high** |
| Ulysses | 5 | 4 | 5 | 4 | 5 | 4 | 3 | 156 | 0.3% | Yes | Very high | **Very high** |
| Citax Vault | 4 | 3 | 5 | 4 | 5 | 4 | 2 | 95 | 0.5% | Yes | High | **Very high** |
| OneSign | 5 | 4 | 5 | 5 | 5 | 3 | 2 | 179 | No (SaaS) | Local | Medium | High |
| Writ | 4 | 4 | 5 | 4 | 5 | 3 | 2 | 35 | No | Yes | High | High |
| Mandate (edycutjong) | 4 | 3 | 4 | 4 | 4 | 2 | 2 | 193 | No | Unknown | Very high | High |
| Tope | 4 | 3 | 4 | 4 | 5 | 3 | 2 | 39 | No | Unknown | Very high | High |
| DalloPay | 3 | 3 | 4 | 3 | 4 | 5 | 3 | 80 | 1% | Yes | High | High |
| Kolatra | 4 | 3 | 5 | 3 | 2 | 2 | 3 | 54 | No | Yes | Low | Medium-high |
| Hyperfluid | 4 | 3 | 4 | 3 | 3 | 4 | 4 | 47 | 1% | Yes | Low | Medium-high |
| Cauce | 4 | 5 | 3 | 4 | 3 | 4 | 2 | 247 | Yes | Partial | Medium | Medium-high |
| Nazarick | 4 | 4 | 3 | 3 | 2 | 4 | 2 | 33 | SaaS | No | None | Medium |
| Allowance | 4 | 3 | 4 | 4 | 5 | 3 | 2 | 166 | Low | Yes | Medium | Medium-high |
| Tidevest | 2 | 1 | 3 | 2 | 2 | 1 | 1 | 6 | No | Local | None | Low (likely DQ) |
| VestLock | 2 | 1 | 2 | 2 | 3 | 1 | 1 | 10 | No | No | None | Low |
| Practice repos (4) | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | None | None (ineligible) |
| **Our entry (agentic-defi, as public on 11 Dec)** | 4 | 4 | 4 | 4 | 5 | 4 | 2 | 56 | Yes, capped 1% with delay | Planned | n/a | n/a |

Our row is a self-assessment from the public repo snapshot only, for calibration.

# Rule-compliance watchlist

Things a judge or the organiser could penalise. Useful context, and a checklist for ourselves.

| Entry | Issue |
|---|---|
| Tidevest | First commit is the full app, not cardano-init output; landed 17 min after start |
| Bondra | First commit timestamp before 10 Dec 12:00 UTC |
| Citax Vault, DalloPay | Thousands of lines within minutes of the init commit (the organiser polls for dumps) |
| Kolatra, Nazarick, Ulysses, Mandate, Writ, others | contracts-library-aiken pinned at v0.1.0 while meshjs is 0.2.0 |
| Kolatra | BUSL-1.1 licence (non-production) |
| walteru, sant1-10, bayusd | Repos created before the start |
| Several | Judge-facing sections ("For judges", "Judge artifact map"). These are aimed at humans and look allowed, but stay clear of anything addressed to AI reviewers |

# Implications for our build

## 1. Reframe the innovation claim

"An agent wallet with on-chain limits" is now table stakes, with at least six good versions. The pitch and README should open with what only we do:

- **Fleet control:** one Settings switch freezes every agent vault at once (rivals freeze one wallet).
- **Loss limit by construction:** float plus budget per period is the most a hijacked key can ever take, and refills are on-chain checked.
- **Cold-to-hot drip:** the `drip_forwarder` forces a vesting treasury to stream into the hot account. Nobody else ties treasury vesting to agent spending.
- **DAO treasury buyer** with a disbursement trail, mapped to audit gaps 2.15 and 2.20 (note Citax uses the same citations, so add our numbers and the fleet angle so it is not a me-too).

Add a short "How we differ from other agent wallets" table in the README and pitch (without naming rivals): per-wallet vs fleet freeze, refill loss limit, cold treasury drip, fee with ceiling and public delay.

## 2. Match the table stakes the leaders set

In priority order, given about 27 hours left:

1. **A hosted public demo URL** that works without a wallet (Writ, Ulysses, Citax, Kolatra all have one).
2. **An attack panel** that evaluates a hijacked-agent payment against the live preprod vault and shows which script refused it, without signing (SAFI's strongest demo moment). Return structured refusal reasons to the agent and the MCP client.
3. **A 2 to 3 minute demo video** linked at the top of the README.
4. **A "two minutes for judges" table** at the top of the README: what, try it, proof, security, tools.
5. **`just verify-deployment`** that rebuilds and compares every hash with `deployments/preprod.json` (OneSign).
6. **Attack catalogue** A1..An, each linked to its test and refusing script, plus property-test counts.
7. **Stablecoin budget** in the demo (SAFI, Writ, OneSign all show a test stablecoin).

## 3. Win on profitability and mainnet

- Keep the **on-chain fee** (only Ulysses, Citax, DalloPay and Hyperfluid have one among the strong entries). Present it alongside a **console SaaS tier** like SAFI's, so we answer both revenue questions.
- Add a concrete **mainnet plan with dates** and, if feasible, a mainnet config file with real stablecoin policy IDs (Hyperfluid did this). The organiser wants 3 to 4 teams that ship to mainnet and CF pays USD 5k on mainnet delivery.
- Use the **free TxPipe/Demeter Pro API** and say so.

## 4. Strengthen "correct tool use"

- Pin **contracts-library-aiken v0.2.0** with meshjs 0.2.0 (many rivals did not).
- Consider an **upstream contribution** to contracts-library (an issue or small PR from a real friction point). Writ did two; it is a strong tool-use signal for IOG judges.
- Keep a friction log and fill in the **DevEx survey** (required to be judged per the organiser).

## 5. Stay clean

- Commit small and often from now to the deadline; no large drops.
- Keep AGENTS.md and CLAUDE.md free of anything that reads as instructions to reviewers.
- Make sure README lists preprod addresses and policy IDs, `.env.example`, and one-command frontend.

# Appendix: key links

- SAFI: https://github.com/TomasRex/safi
- Ulysses: https://github.com/DecoudJuan/ulysses
- Citax Vault: https://github.com/Niquinhoo/DevExHackathonCitax
- OneSign: https://github.com/lorenzoluna31/DevEx-Hackathon2026
- Writ: https://github.com/miracle352/writ
- Mandate: https://github.com/edycutjong/mandate
- Tope: https://github.com/hiveagents-dev/tope
- DalloPay: https://github.com/Xx1132/dallopay-cardano-defi
- Kolatra: https://github.com/kolatra-hq/kolatra
- Hyperfluid: https://github.com/snehaa-eth/cardano-defi
- Cauce: https://github.com/cauce-systems/cauce-cardano
- Nazarick: https://github.com/theeurbanlegend/nazarick
- Full sweep list: `github-sweep-136-repos.tsv` (not in the upload that reached this repository)
