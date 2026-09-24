# 0027 — The tier knobs, set from three briefs' calibration — provisional until graded

Date: 2026-09-21. Source: `theoria calibrate` on the subscription, 27 steps over three real briefs
(2026-09-20 21:35 → 2026-09-21 11:26; rows in `~/.local/share/theoria/calibration/2026-09-20/`; 0023
holds brief 1 alone). The `grade` column is still the maintainer's; the knobs below are the plateau in claims and
are applied by THEO-37 (#86) as the tier table until a grade says otherwise. Because Standard and Deep now
share four researchers, the harness skips a notch whose knobs already match: eight steps per brief, not nine.

**What three briefs agree on.** Claims scale with researchers and nothing else below the 1.5M ceiling:
1 researcher → 16 claims, 3 → 48, 4 → 64, on every brief, whatever the rounds, the tool budget or the
ceiling (each researcher returns its schema's 16 at most). Every step past the first stopped on `spend`,
because one round of three or four researchers costs 0.5–0.9M tokens as the SDK counts them (each tool
turn re-reads the researcher's context; cache reads included) — so below a 1.5M ceiling a second round
never runs, and "rounds" and the tool budget are dead knobs there. At 1.5M with 4 × 3 and 100 + 70, a
second round runs and the count roughly doubles: 103, 120, 122 claims (57, 77, 83 verified) in 9.5–10.7
minutes for 1.8–2.2M tokens. Wall-clock is flat across the lower steps (5–8 minutes) because researchers
run in parallel; Quick at 1 × 1 is no faster than 3 × 1.

**Decision (provisional; superseded for the shipping tiers by 0030 — the table below is the measurement, not
the current knobs).**

| Tier | Researchers × rounds | Searches + fetches | Ceiling | Measured (3 briefs) |
|---|---|---|---|---|
| Quick | 3 × 1 | 15 + 10 | 150k | 48 claims (27–32 verified), 6–7 min, 0.5–0.7M tokens |
| Standard | 4 × 2 | 40 + 30 | 500k | 60–64 claims (33–40 verified), 6–8 min, 0.8–0.9M tokens |
| Deep | 4 × 3 | 100 + 70 | 1.5M | 103–122 claims (57–83 verified), 9.5–10.7 min, 1.8–2.2M tokens |

The variance accepted is the spread in the last column. The Plan screen's times read 6, 7 and 10 minutes.
Deep is the only tier where a second round runs; Standard's second round is a maximum the ceiling never
lets it reach today, kept so a cheaper researcher round could use it.

**Why.** The owner's rule: smallest first, one knob at a time, stop where the output stops improving. It
stopped at the third researcher for Quick, the fourth for Standard, and the ceiling for Deep.

**Consequence.** The ceiling counts tokens as the SDK reports them, cache reads included; if the
subscription's own accounting proves to weigh cache reads less, the ceilings can rise and rounds come alive
below Deep — a measurement, not a guess, decides that. The verified share (0.55–0.68) was measured before
THEO-31's normalisation landed; the next calibration says what it bought.
