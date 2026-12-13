# Recorded videos

Two silent videos with burned-in captions, cut from the scripts in this folder
and its parent. A caption file sits beside each one for players that show
subtitles.

| File | Script | Format |
|------|--------|--------|
| [`lg1-submission-3min.mp4`](lg1-submission-3min.mp4) and [`.srt`](lg1-submission-3min.srt) | [Video script](../video-script.md), section 1 | 3:00, 1280 x 720, H.264, 24 fps, no audio track |
| [`lg1-cut-a-60s.mp4`](lg1-cut-a-60s.mp4) and [`.srt`](lg1-cut-a-60s.srt) | [Explainer script](explainer-script.md), Cut A | 1:00, 1080 x 1920 (9:16), H.264, 24 fps, no audio track |

Both run on the Cardano preprod test network with test ADA, and say so on
screen. Neither this code nor the ContractsLibrary it uses is audited.

## The Lovegate pass

Both cuts wear the [brand kit](../brand.md):

- **Cards.** The three-minute video opens and closes on the title and end
  cards of the kit's [gate scene](../../app/brand/gate-scene.html), recorded
  at 1280 x 720 (`?frame=video&card=title` and `&card=end`), each with the
  test network, not-audited line and, on the end card, the repository link.
  Cut A keeps its hard open and closes on the same end card, recorded from
  the same page at the cut's 1080 x 1920.
- **Captions.** Every caption is in the kit's voice, and the captions close
  on its sign-off, "Love your agents. Gate their spending." A caption's edge takes
  the gate's colour for its moment: green for a payment that went through,
  warm for a refusal, ice for a freeze.
- **Two stingers, one second each.** Boo, the stolen key, bounces off a small
  gate as the over-budget refusal lands, and Scout, Fluff, Astro and Snap
  float, then freeze, as the caption names the 88-second freeze. Each mascot
  is drawn smaller than its file.

## The headline figure

Both cuts lead with the live demo agent's worst case: its 6.22 test ADA
wallet, as recorded on 11 December 2026, plus 30 test ADA an hour from its
vault, until you freeze it. The 88 seconds beside it is how long one fleet
freeze took to apply on preprod in an earlier run; it is a measurement, not a
promised response time.

## Where each picture comes from

- **The LG1 homepage**: its hero and its feature sections, recorded in a
  browser. The figures on those cards are examples, and the videos say so
  where they show them.
- **The README's diagrams and deployment table**: "How it works", the
  sequence of one agent's day and "Deployed on preprod", rendered from
  README.md.
- **The treasury console**: `just frontend` on main, reading preprod. Its
  header still carries the earlier working name.
- **Terminal output**: recorded output of `just try agent-3 100` (refused by
  the on-chain rules) and `just try agent-3 5` (accepted, not submitted), run
  on 12 December 2026. `just try` builds and evaluates a refill and never
  submits it. The videos replay this output with typing added, and label it
  "Recorded output, replayed"; the typing and pauses are not the commands'
  real timing.
- **The devnet suite**: the refused-attack list and final lines of a CI run of
  `CARDANO_INIT_REQUIRE_DEVNET=1 just test` on main, replayed the same way and
  labelled as a recorded CI log.
- **The explorer**: AdaStat's preprod pages for the 10 ADA refill
  (`c66321ce…`), the three purchases (`a7d8613d…`, `da367509…`,
  `e8bacf95…`), the co-signed 21 ADA refill (`86d47b79…`) and the protocol
  treasury address.

No frame shows a signing key, a mnemonic or a provider key. Every web page,
transcript, caption and overlay used was scanned for the shapes key material
takes, every 64-character hex string on screen is a public transaction, block
or script hash, and every still was checked by eye.

## Where the cuts differ from the scripts

- **The cards.** The scripts give the three-minute title card 20 seconds;
  the video holds it for 8, over the first two captions.
- **The agent in the terminal.** The scripts run `just try` on agent-1, whose
  budget is 30 ADA a day. The terminal scenes run it on agent-3, the hosted
  live demo's agent, whose budget is 30 test ADA an hour, and the captions say
  so. Agent-1 still appears in the console scenes.
- **The headline.** Both cuts add the agent-3 worst case above; Cut A's
  "30 ADA / day" beat becomes that headline.
- **No face to camera.** Cut A's face-to-camera beats are title cards, since
  the videos carry captions only.
- **The 3-minute video** adds one line from Cut B after the refusal ("5 ADA
  fits the budget: accepted. Neither command submits anything."), says
  "a budget per period" where the script says "a budget per day", and shows
  the README's sequence diagram for the paid API, since the stand-in seller
  has no screen of its own.
