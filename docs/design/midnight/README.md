# Midnight layer designs

These pages are the design for LG1's private payment rail on Midnight Preview: one HTML file per screen, drawn in the brand kit's tokens and fonts ([`docs/brand.md`](../../brand.md), "The private rail"). Open any file straight from disk; it loads the fonts and the cast from `app/brand/`.

| File | Screen |
|---|---|
| `Main.html` | lovegate.one: the "Some payments are nobody's business." section, after "Every vault spend leaves a trail." |
| `Setup-1-Welcome.html` | Setup 1: welcome, and name the agent |
| `Setup-2-Midnight-wallet.html` | Setup 2: connect the Midnight wallet that owns the private vault |
| `Setup-3-Cardano-wallet.html` | Setup 3: connect the Cardano wallet that owns the public vault |
| `Setup-4-Fund.html` | Setup 4: fund the private vault with test tokens and the public vault with tADA |
| `Setup-5-Payees.html` | Setup 5: payees, each with a Midnight address and an optional Cardano address |
| `Setup-6-Limits.html` | Setup 6: private limits first, then the public ones |
| `Review-Sign.html` | Setup 7: Review and sign, the private vault first, with each wallet's signatures |
| `Dashboard.html` | Dashboard: the private vault first with Private today, then the public vault, Recent and the trail |
| `Agents.html` | Agents: a badge per vault, Midnight first, and every badge state |
| `Veil-Gate.html` | The veil gate at rest; Draw the veil plays the 640 ms veil draw (a cut under reduced motion) |
| `Logo.html` | The mark with the crescent, on the night sky and on a light tint |
| `Cast.html` | Hush and Mote, the veil token, the new moment lines and the flow |

Hush and Mote are approved as the drawn versions in [`cast/`](cast/). Nothing here is product code. The homepage's private payments section (`app/home/index.html`, `#private`) is built from `Main.html`; the app screens are built from the rest in a later change.
