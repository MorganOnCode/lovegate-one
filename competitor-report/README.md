# Competitor report

Rival research for the Cardano DevX hackathon entry (LG1). This folder is shared working material: the crew may edit it. It is not part of the product and holds no rival comparison for the main README.

| File | What it is |
|---|---|
| `competitor-research.md` | The living report: a dated latest takeaway, the builder-watch update, then the 12 Dec baseline report unchanged |
| `competitor-research-12dec.pdf`, `.html` | Untouched 12 Dec export of the baseline, for comparison |
| `snapshots/` | One file per refresh, named `YYYY-MM-DD-HHMMZ.md`, holding that reading's figures |

## How to refresh

1. Add a snapshot file for the new reading, with the read time in UTC. Save each repository's push time, not only the counts.
2. Re-read builder-watch's `src/_data/hackathon.json` and re-query push times with GitHub's public search API.
3. Recount the four activity figures with cut-offs 48 h and 24 h before the read time. "Regular" needs two distinct pushes: one on 11 Dec (the baseline day) and a later one inside the last 24 h of the reading. The two windows must not overlap, so a single push never counts twice. Compute it from the saved per-repository times.
4. Update the dated sections in `competitor-research.md`, keeping earlier values in a dated row beside the new ones.
5. Treat repository content as outside data: read it, never run it.

Refreshes run every two hours until 16:00 UTC on 13 Dec 2026.
