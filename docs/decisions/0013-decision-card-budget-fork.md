# 0013 — The decision card: one budget fork in research mode, content-derived, at the round boundary

Date: 2026-09-20. Source: THEO-10 (#36), M2c. Binding.

**Decision.** The engine asks the user exactly one thing in research mode — §3.3's budget fork: a stop on
`spend`, `rounds` or `tool_cap` while a sub-question another round could still probe (not sufficient, not
escalated) is open. It asks through `RunDeps.decide(fork)` at the round boundary; the server shows a modal in
v1's `DecisionCard` shape (plain question, 2–4 options, recommendation first, strength, why), the CLI answers
`headlessAnswer` — write up at the budget fork, the first listed source at a contradiction card, the recommended
option at a stakes card (0017) — and a user who already pressed *Stop and write up* is not asked the budget
fork (the other cards are still asked). The card is content-derived:
*spend one more round (~N tokens)* comes first with strength `HIGH` when an open sub-question has zero
claims, otherwise *write up with gaps* comes first with `LOW`; the `why` counts the open questions' claims.
One accepted extra round extends the token and tool allowance mechanically, once; the lead still cannot raise
either cap and the fork is not offered again. The Review screen renders the report and reads the claims with
their badges from `runs.verification` (0007 as amended), the sources, the open questions, the stop reason,
usage and wall-clock.

**Why.** §2: two touchpoints after the brief — confirm the plan, and rarely a decision card — and §3.3's first
fork is the only one M1's engine can pose; the contradiction and stakes forks arrive with M4.

**Consequence.** The Review's Markdown renderer is text-only (headings, paragraphs, unordered lists): M3
brings one small renderer for the rest and the PDF. M4 adds §3.3's two other triggers through the same
`decide` seam.

*Amended by THEO-44 (#101), the maintainer 2026-09-21 15:35: "it ran through the token gate twice so it just stopped
doing the research completely — need a second prompt after the second limit break and let the user just let it
go until finished, with an are-you-sure confirmation warning."* The fork now fires on every budget break while a
sub-question is open, not only the first; from the second on the card says the budget was reached again. It has
a third option, never recommended: **Run until finished** — no token or tool cap and a round limit of twelve as
the sanity stop; research then ends on `sufficient`, `novelty`, that limit or the user's Stop, and the Running
screen's spend line reads "no limit". In the GUI that option opens an are-you-sure in the card's own place
(Yes / Back) before it answers; its copy says the twelve-round stop outright (THEO-52, #117: the audit found
"no token or round limit" contradicting the cap). The CLI's and the calibration's headless answer never picks it.
