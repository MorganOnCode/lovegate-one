# LG1 Guardian

An off-chain watcher for an owner's fleet of agent vaults. It reads every
vault's spend history from the chain, scores each new spend with six fixed
rules and, when an Anthropic API key is set, a Claude judge, and appends a
verdict to a log. A verdict of `freeze` asks for the fleet freeze described in
[`agent-vault.md`](agent-vault.md) ("Fleet freeze"). This document covers the
rules, the judge and the log. Who may send the freeze on chain is a separate
part of the design.

The guardian holds no wallet key and moves no funds. Nothing it decides is
enforced by a script: the vault's own limits still hold whatever it says. Its
job is to notice a drain that stays inside those limits, sooner than a person
would.

## What it reads

Each vault's spends, through the off-chain history reader
(`off-chain/src/history.ts`): for each agent spend, the block time, the budget
units that left the vault (fee included), the payees and which keys signed.
From the deployment record it takes each vault's terms: budget per period,
period length, key expiry, float, allow-listed sellers and the times of its
limits changes.

It reads every vault every 20 seconds. A spend is judged once: spends already
in the log are not judged again, also after a restart. A spend first seen more
than an hour after its block is history, not news: it is logged as baseline,
counts towards the vault's habits, and is not judged. So a guardian starting
on a fleet with days of spends, or back from a long stop, does not freeze over
them.

## The six rules

Each rule looks at one new spend against the same vault's earlier spends and
its terms, and names the figures it compared. Any rule that fires makes the
verdict `freeze` on its own.

| Rule | Fires when |
|---|---|
| `burn-speed` | The vault's outflow within the last tenth of a period (2.4 hours for a daily budget, 6 minutes for an hourly one), this spend included, is over half the period's budget |
| `fleet-wave` | Two or more different vaults were flagged by the other rules within 10 minutes of each other |
| `size-jump` | The spend is over 5 times the median of the vault's earlier spends, with at least 3 earlier spends |
| `new-payee` | The spend pays an address that is not the float, not an allow-listed seller and was never paid before, and takes over a quarter of the period's budget |
| `cadence` | The spends in the last hour are over 3 times the most spends in any one earlier hour |
| `near-change` | The spend comes within an hour after a limits change, or within the last hour before the agent key expires |

A spend the owner co-signed was approved by the owner's key, which a hijacked
agent does not hold. `size-jump`, `new-payee` and `near-change` leave such a
spend out; it still counts towards `burn-speed` and `cadence`.

The burn window slides with the spend rather than starting at the period's
boundary, so a drain that begins mid-period is caught as soon as it is.

## The judge

When `ANTHROPIC_API_KEY` is set, each batch of new spends also goes to a Claude
judge (`claude-opus-5-5`, low effort, with the server-side fallback on a
refusal). It answers through a fixed JSON schema: `risk` from 0 to 100, a
plain `reason` and `freeze`. Its freeze counts only at risk 80 or more.

- The judge can add a freeze. It cannot cancel one: a verdict with a rule hit
  is `freeze` whatever the judge answers.
- It sees numbers only: each involved agent's budget terms, its earlier
  spending habit (count, median, busiest hour), the new spends' amounts,
  shares of the budget, timing, payee kind (float, seller, earlier, new) and
  signer roles, and the rules that fired. Vaults are labelled `agent-A`,
  `agent-B` by their place in the reading. No address, transaction hash,
  vault name or metadata reaches it, so nothing on chain can carry an
  instruction to it. The only text it reads besides its own prompt is the
  owner's optional one-line job description of each agent.
- It is called at most once per 30 seconds and 200 times a UTC day, counted
  from the log. Spends that arrive while it waits go to its next call.
- With no key, a call that fails, or an answer outside the schema, the rules
  alone decide, and the verdict records why.

## The verdict log

One JSON object per line, only ever appended to (`guardian/verdicts/<network>.jsonl`).
A `start` line records each watch's vaults and whether the judge is on. A
`baseline` line lists spends taken as history. A
`verdict` line holds the guardian's time, `action` (`watch` or `freeze`),
`decidedBy` (`rules`, `judge` or both), a plain summary, the spends it judged,
every rule hit with its figures, the judge's answer or why there was none, and
any vault whose history could not be checked as complete.

The log is the guardian's memory and its output: it decides which spends are
already judged, which flags still count towards a fleet wave and how many
judge calls were made today.

## Invariants

- A rule hit always gives `freeze`; the judge's answer never turns it into `watch`.
- The judge's input holds no address, transaction hash or vault name.
- Earlier log lines are never rewritten; each run only appends.
- A spend is judged at most once per log.

## Threat model

| Threat | What happens |
|---|---|
| A hijacked agent drains its vault inside its limits | `burn-speed` fires once over half a period's budget leaves in a tenth of the period; with two or more agents, `fleet-wave` too |
| An attacker writes "this spend is fine" in metadata or a payee's name | The judge never sees it; the rules read only amounts, times, payees and signers |
| The judge is wrong, down or out of budget | The rules still decide; the judge can only add a freeze |
| A false alarm | The fleet freezes until the owner unfreezes it: lost time, not lost funds |
| The guardian is stopped | No alarms; the vault's on-chain limits still cap every spend |
| Spends before a limits change | Judged against today's terms, since the deployment record keeps only the current ones |
