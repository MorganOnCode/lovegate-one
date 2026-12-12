# Recorded videos

Two silent videos with burned-in captions, cut from the scripts in this folder
and its parent. A caption file sits beside each one for players that show
subtitles.

| File | Script | Format |
|------|--------|--------|
| [`lg1-submission-3min.mp4`](lg1-submission-3min.mp4) and [`.srt`](lg1-submission-3min.srt) | [Video script](../video-script.md), section 1 | 3:00, 1280 x 720, H.264, 24 fps, no sound |
| [`lg1-cut-a-60s.mp4`](lg1-cut-a-60s.mp4) and [`.srt`](lg1-cut-a-60s.srt) | [Explainer script](explainer-script.md), Cut A | 1:00, 1080 x 1920 (9:16), H.264, 24 fps, no sound |

Both run on the Cardano preprod test network with test ADA, and say so on
screen. Neither this code nor the ContractsLibrary it uses is audited.

## Where each picture comes from

- **The homepage replay**: the landing page's hero, its five-step flow and its
  interactive replay of recorded preprod runs (a payment and a refill waiting
  for the owner's approval), recorded in a browser. The replay signs and sends
  nothing.
- **The treasury console**: `just frontend` on main, reading preprod.
- **The terminal**: real output of `just try agent-3 100` (refused by the
  on-chain rules) and `just try agent-3 5` (accepted, not submitted). `just
  try` builds and evaluates a refill and never submits it.
- **The devnet suite**: the refused-attack list and the final line of a CI
  run of `CARDANO_INIT_REQUIRE_DEVNET=1 just test` on main.
- **The explorer**: AdaStat's preprod pages for the 10 ADA refill
  (`c66321ce…`), the three purchases (`a7d8613d…`, `da367509…`,
  `e8bacf95…`), the co-signed 21 ADA refill (`86d47b79…`) and the protocol
  treasury address.

No frame shows a signing key, a mnemonic or a provider key.

## Where the cuts differ from the scripts

- **The name.** The scripts say "devex-hackathon"; the videos use the
  product's name, LG1.
- **The agent in the terminal.** The scripts run `just try` on agent-1, whose
  budget is 30 ADA a day. The terminal scenes run it on agent-3, the hosted
  live demo's agent, whose budget is 30 test ADA an hour, and the captions say
  so. Agent-1 still appears in the console scenes.
- **No face to camera.** Cut A's face-to-camera beats are title cards, since
  the videos carry captions only.
- **The 3-minute video** adds one line from Cut B after the refusal ("Five
  ADA, inside the budget, passes. Neither command submits anything.") and
  says "a budget per period" where the script says "a budget per day", since
  its replay shows agent-3's hourly budget.
