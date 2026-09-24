# 0024 — Clarify offers choices: intake proposes 2–4 per question, the default is one of them

Date: 2026-09-21. Source: THEO-32 (#77), closing proposal §2 screen 2 (M2 audit R7). Binding.

**Decision.** Each clarifying question intake proposes carries 2–4 short, distinct `choices` and a `default`
that is one of them (validator-side `refine` plus the field's description; a model output that breaks it is a
schema failure like any other, never repaired). The Clarify screen shows the choices as radios with the
default selected and an *Other* radio (value empty, so no proposed choice can collide with it) that reveals
the text box; an Other with an empty box stores the default. The CLI lists the choices numbered and takes a
number or free text on one line; an out-of-range number is free text. *Use defaults* is unchanged.

**Why.** §2: the user answers by clicking, not typing — the one input worth asking for should cost one click.

**Consequence.** The intake fixtures carry choices (hand-derived); every prompt asking a question now
asks for choices too.
