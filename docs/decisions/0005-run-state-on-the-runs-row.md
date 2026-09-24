# 0005 — A run's plan and scope are state on the `runs` row; `events` is the model stream only

Date: 2026-09-20. Source: THEO-2 (#19), M1a. Binding.

**Decision.** The settled plan (answers, question tree, tier, decision criteria) and the scoped brief are JSON
columns on `runs` (migration 002, `RunStore.setPlan`), not rows in `events`. `events` holds `ModelEvent`s only and
`listEvents` validates every payload against `ModelEventSchema`. A run is created with the requested tier or `M`
before intake — `calls` rows reference it — and `setPlan` replaces the tier with the settled one; `tier` stays
`NOT NULL`.

**Why.** The GUI (M2) and the export (M3) read a run's plan as state, not by replaying a stream, and the event
schema stays the model's.

**Consequence.** New run-level state is a column and a migration, never a new event type.
