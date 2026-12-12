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
limits changes. It reads the record again on every poll, so an added vault, new
limits or a limits change count from the next poll. It watches one fleet: a
record for another network or fleet stops it. It runs on test networks only and
refuses mainnet before it connects. A vault that cannot be read is logged as a
gap and the other vaults are still judged.

It reads every vault every 20 seconds. A vault whose current output is the one
its last complete history ended at is not read again in full. A spend is judged
once, identified by its vault and transaction, so each vault's part of a joint
spend is judged: spends already in the log are not judged again, also after a
restart. A spend whose amount could not be read is judged with the amount
unknown, never as zero, and judged again once its amount can be read. A spend first seen more
than an hour after its block is history, not news: it is logged as baseline,
counts towards the vault's habits, and is never judged, even if its amount is
read later. So a guardian starting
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
| `size-jump` | The spend is over 5 times the median of the vault's earlier spends |
| `new-payee` | The spend pays exactly one address, which is not the float and was never paid before, an allow-listed seller's first payment included, and its payout (the outflow less the protocol fee) is over a quarter of the period's budget. With more than one payee, each one's share is unknown and the rule does not guess it |
| `cadence` | The spends in the last hour are over 3 times the most spends in any one earlier hour |
| `near-change` | The spend comes within an hour after a limits change, or within the last hour before the agent key expires |

A spend the owner co-signed was approved by the owner's key, which a hijacked
agent does not hold. `size-jump`, `new-payee` and `near-change` leave such a
spend out; it still counts towards `burn-speed` and `cadence`.

The burn window slides with the spend rather than starting at the period's
boundary, so a drain that begins mid-period is caught as soon as it is.

The rules compare amounts as whole numbers of the budget unit, so their limits
hold exactly for large token amounts too.

## The judge

When `ANTHROPIC_API_KEY` is set, the spends of each verdict also go to a
Claude judge (`claude-opus-5-5`, low effort, with the server-side fallback to
`claude-opus-4-8` on a refusal). It runs beside the polls: a rule verdict is written as soon as the
spends are read, and the judge's answer follows as its own line. It answers
through a fixed JSON schema: `risk` from 0 to 100, a plain `reason` and
`freeze`. Its freeze counts only at risk 80 or more.

- The judge can add a freeze. It cannot cancel one: its answer is a later line
  and never changes a verdict already written.
- It sees numbers only: each involved agent's budget terms, its earlier
  spending habit (count, median, busiest hour), the new spends' amounts (or
  unknown), shares of the budget, timing, payee kind (float, seller, earlier,
  new) and signer roles, and the rules that fired. Vaults are labelled
  `agent-A`, `agent-B` by their place in the reading. No address, transaction
  hash, vault name or metadata reaches it, so nothing on chain can carry an
  instruction to it. The only text it reads besides its own prompt is the
  owner's optional one-line job description of each agent.
- Each call sends the 40 newest waiting spends at most, and only those are
  marked judged; the rest keep waiting. It asks for at most 1,500 output
  tokens. Its cost ceiling counts one input token per byte of the request plus
  2,000 for framing, the full output, and the same again at the fallback
  model's prices, as a refusal can bill both: about 14 cents.
- A meter shared by every guardian process of the computer's account
  (`~/.config/lg1-guardian/judge-meter.jsonl`) records each call before it is
  sent, at that ceiling, on the wall clock, under a lock only its owner
  releases. An unreadable line in it stops all calls until it is checked. It allows one call
  per 30 seconds, 200 calls and $4 per UTC day. A refused call leaves the
  spends waiting; they are sent on a later poll. Waiting spends are kept in the
  log, so a restart does not lose them; past 200 waiting, the oldest are left
  to the rules and logged as such. A failed call is not retried. A replay can
  start the judge at a given time (`--judge-from`), so a drill's calls go to
  the drill.
- With no key, no budget left, a call that fails, or an answer outside the
  schema, the rules alone decide, and the log records why.

## The verdict log

One JSON object per line, only ever appended to, one log per network and fleet
(`guardian/verdicts/<network>-<fleet>.jsonl`). A log of another network or
fleet is refused, and only one running guardian writes a log at a time.

- `start`: a watch began, its network, fleet, where it reads the chain from,
  its vaults and whether the judge is on.
- `baseline`: spends taken as history.
- `verdict`: the rules' decision on new spends: the guardian's time, `action`
  (`watch` or `freeze`), `decidedBy` (`rules` or none), a plain summary, the
  spends, every rule hit with its figures, whether the judge will see them, and
  any vault whose history could not be checked as complete.
- `judgement`: the judge's decision on the spends it settles: `action`,
  `decidedBy` (`judge` or none), its risk and reason, or why it gave none.
- `coverage`: which vaults were read and which have gaps, or that the whole
  reading failed. Written at the first reading and at each change, also on polls
  with no new spends.

A freeze is any `verdict` or `judgement` line with `action` `freeze`.

The log is the guardian's memory and its output: it decides which spends are
already decided, which flags still count towards a fleet wave and which spends
still wait for the judge. The judge's call count and spending are kept in the
meter, not here.

## Invariants

- A rule hit always gives `freeze`, written before the judge is asked; the judge's answer never turns it into `watch`.
- The judge's calls never pass 30 seconds apart, 200 a day or $4 a day, across every guardian process on the computer.
- The judge's input holds no address, transaction hash or vault name.
- Earlier log lines are never rewritten; each run only appends.
- The rules decide a spend once per log, and once more if its amount was unread and is read later; history is never decided.

## Threat model

| Threat | What happens |
|---|---|
| A hijacked agent drains its vault inside its limits | `burn-speed` fires once over half a period's budget leaves in a tenth of the period; with two or more agents, `fleet-wave` too |
| An attacker writes "this spend is fine" in metadata or a payee's name | The judge never sees it; the rules read only amounts, times, payees and signers |
| The judge is wrong, slow, down or out of budget | The rules still decide, without waiting for it; the judge can only add a freeze |
| Part of the history cannot be read | Amounts stay unknown, a `coverage` line says which vault has gaps, and the spend is judged again once read |
| A false alarm | The fleet freezes until the owner unfreezes it: lost time, not lost funds |
| The guardian is stopped | No alarms; the vault's on-chain limits still cap every spend |
| Spends before a limits change | Judged against today's terms, since the deployment record keeps only the current ones |
