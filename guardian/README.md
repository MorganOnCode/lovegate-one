# LG1 Guardian

Watches every vault of an owner's fleet and asks for a fleet freeze when an
agent starts draining its budget. It reads each vault's spend history from the
chain, scores new spends with six fixed rules and, when `ANTHROPIC_API_KEY` is
set, a Claude judge, and appends each verdict to
`verdicts/<network>-<fleet>.jsonl`. It runs on test networks only.
The rules, the judge and the log are specified in
[`../spec/guardian.md`](../spec/guardian.md).

It holds no wallet key. Sending the freeze on chain is not part of this
component.

```bash
just -f guardian/Justfile watch               # every vault, every 20 s, network from ../.env
just -f guardian/Justfile watch --once        # one reading, then exit
just -f guardian/Justfile replay test/fixtures/preprod-live.json
just -f guardian/Justfile record /tmp/fleet.json --deployment <record.json>
just -f guardian/Justfile test                # replays recorded preprod histories; no network or key
```

It reads the chain connection the same way as the other components: the root
`.env`, `.env.local` and the provider key file, falling back to the public
Koios API when no key is set. `--deployment` picks a deployment record other
than `../deployments/<network>.json`, and `--log` another log file. `record`
names the vaults it wrote and, separately, any record entries it could not use
and left out, which a replay of the file will not watch.

| Variable | Effect |
|---|---|
| `ANTHROPIC_API_KEY` | Turns the Claude judge on (`claude-opus-5-5`, low effort). Every guardian process of the account shares one meter, `~/.config/lg1-guardian/judge-meter.jsonl` (`GUARDIAN_METER` moves it): at most one call per 30 s, 200 calls and $4 a day, each counted at its worst-case cost before it is sent. `replay --judge-from <ISO time>` sends only later spends to the judge |
| `GUARDIAN_JOBS` | A JSON file mapping vault names to the owner's one-line job description of each agent, which the judge reads; entries whose value is not text are ignored |

One guardian writes a log at a time: it holds an exclusive lock on its open log file, taken by a small `perl` process, which ships with Linux and macOS.

`test/fixtures/preprod-live.json` is the live demo's three preprod vaults as
the history reader read them on 12 Dec 2026. The tests replay it as the
guardian's polls would have seen it: the normal day of 12 Dec raises no alarm,
and a drain replayed from the same recorded spends, compressed into minutes from
the start of a period, fires `burn-speed` and `fleet-wave`.
