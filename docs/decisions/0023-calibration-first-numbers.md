# 0023 — Calibration, brief 1: all nine steps — provisional until graded

Date: 2026-09-21. Source: `theoria calibrate`, 2026-09-20 21:35 and 2026-09-21 07:33–08:25, brief 1 of
`~/.local/share/theoria/calibration/briefs.md`. **Provisional**: the `grade` column is the maintainer's and empty; nothing in `TIERS` changes on
these numbers alone.

| Step | Researchers × rounds | Searches + fetches | Ceiling | Claims (verified) | Wall-clock | Stop | Tokens | Est. |
|---|---|---|---|---|---|---|---|---|
| 1 Quick | 1 × 1 | 15 + 10 | 150k | 16 (9) | 455 s | tool cap | 919k | $2.55 |
| 2 | 3 × 1 | 15 + 10 | 150k | 48 (28) | 383 s | spend | 740k | $2.90 |
| 3 | 3 × 2 | 15 + 10 | 150k | 41 (21) | 266 s | spend | 342k | $1.67 |
| 4 | 3 × 2 | 40 + 30 | 150k | 46 (26) | 356 s | spend | 875k | $2.92 |
| 5 Standard | 3 × 2 | 40 + 30 | 500k | 48 (22) | 352 s | spend | 829k | $2.92 |
| 6 | 4 × 2 | 40 + 30 | 500k | 60 (36) | 381 s | spend | 788k | $3.13 |
| 7 | 4 × 3 | 40 + 30 | 500k | 57 (30) | 358 s | spend | 611k | $2.62 |
| 8 | 4 × 3 | 100 + 70 | 500k | 61 (36) | 383 s | spend | 1,273k | $3.83 |
| 9 Deep | 4 × 3 | 100 + 70 | 1,500k | 103 (57) | 573 s | spend | 1,946k | $6.40 |

Tokens are in + out as the SDK reports them (the per-turn re-read of a researcher's context, cache reads
included); the estimate is the SDK's own, on a subscription that bills nothing per token.

**What the numbers say.** Two knobs moved the output. Researchers 1 → 3 tripled the claims at the same
wall-clock (step 2); the ceiling 500k → 1.5M, with Deep's tool budget already in place, nearly doubled them
again (step 9: 103 claims, 57 verified, 9½ minutes, 1.9M tokens). Rounds and the tool budget on their own
did nothing (steps 3, 4, 7, 8: 41–61 claims), and every step from 2 on stopped on `spend` — the ceiling
gate (0010 as amended) is the binding limit at every tier; the tool cap bit only at Quick. The quote-missing
share is high throughout (7/16 → 45/103): the verifier flags nearly half of what the researchers quote.

**Provisional reading, not yet applied.** Quick at 3 × 1 would give three times the evidence for the same
six minutes; Standard's second round and larger tool budget are not earning their tokens; Deep earns its
2.4× tokens with 2.1× the claims only because of the ceiling. Two more briefs and the maintainer's grades decide.

**Consequence.** No tier change until graded; briefs 2 and 3 run on the same harness when the maintainer says so.
The quote-missing rate is a finding for the researcher prompt (exact quotes, not paraphrase) — a card if the
grades agree.
