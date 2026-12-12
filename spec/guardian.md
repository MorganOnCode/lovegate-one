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
unknown, never as zero, and judged again once its amount can be read. A spend
decided while its vault's earlier history had gaps is decided again once that
history reads whole. A vault that cannot be set up or read is recorded with
its error and its last known spends, and the other vaults are still read; so
is a malformed entry in the record: the record's own fields are read as one
whole and each vault entry on its own, so a null entry or a budget that is
not a whole number of zero or more (blank and negative included) is that
vault's failure, while an explicit zero budget is kept. Entries that share a
name are all failures, never judged by each other's terms. A failed entry is
shown in coverage under its place label (`entry 3 (name)`) and never used in a
decision or a recording, so a real vault with the same name keeps its own
terms. A history read that stopped partway counts
as a failed read, not a quiet gap, and a provider that cannot be reached at
all is a failed reading in the log, retried on the next poll. No words of a
provider's error are kept, because a provider address can hold its key: a
failure is logged as what the guardian was doing, the error's kind (such as
`ECONNREFUSED`) and its HTTP status, a history gap only as one of the history
reader's fixed sentences, and the chain source by its kind (such as Koios),
never its address. A spend first seen more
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
| `new-payee` | The spend pays exactly one address, which is not the float and was never paid before, an allow-listed seller's first payment included, and its payout (the outflow less the protocol fee) is over a quarter of the period's budget. With more than one payee, each one's share is unknown and the rule does not guess it. See the rules on a history with gaps below |
| `cadence` | The spends in the last hour are over 3 times the most spends in any one earlier hour |
| `near-change` | The spend comes within an hour after a limits change, or within the last hour before the agent key expires |

A spend the owner co-signed was approved by the owner's key, which a hijacked
agent does not hold. `size-jump`, `new-payee` and `near-change` leave such a
spend out; it still counts towards `burn-speed` and `cadence`.

On a history with gaps, `size-jump`, `cadence` and `new-payee` do not fire:
missing earlier spends could lower the median or the busiest hour, or hide an
earlier payment to the payee. `burn-speed` and `near-change` still fire, as a
missing spend only adds to a burn and change and expiry times come from the
record. The spend is decided again once the history reads whole. The judge is
told the same: `historyWhole` false, the habit figures, the outflow in the
last tenth of the period and the minutes since the previous spend null, and
an unseen payee undetermined.

The burn window slides with the spend rather than starting at the period's
boundary, so a drain that begins mid-period is caught as soon as it is.

The rules compare amounts as whole numbers of the budget unit, so their limits
hold exactly for large token amounts too. A budget of zero allows nothing: any
outflow fires `burn-speed`, and its share of the budget is logged as `null`,
not as a number.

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
  new, each against the vault's spends before that payment in chain order)
  and signer roles, and the rules that fired. Vaults are labelled
  `agent-A`, `agent-B` by their place in the reading. No address, transaction
  hash, vault name or metadata reaches it, so nothing on chain can carry an
  instruction to it. The only text it reads besides its own prompt is the
  owner's optional one-line job description of each agent, read only from the
  owner's jobs file (`GUARDIAN_JOBS`), never from a deployment record or a
  recording; only the file's own entries whose value is text count. A
  replayed recording is checked field by field before anything is judged:
  signer roles must be agent, owner or other, amounts and budgets whole
  numbers written as text, vault names distinct, and every spend time one a
  date can hold.
- Each call sends the 40 newest waiting spends at most, and only those are
  marked judged; the rest keep waiting. It asks for at most 1,500 output
  tokens. Its cost ceiling counts one input token per byte of the request plus
  2,000 for framing, the full output, and the same again at the fallback
  model's prices, as a refusal can bill both: about 14 cents.
- A meter shared by every guardian process of the computer's account
  (`~/.config/lg1-guardian/judge-meter.jsonl`) records each call before it is
  sent, at that ceiling, on the wall clock. It needs no lock: each process
  appends its row, then reads the ledger from the top, where a row counts only
  if the limits still allowed it after the rows that count before it; two
  processes racing for one slot cannot both win, and a process that dies holds
  nothing. A cost that is not a positive amount, or a clock reading that is
  not a real time, is refused before anything is written; a ledger that
  cannot be read, or a line that is not a positive amount at a real time,
  stops all calls until it is checked, and the log says which. It allows one call per 30 seconds, 200 calls and $4 per UTC day. A
  refusal other than the 30 second pace is logged once each time its reason
  changes, and once when calls are allowed again. A refused call leaves the
  spends waiting; they are sent on a later poll. Waiting spends are kept in the
  log with their queue revision, so a restart does not lose them, and a
  judgement settles a spend only at the revision it was sent: a spend queued
  again while a call about it ran keeps waiting, also after a restart. Past
  200 waiting, the oldest are left to the rules and logged as such. A failed
  call is not retried. A replay can start the judge at a given time
  (`--judge-from`, refused when it is not a time), so a drill's calls go to the
  drill. The start time is kept on the log's `start` line and the spends
  waiting for the judge on its `verdict` lines, so a restart without
  `--judge-from` keeps it for both.
- With no key, no budget left, a call that fails, or an answer outside the
  schema, the rules alone decide, and the log records why.

## The verdict log

One JSON object per line, only ever appended to, one log per network and fleet
(`guardian/verdicts/<network>-<fleet>.jsonl`). A log of another network or
fleet is refused, and only one running guardian writes a log at a time: the
writer holds an exclusive `flock` on the open log file for its whole life.
The lock belongs to the open file, so every path to one log meets it and a
path replaced later moves neither the lock nor the writes: the writer reads
and appends only through its locked descriptor. Node has no `flock`, so the
guardian hands its open file to a small `perl` process (standard on Linux and
macOS), which takes the lock on it and exits; the lock stays with the
guardian's descriptor and the kernel drops it when the guardian ends, however
it ends, leaving nothing to clean up. No path reaches perl. A starting
guardian waits up to two seconds for a lock another is releasing.

A line counts as written only once every byte of it, its newline last, is in
the file; a write that stops short or fails stops the guardian before it
counts that line's spends as decided, so it decides them again on the next
poll. Readers take only lines that end in a newline and parse. A line cut
short, even one whose JSON is whole, is never published: the next append
closes it with a NUL byte, which no JSON allows, before its own line. The
guardian keeps a flag, a coverage notice, a meter notice or a dropped queue
entry in memory only once its line is written, so a retry and a restart agree.
A failed fleet read and a failed log write are reported apart: only a read
that fails is logged as a fleet that could not be read. A poll whose verdict
could not be written starts no judge call; the next poll's verdict queues its
spends as read then, and the delivery timer still writes an answer already
given. A one-shot watch
exits 1 when a judgement cannot be written; a daemon reports
it, keeps the answer in memory and tries every 5 seconds, on a timer of its
own that a stalled chain read cannot hold back, to write that same line,
paying for no new call; a crash
loses the kept answer, and after a restart its spends, still queued in the
log, go to the judge again. A spend's revision already at the judge is never
trimmed from the queue, so the log never calls a judged spend skipped. A queue trim whose skip line could not be written is done again
before the next judge call, and after a restart, so spends past the cap never
reach the judge.

- `start`: a watch began, its network, fleet, the kind of chain source, its
  vaults, whether the judge is on and any judge start time.
- `baseline`: spends taken as history.
- `verdict`: the rules' decision on new spends: the guardian's time, `action`
  (`watch` or `freeze`), `decidedBy` (`rules` or none), a plain summary, the
  spends (each with `historyWhole`), every rule hit with its figures and the
  spend it fired on (for `fleet-wave`, the spend that completed the wave),
  `queued`: the spends that wait for the judge with their queue revision, and
  any vault whose history could not be checked as complete.
- `judgement`: the judge's decision on the spends it settles, each at the
  queue revision it was sent: `action`, `decidedBy` (`judge` or none), its risk
  and reason, or why it gave none.
- `meter`: the judge meter began refusing calls for a reason other than its
  pace (`cap`, `budget`, `ledger` or `invalid`), or allows them again (`ok`).
- `coverage`: which vaults were read, which of them were unchanged and reused
  their last whole history (`reused`), and which have gaps, or that the whole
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
- The rules decide a spend once per log, and again each time a missing amount or a missing part of its vault's history arrives; history is never decided.
- No log line or screen line holds a provider's host name, address or key.

## Threat model

| Threat | What happens |
|---|---|
| A hijacked agent drains its vault inside its limits | `burn-speed` fires once over half a period's budget leaves in a tenth of the period; with two or more agents, `fleet-wave` too |
| An attacker writes "this spend is fine" in metadata or a payee's name | The judge never sees it; the rules read only amounts, times, payees and signers |
| The judge is wrong, slow, down or out of budget | The rules still decide, without waiting for it; the judge can only add a freeze |
| Part of the history cannot be read | Amounts stay unknown, the rules that lean on earlier spends wait for a whole history, a `coverage` line says which vault has gaps, and the spend is decided again once read |
| A provider error echoes the provider's address and key | Only the operation, the error's kind and its HTTP status reach the log, a recording or the screen |
| A false alarm | The fleet freezes until the owner unfreezes it: lost time, not lost funds |
| The guardian is stopped | No alarms; the vault's on-chain limits still cap every spend |
| Spends before a limits change | Judged against today's terms, since the deployment record keeps only the current ones |
