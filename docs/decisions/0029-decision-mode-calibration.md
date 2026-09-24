# 0029 — Decision mode keeps the research tiers' knobs

Date: 2026-09-21. Source: `theoria calibrate --mode decision` on the subscription, 18 steps over two real
decision briefs (2026-09-21 11:28 → 15:05; rows in
`~/.local/share/theoria/calibration/decision-2026-09-21/`). The run started before THEO-37 applied 0027,
so it walked the older nine-step ladder from 1 × 1. The `grade` column is still the maintainer's. Binding for the
knobs; the findings on the critic and the recommendation are observations, not rules.

**What the two briefs agree on.** Decision mode scales exactly as research mode: claims are 16 per
researcher per round (1 → 16, 3 → 46–48, 4 → 56–64) and nothing else moves them below the 1.5M ceiling,
where a second round runs and the count roughly doubles (126 claims, 82 verified, 13.1 minutes, 2.1M tokens
on brief 2). Brief 1 at 1.5M is the first `sufficient` stop any calibration has produced: the lead closed
every sub-question after two rounds at 70 claims, 7.6 minutes and 0.72M tokens — Deep does not always spend
its ceiling. One row (4 × 3 at 500k, brief 1) got a second round in under the ceiling and took 10.6 minutes:
at 500k a second round is possible but not reliable, which is the variance Standard accepts. Wall-clock is
4.2–6.1 minutes for every one-round step, the same band as research mode: the structured record costs no
visible time over the prose report. Tokens 0.26–0.89M below Deep, cost estimates $1.3–3.6 per run.

**The verified share did not move.** 0.58–0.73 at 3 × 1 and up (0.62–0.70 for most rows), on a run that
started two hours after THEO-31's normalisation landed, against 0027's 0.55–0.68 before it: inside the
spread. Normalisation was not the cause of the flagged third; THEO-39 keeps the flagged pair and the page's
nearest text for one run so someone can read why.

**The critic never ran.** The harness fixes `tier: "quick"` for every step (`calibrate.ts`), so every record
says "lowered by 0.1: the critic is skipped" and carries no objections. What the critic changes on Standard
and Deep is unmeasured by this run; measuring it needs the harness to pass the tier the knobs belong to. Done
by THEO-52 (#117): a step whose knobs equal a named tier's carries that tier (and its row records it);
intermediate steps stay `quick` with explicit knobs. No calibration has been re-run on it.

**The recommendation settles at four researchers.** On both briefs the pick changed across the small steps
(brief 1 from 3 × 2 / 40 + 30 / 500k on, brief 2 from 4 × 2 on) and then held
through Deep. Confidence sat at 0.45–0.6 on every step and did not rise with evidence. Two briefs, ungraded:
an observation for the Plan screen's copy, not a knob.

**Decision.** The tier knobs — 0027's when this was written, 0030's since — apply unchanged to decision mode: the claim plateau is the same, and the
step where the recommendation stabilises is Standard's knob set already. No per-mode knobs.

**Consequence.** Quick in decision mode is a scan, not a decision to act on: on both briefs its pick differed
from Standard's. Whether the Plan screen says so is a product-copy question for the maintainer, after grading.
