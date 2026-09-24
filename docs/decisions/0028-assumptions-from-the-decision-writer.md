# 0028 — `assumptions[]` comes from the decision writer

Date: 2026-09-21. Source: THEO-38 (#88), closing the last empty field of proposal §5's bundle. Binding.

**Decision.** The decision record carries `assumptions[]` — what the recommendation takes as given that no
claim establishes — written by the decision writer (in its structured schema, one clause in its system
prompt), `[]` by default so older rows and recordings parse. The report renders it as `## Assumptions` between
"What would change the answer" and "Risks and mitigations" (`- None` when empty), the bundle's top-level
`assumptions[]` is the record's, and the decision `llms.md` companion lists it beside its other decision-only
sections. In research mode the field stays `[]`: the research writer returns prose, and a structured field for
it is not worth a second schema.

**Why.** §5 listed the field and the export hard-coded `[]`; the decision writer is the one role whose
structured output can carry it without a new call. Assumptions are not evidence: they never enter the matrix
or a score's claims.

**Consequence.** A consumer reading `assumptions[]` on a research bundle sees nothing and should not infer
"no assumptions"; the field means something only on `theoria-decision-record`.
