# Pitch

The business pitch for LG1 by Lovegate, which the hackathon rules ask for
alongside the code.

| File | What it is |
|------|------------|
| [`pitch.pdf`](pitch.pdf) | The pitch, 17 pages |
| [`pitch.html`](pitch.html) | Its source |
| [`one-pager.pdf`](one-pager.pdf) | The pitch on one A4 page |
| [`one-pager.html`](one-pager.html) | Its source |
| [`talk-track.md`](talk-track.md) | Spoken notes for a 20-minute call, page by page |
| [`assets/`](assets) | The cast artwork and the Space Grotesk and Inter fonts both pages embed |

Dollar figures use ADA = $0.13 (CoinGecko, 10 December 2026). Audit quotes come
from AlphaGrowth's *Cardano DeFi Ecosystem Audit*, published 18 September
2026; page numbers are PDF pages. Preprod transactions and measured costs come
from the repository [README](../README.md) and
[`deployments/preprod.json`](../deployments/preprod.json).

## Rebuild the PDFs

Both pages follow the Lovegate brand kit in [`docs/brand.md`](../docs/brand.md):
its night sky and violet-blue accent, Space Grotesk for headings and numbers,
Inter for body text, the named cast and the sign-off line. Page 2 introduces
the cast, each rule slide carries the mascot whose job is that rule, and
"How it works" shows the gate scene's three beats. The cover and header are
dark; the other pages stay light for reading and printing. `pitch/` builds on
its own, so `pitch.html` keeps its own copy of the brand tokens; keep it equal
to the brand kit.

Any Chromium or Chrome browser prints the sources to the PDFs, with no network
access needed (the fonts and the pictures come from `assets/`):

```bash
for f in pitch one-pager; do
  chromium --headless --no-pdf-header-footer \
    --print-to-pdf=pitch/$f.pdf "file://$PWD/pitch/$f.html"
done
```

Run it from the repository root. Chromium prints a variable font as Type 3
glyphs, so both fonts are kept as static weights. Inter has three, instanced
from the variable font of `@fontsource-variable/inter` 5.2.8. Space Grotesk has
two, 600 and 700, instanced with fontTools from the brand kit's variable
`app/brand/fonts/space-grotesk.woff2`. Both are under the SIL Open Font
License 1.1, in [`assets/Inter-OFL.txt`](assets/Inter-OFL.txt) and
[`assets/SpaceGrotesk-OFL.txt`](assets/SpaceGrotesk-OFL.txt). The cast pictures
are copies of `app/brand/cast/`.
