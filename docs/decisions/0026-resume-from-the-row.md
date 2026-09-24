# 0026 — An interrupted run resumes from its last persisted stage

Date: 2026-09-21. Source: THEO-34 (#80), closing proposal §4's "crash-resume". Binding.

**Decision.** `resumeRun(runId, deps)` continues a `running` row on the same id: with `verification`
stored → write (the stored claims are rebuilt into the verifier's shape, nothing re-verified); with `scope`
→ research again from the scope (the ledger is not persisted, 0007), verify, write; with `plan` → scope
onwards; with no plan → the run was parked at Clarify and is marked `failed` with a message (409 at the
server). No new column: every stage is told from the row as it is. The orphan set is fixed at server
start — a row that turns `running` during this server's life is its own execution and is never listed — and
the New run screen lists the orphans with *Resume* and *Discard*; the CLI has `theoria resume <id>` and
`theoria runs` (newest first).

**Why.** §4: a 30-minute run must survive its process; the row already held every stage's output except the
in-flight ledger, so the smallest resume is to redo only the stage that was in flight.

**Consequence.** Usage and events continue on the same row; a resumed run's `calls` include both attempts.
