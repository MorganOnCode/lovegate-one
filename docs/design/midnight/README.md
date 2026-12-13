# Midnight layer designs

These pages are the design for LG1's private payment rail on Midnight Preview: one HTML file per screen, drawn in the brand kit's tokens and fonts ([`docs/brand.md`](../../brand.md), "The private rail"). Open any file straight from disk; it loads the fonts and the cast from `app/brand/`.

| File | Screen |
|---|---|
| `Main.html` | lovegate.one: the "Some payments are nobody's business." section, after "Every vault spend leaves a trail." |
| `Wizard-Private.html` | Setup: the new "Pay privately too?" step, after "Set the limits" |
| `Review-Sign.html` | Setup: Review and sign, listing both vaults and their signatures |
| `Dashboard.html` | Dashboard: the Private today tile, private rows in Recent and the trail |
| `Agents.html` | Agents: a badge per rail, and every badge state |
| `Veil-Gate.html` | The veil gate at rest; Draw the veil plays the 640 ms veil draw (a cut under reduced motion) |
| `Logo.html` | The mark with the crescent, on the night sky and on a light tint |
| `Cast.html` | Hush and Mote, the veil token, the new moment lines and the flow |

Hush and Mote are approved as the drawn versions in [`cast/`](cast/), which the pages draw inline. Nothing here is product code: the app and the homepage are built from these pages in a later change.
