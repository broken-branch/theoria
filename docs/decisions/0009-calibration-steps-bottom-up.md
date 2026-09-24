# 0009 — Calibration steps bottom-up: S, then one knob per step to M, then the same order to L

Date: 2026-09-20. Source: THEO-5 (#22), M1d. Binding.

**Decision.** `theoria calibrate --briefs <md> --out <dir>` runs every brief (one `## ` heading each) through nine
steps: the S knobs, then one knob per step in the fixed order researchers → rounds → searches+fetches →
token ceiling up to the M value, then the same order up to L. Searches and fetches move together: their sum
is the one tool-call cap (0007). Each step writes a row to `<out>/calibration.jsonl` — brief, the five knob
values, tokens in/out, cost estimate, wall-clock, stop reason, verifier counts, the report's path relative
to `<out>`, and an empty `grade` — and the report beside it. `--resume` skips a row whose brief and knobs are
already present, reading only those columns, so a hand-filled grade of any type never breaks a resume. A live
run needs `THEORIA_LIVE_MODEL=1`; `--replay <dir>` reloads the recorded completions for every step.

**Why.** The owner's rule (§3.2, §8): smallest setting first, one knob at a time, stop at the plateau; the grade
is a human's, so the harness records and never judges.

**Consequence.** The tier table in `packages/engine/src/tiers.ts` stays the placeholder until a graded
calibration sets it; a decision record then replaces the placeholders and names the plateau.
