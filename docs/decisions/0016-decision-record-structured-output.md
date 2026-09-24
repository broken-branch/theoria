# 0016 — The decision record is structured output; the matrix cites verified claims only

Date: 2026-09-21. Source: THEO-19 (#51), M4a. Binding.

**Decision.** In decision mode the writer returns `DecisionRecordSchema` (`packages/core`), not prose: frame
(decision sentence, reversibility, constraints), options including *do nothing* (asked for in the schema's
description and the prompt, not enforced by a refinement, because a refinement never reaches the JSON schema
the model is handed), the confirmed criteria copied word for word from the plan — never echoed by the model,
so a reweight at Clarify is what the record carries — an evidence matrix held as per-option `scores` (one
per criterion, each with the `c<n>` claim ids of 0014 it rests on), recommendation, numeric confidence, a
three-sentence rationale, *what would change the answer*, risks with mitigations, open questions. A cell that
cites a non-verified id is stripped mechanically (0010's spirit: the run survives a model slip); a cell naming
a criterion outside the confirmed list is dropped, and a confirmed criterion an option does not score renders as
`—` (M4 audit D2). The report's Markdown, the Review screen and the
`theoria-decision-record` bundle are rendered from the record by code. Criteria are confirmed on the Clarify
screen in decision mode (rename, reweight, remove, add); `theoria calibrate --mode decision` runs the same
harness on decision briefs. Research mode is untouched.

**Why.** One zod schema per structured output (AGENTS.md); an evidence matrix is only worth having if every
cell is a verified citation the export can carry.

**Consequence.** THEO-20 adds the premortem critic's objections and answers to the record and the two
remaining §3.3 cards through `decide`.
