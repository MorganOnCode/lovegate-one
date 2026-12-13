# The Lovegate brand kit

LG1 by Lovegate rests on one idea: **we love our agents, so we gate them**, the way a parent gives a teenager pocket money with rules. This page is the one source for how LG1 looks, sounds and moves on every surface: lovegate.one, the LG1 app, the pitch and the video. When a surface disagrees with this page, the page wins, or the page changes first.

The kit is three files and two folders in [`app/brand/`](../app/brand/):

| File | What it holds |
|---|---|
| [`lovegate.css`](../app/brand/lovegate.css) | Colour, type, shape and motion tokens, the night-sky ground, the mascot size caps, Keeper's cover, the gate drawing and the four motion classes. Every name starts with `lg-`. |
| [`gate-scene.html`](../app/brand/gate-scene.html) and [`gate-scene.js`](../app/brand/gate-scene.js) | The gate scene: Orbit pays through the gate, an over-budget payment bounces back, a stolen key bounces off, and one freeze stops the fleet. It runs from disk with no build step. |
| `cast/` | The ten mascot files. |
| `fonts/` | Space Grotesk and Inter, self-hosted. Both are under the SIL Open Font License 1.1; the upstream licence and copyright notice sit beside each font as `space-grotesk-OFL.txt` and `inter-OFL.txt`, and travel with any copy of the fonts. |

The pitch builds on its own, so `pitch/` keeps its own copy of the tokens. Keep that copy equal to this page.

## Name and sign-off

- The product is **LG1**. The theme and the business are **Lovegate**. Together: **LG1 by Lovegate**. The site is lovegate.one.
- Never use these names: devex-hackathon, Leash, Guarded, Agentic Dynamics. Never invent another.
- Every surface closes on one line: **Love your agents. Gate their spending.** It goes on the homepage sign-off, the pitch's last slide, the video's end card and the README.

## The cast

Every character has one job, and each job is one rule LG1 enforces. A person who remembers a mascot also remembers the rule. The cast goes by name on public pages.

The gate stands for the vault rules. The chain checks every payment from an agent's vault; the agent's small float, its pocket money, is outside the gate and the agent spends it freely. So a stolen key can still spend the float, even off the list and after a freeze, up to the loss limit in [`spec/agent-vault.md`](../spec/agent-vault.md). Say "vault payments" wherever the gate refuses something, and never promise that nothing at all can leave.

| Name | File | Job | The rule it stands for |
|---|---|---|---|
| Orbit | `hero.png` | The agent. Holds the key and spends inside its budget. | An agent's key pays alone only inside its budget per period, before its expiry. |
| Keeper | `capsule.png` | The guardian, still being built. Will only pause, never spend. | A guardian key that can freeze the fleet and do nothing else (planned; today the owner freezes). |
| Nest | `planet.png` | The cold treasury. Stays offline. | The treasury key never sits with the agent. |
| Dash | `rocket.png` | The drip. Carries vested funds from Nest to the vault. | A vesting lock releases funds on a schedule, and only into the vault. |
| Pinch | `crab.png` | A payee on the list. Gets paid. | The vault pays only addresses on the allow-list. |
| Boo | `ghost.png` | A stolen key. Its vault payments bounce off the gate for anyone off the list. | A stolen agent key still cannot make the vault pay an address off the list or past the budget. It can spend the float. |
| Scout | `scout.png` | A fleet agent with its own key and budget. | Each agent in a fleet has its own limits. |
| Fluff | `fluff.png` | A fleet agent with its own key and budget. | Each agent in a fleet has its own limits. |
| Astro | `astro.png` | A fleet agent with its own key and budget. | Each agent in a fleet has its own limits. |
| Snap | `camera.png` | A fleet agent. One freeze stops all four vaults paying. | One fleet freeze stops every agent's vault payments at once. Floats are not frozen. |

Keeper's freeze-only guardian key is still being built. Until it lands, a public page says that you, the owner, freeze the fleet, and does not claim Keeper can do it yet. The gate scene's pill says "One freeze stops every agent" for that reason.

### Using the mascots

- **Never draw a mascot wider than its file.** The files are small and blur when enlarged: `hero.png` is 430 x 265 px and every other file is under 200 px wide. The `lg-mascot` classes (`orbit`, `keeper`, `nest`, `dash`, `pinch`, `boo`, `scout`, `fluff`, `astro`, `snap`) cap each one at its file's width. In video, keep them small on screen for the same reason.
- **Cover Keeper's chest mark.** `capsule.png` has a stray "M" on Keeper's chest from its source image. Above about 120 px it is readable, so wrap Keeper in `<span class="lg-keeper">`, which puts a small heart over it. The cover tracks the mark at any size, so it is safe to use at every size.
- **Each mascot floats out of step.** Give each `lg-float` its own negative `animation-delay` (for example -2 s, -3 s, -5 s) so no two move together.
- Give a decorative mascot `alt=""`. When the mascot carries meaning, its alt text names it and its job: "Orbit, the agent with the key".

## The voice

A warm parent with firm rules. LG1 is kind to the person and exact about money.

1. **Yes takes five words or fewer.** "Paid." "Session live." "Approved." "Back to work."
2. **Every no names the rule and the number.** Say which limit stopped it and its value: "400 tADA is over Orbit's 100 a day".
3. **"You" is the owner, and the agent goes by name.** "Only you can raise the budget." "Orbit sent Pinch 12 tADA." Never "the user" or "the agent" when the name is known.
4. **No exclamation marks, and no jokes next to an amount.** Warmth goes in the words around the number, never in the number's sentence.
5. **Only the names above.** LG1 by Lovegate, and the cast by name.

### The moment lines

These are the lines for the four moments every surface shows. Use them word for word; change an amount or a name only to match what happened.

| Moment | LG1 says | Never |
|---|---|---|
| Paid | Paid. Orbit sent Pinch 12 tADA. 88 tADA left today. | Transaction successful! |
| Over budget | Not this one. 400 tADA is over Orbit's 100 a day, so the chain said no. | Error: validator failed |
| Stolen key | Nice try. That address isn't on Orbit's list, so the chain said no. | Your funds are 100% safe |
| Freeze | Everyone's paused. No agent spends until you unfreeze. | Emergency shutdown |

The gate scene also says these, in the same voice:

| Moment | LG1 says |
|---|---|
| Idle | Orbit has a key, a 100 tADA budget a day and two payees. |
| A payment while frozen | Everyone's paused. No agent spends until you unfreeze. |
| Unfreeze | Back to work. Orbit can spend again, inside its budget. |
| Over what is left today | Not this one. 12 tADA is over the 4 tADA Orbit has left today, so the chain said no. |

Refusal wording must stay true to what the chain refused. An over-budget payment is a hard no: your co-sign is needed above the vault's co-sign amount, but it never lifts the budget per period, so never promise an approval past it. If the app cannot tell which rule refused a payment, it says what it knows and does not guess.

## The look

The tokens come from the LG1 prototype design.

| Role | Token | Value |
|---|---|---|
| Night sky (page ground) | `--lg-sky` | `#120F26`, with the tiled starfield of `.lg-sky` |
| Panel | `--lg-panel` | `#1C1838` |
| Raised panel | `--lg-raised` | `#272248` |
| Border | `--lg-edge` | `#3A3466` |
| Deep panel | `--lg-deep` | `#0B0918` |
| Text, muted, faint | `--lg-text`, `--lg-text-2`, `--lg-text-3` | `#F3F1FF`, `#BDB8DE`, `#A29DC8` |
| Dark text on tints | `--lg-ink` | `#151226` |
| Button blue | `--lg-blue` | `#2447F9` |
| Selected, progress and the gate | `--lg-sel` | `#8FA8FF` |
| Links | `--lg-link` | `#9DB2FF` |
| Success | `--lg-ok` | `#5FD6BD` |
| The heart | `--lg-heart` | `#E8507F` |
| A refusal (the gate turns warm) | `--lg-warm` | `#FFB37A` |
| A freeze (the gate turns cold) | `--lg-ice` | `#BFE3FF` |
| Pill tints | `--lg-tint-blue`, `-sun`, `-mint`, `-rose`, `-peach`, `-lilac` | `#DCE6FF` `#FFE9B8` `#CFEFE8` `#FFDDE6` `#FFE0CC` `#E9E0FF` |
| Sealed: the private rail's veil (see [The private rail](#the-private-rail-midnight)) | `--lg-veil` | `#B7A6FF` |
| Headings and numbers | `--lg-font-head` | Space Grotesk |
| Body | `--lg-font-body` | Inter |
| Pills and buttons | `--lg-radius-pill` | 999 px |
| Cards | `--lg-radius-card` | 24 px (16 to 32 px is in range) |

### The gate

The gate is the heart-lock mark from the app's logo (`app/web/brand.tsx`), drawn large: an arch, a sill and a heart, on the mark's own 32-unit grid. Draw it with `.lg-gate`, `.lg-gate-arch` and `.lg-gate-heart`; [`gate-scene.html`](../app/brand/gate-scene.html) has the markup to copy. The arch is `--lg-sel` at rest, `--lg-ok` as a payment passes, `--lg-warm` when it refuses and `--lg-ice` while frozen. The heart stays `--lg-heart`.

## Motion: the soft gate

One spring curve and three beats. Everything that moves uses them.

| Token | Value |
|---|---|
| `--lg-spring` | `cubic-bezier(.34, 1.56, .64, 1)` |
| `--lg-beat-1` | 160 ms (small feedback: a press, a hover) |
| `--lg-beat-2` | 320 ms (a pass, a trail row arriving) |
| `--lg-beat-3` | 640 ms (a freeze, a coin's flight) |

| Class | Length | What happens | Where it goes |
|---|---|---|---|
| `lg-float` | 9 s loop | Rises 12 px and tilts ±3°, ease-in-out, forever. Desync with negative delays. | Each idle mascot |
| `lg-pass` | 320 ms | A hop through the gate with the spring; the heart pulses once. In the scene, the coin flies to the gate and on to the payee at beat 3, and only the hop through is 320 ms. | The thing that passed, or the gate (`.lg-gate.lg-pass` pulses the heart only) |
| `lg-bounce` | 480 ms | A nudge forward 8 px, then a spring back 24 px. | The refused thing, or the gate (`.lg-gate.lg-bounce` makes the heart flinch only) |
| `lg-freeze` | 640 ms | Eases to still: the float's lift and tilt ease to zero and the colours cool, both over 640 ms. Unfreezing eases back. | The container that holds the fleet, which also carries `lg-freeze-ready` |

Under `prefers-reduced-motion: reduce`, every loop and beat is off and each change is a cut: the same end state, the same words, no movement. The gate scene's script follows the same setting, and its autoplay still waits between moments so each caption can be read.

While a beat plays, the scene's buttons are disabled, so a press is never silently dropped.

## The gate scene

[`app/brand/gate-scene.html`](../app/brand/gate-scene.html) is the scene every surface reuses. Open it straight from disk, or serve the `app/brand/` folder with any static server. Its four buttons are Pay Pinch 12 tADA, Pay Pinch 400 tADA, A stolen key pays a stranger, and Freeze the fleet. Below the scene it shows the trail, the cast and the sign-off.

| Address | What it shows | For |
|---|---|---|
| `gate-scene.html` | The whole page | Reviewing the kit |
| `gate-scene.html?embed=1` | The stage, pills and buttons only | The homepage, in a frame |
| `gate-scene.html?frame=video` | A full-window 16:9 frame with a burned-in caption | Recording video at 1280 x 720 |
| `gate-scene.html?frame=video&card=title` and `&card=end` | The title and end cards over the scene | The video's first and last frames |
| `...&play=pass,bounce,boo,freeze` | Plays those beats once, in order, after load | Recording the beats without clicks |

A page on the same origin that frames the scene can call `frame.contentWindow.LovegateScene.run("pass")` (or `"bounce"`, `"boo"`, `"freeze"`). The lines it says are the ones in the voice tables above; change both together.

The pills in the scene (100 tADA a day, 7 days, 2 payees) are a sample session, not a promise. A surface that shows a real vault shows its real numbers. The scene shows vault payments only: its page and embed say so under the pills, and the video frame says so beside the name in its corner.

## The private rail (Midnight)

Setup is Midnight first: the owner connects a Midnight wallet, then a Cardano wallet, and each agent gets a private vault on Midnight Preview and a public vault on Cardano preprod, both test networks. The private vault comes first on every screen that shows both. A zero-knowledge proof checks the limit per payment, the daily cap and the payee list, so the chain never sees the amount, the payee or the balance. A sponsor pool pays each fee in DUST, so the agent holds no NIGHT and no DUST. The two budgets are separate: no bridge joins the chains. This section covers how that rail looks, sounds and moves. Every screen of the design sits in [`docs/design/midnight/`](design/midnight/).

### Two new characters

Each has one job, like the rest of the cast. Both are approved as these drawn versions, and they join the cast table above when the private rail ships.

| Name | File | Job | The rule it stands for |
|---|---|---|---|
| Hush | [`hush.svg`](design/midnight/cast/hush.svg) | The veil. A moon-moth that carries each private payment's sealed receipt to you. | On Midnight the amount and the payee stay hidden, and the limits are proven. |
| Mote | [`mote.svg`](design/midnight/cast/mote.svg) | The fee sprite. Brings the pool's DUST to pay each private fee. | The agent holds no NIGHT and no DUST; the sponsor pool pays the fee. |

Both are drawn as vector files, so they stay sharp at any size, and the rule "never draw a mascot wider than its file" does not cap them. They move with `lg-float` like the rest of the cast.

### The veil

- **One new colour.** `--lg-veil` (`#B7A6FF`) marks the private rail and nothing else: the veil inside the gate, the gate's arch while a private payment passes, the word "sealed" on a private value, the logo's crescent, the setup step and borders that belong to the private rail, and the outline of a Midnight badge that is not set up. Pills and tiles behind a private value use `--lg-tint-lilac` with dark ink. Everything else keeps the tokens above. The token is added to `app/brand/lovegate.css` with the app build that first draws it.
- **The veil gate.** The gate's arch is `--lg-sel` at rest and `--lg-veil` while a private payment passes. A frosted veil in `--lg-veil` hangs inside the arch, so the agent behind it shows only as a glow. The heart stays `--lg-heart`.
- **The veil draw.** The veil draws down from the top of the arch over `--lg-beat-3` (640 ms) on `--lg-spring`, once per payment or press, never on arrival and never in a loop. Under `prefers-reduced-motion: reduce` it is a cut: the same end state and the same words, no movement.
- **The logo.** Where private payments are on, a crescent in `--lg-veil` sits at the top right of the mark's arch. At 16 px the crescent is left off so the heart stays readable.
- **Rail badges.** Each agent shows a badge per rail: Cardano on `--lg-tint-blue`, Midnight on `--lg-tint-lilac` with a lock. A Midnight rail that is not set up is a dashed `--lg-veil` outline; one paused is on `--lg-ice`; one that is off because its connection settings are blank says so on `--lg-tint-peach`.

### The private moment lines

Use them word for word; change an amount or a name only to match what happened. Private amounts carry no unit until the test token's name is fixed.

| Moment | LG1 says | Never |
|---|---|---|
| Paid privately | Paid privately. Orbit sent Pinch 40. 210 left today. Only you can see this. | Your payment is anonymous |
| Over the private limit | Not this one. 150 is over Orbit's 100 a payment, so Orbit never sent it. | Proof failed |
| The fee | Fee covered by the pool. | Free transaction |
| Guardian finds a gap | A private payment is missing its receipt. | Suspicious activity detected |

An over-limit private payment stops before any proof is made or any fee is paid, so the line says Orbit never sent it, not that the chain said no. The words "Only you can see this" are true only of the owner's LG1: the payee also knows it was paid, so never say that nobody else knows.

