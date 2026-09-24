# 0012 — Progress is an in-memory projection; Pause and Stop act at round boundaries

Date: 2026-09-20. Source: THEO-9 (#34), M2b. Binding.

**Decision.** `runBrief` reports progress — the stage entered, each sub-question's sufficiency, claims so far,
novelty per round, spend against the ceiling — through a `progress` callback on `RunDeps`; the server relays
it on the run's SSE stream and keeps the latest snapshot in memory. Nothing of it is persisted: `events` stays
the model stream (0005), and a reload rebuilds the snapshot from the run row and the stored events, omitting
what the row cannot support — for a run that never reached verification, the per-question claim count —
rather than showing an invented zero; after verification the counts come from `runs.verification` (0007). *Pause*, *Resume* and *Stop and write up* take effect only at a research-round
boundary: an in-flight researcher is never interrupted, so a Stop always keeps the current round's findings
and goes on to verify → write. The controls disappear once the stage is verify or write.

**Why.** The round is the unit the stop rules (0007) reason about; interrupting inside it would lose work the
way the old cap abort did (0010). Persisting a projection would duplicate the row and the stream.

**Consequence.** THEO-10's decision card rides the same round boundary; export (M3) reads the row, never the
projection.
