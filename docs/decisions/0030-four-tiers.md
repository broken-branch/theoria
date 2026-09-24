# 0030 — Four tiers: Quick is stripped down, the rest move up one

Date: 2026-09-21. Source: THEO-43 (#99), the maintainer 15:35 after his first GUI run. Binding; amends 0021 (the
names) and 0027 (the knobs).

**Decision.** `TierSchema` is `quick | standard | deep | exhaustive`, in that order everywhere a tier is seen.

| Tier | Researchers × rounds | Claims per researcher | Searches + fetches | Ceiling | Report |
|---|---|---|---|---|---|
| Quick | 1 × 1 | 6 | 6 + 4 | 300k | one page: five-line summary, findings as bullets with sources, open questions |
| Standard (0027's Quick) | 3 × 1 | 16 | 15 + 10 | 700k | as before |
| Deep (0027's Standard) | 4 × 2 | 16 | 40 + 30 | 1.5M | as before |
| Exhaustive (0027's Deep) | 4 × 3 | 16 | 100 + 70 | 3M | as before |

The ceilings are about 1.3× the rounds' measured cost in the calibration rows: the token gate is for the
unusual run, not the ordinary one. A run's stored `tier` is a label only: a `quick` row from before this record
keeps the label and resumes or renders with the current Quick knobs (`TIERS[row.tier]` in `run.ts` and
`progress.ts`; the audit THEO-51 corrected this sentence, which had said 0027's knobs).

**Why.** The maintainer's run on 0027's Quick cost 0.55M tokens, returned 46 claims and a long report, and its 150k
ceiling fired inside round 1 — the tier meant "quick" was a medium, and the gate was hitting every run. The
new Quick is the smallest tier that answers a narrow question on one page; the others keep the knobs 0027
measured and lose the ceilings that never fit them.

**Consequence.** The Plan screen's Quick estimate ("about 3 minutes") is unmeasured until one live Quick run;
the decision-mode observation in 0029 — that the recommendation settles at four researchers — now reads as
"at Deep". 0027's calibration table maps one row down in name.

*Amended by THEO-46 (#106), the maintainer 2026-09-21 16:45 after a Quick decision run: Quick was still far too detailed; it
needs far less research and information, the other tiers' ceilings go up, and no more tiers are measured.* The run's row showed the cause: scope wrote
eight sub-questions for one researcher with ten tool calls, every round ended on the tool cap, the card asked,
three rounds ran. So a tier now has a **sub-question cap** — Quick 3, the others 8 — held at the Plan screen
(the tree cannot grow past it, the confirm route refuses more) and again after scope (the engine slices scope
to the tier's cap; the recorded fixtures answer four, so the cap is the tier's, not the tree's). Quick is
1 × 1, **4 claims, 4 + 2 tools**, 300k, **never asks the budget fork** (its first stop writes up with gaps), and
its report is short: research ≤ 250 words; decision mode renders only the recommendation, rationale, what
would change, two risks and open questions (the bundle keeps the whole record). Ceilings, unmeasured on
the maintainer's word: Standard 1.2M, Deep 2.5M, Exhaustive 5M. The Plan screen says Quick is "about 4 minutes",
from that run's one-round timings.
