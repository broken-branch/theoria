# 0017 — The premortem critic runs on the written record; the contradiction and stakes cards; no unattended spend

Date: 2026-09-21. Source: THEO-20 (#52), M4b. Binding.

**Decision.** In decision mode on M and L, one fresh-context `critic` call reads the written record — after
WRITE and after the contradiction card, so contradictions are settled before it objects — and returns
objections as structured output; the lead answers each in one call, with claim ids held to the same
verified-and-not-set-aside set as the matrix cells, and may change the pick but never the rationale or the
confidence. A changed pick sets `recommended_by: lead` and keeps the writer's under `writer_recommendation`;
the report never attributes a lead's or the user's pick to the writer. On S the critic is skipped and the
confidence is lowered by 0.1, stated in the record. §3.3's trigger 2 fires when a claim the recommended
option rests on is in the union over rounds of the lead's contradicted lists: the card offers the sources by
page URL (the primary recommended when there is one, always among the offered) or one targeted probe (one
`effort: max` researcher call, above the cap — the one spend only a user may approve); trusting a source sets
the sub-question's other verified claims aside through `claim_notes`, never deleting them. Trigger 3 fires
when the record's confidence is under 0.6 and the run's `stakes` is `high` (a New-run checkbox in decision
mode, migration 008): the card presents the recommendation and its closest rival by weighted score, and the
user's pick becomes the recommendation with `recommended_by: user`. A headless caller (CLI, calibrate)
trusts the first listed source and never probes; an answer that is not one of the card's options is a system
error in the engine and a 400 at the server. The decision bundle carries `objections`,
`confidence_lowered_by`, `recommended_by`, `writer_recommendation` and fills `contradictions`.

**Why.** §3.4: adversarial critique helps detection on complex decisions and hurts generation, so the critic
objects and never writes; §3.2 makes every allowance a hard cap that only a user's approval extends.

**Consequence.** M5's codex critic leg replaces the critic's `ModelClient` through the per-role override and
nothing else. Decision-mode calibration is the maintainer's, on the same harness.
