# 0021 — The tiers are Quick, Standard and Deep

Date: 2026-09-21. Source: THEO-28 (#68), the maintainer 07:30. Binding; the earlier records' S/M/L are history.

**Decision.** `TierSchema` is `quick | standard | deep` — the proposal's own words for the three budgets
(§3.2: "S quick", "M default", "L deep") — everywhere a user or a file sees a tier: the CLI's `--tier`, the Plan
screen (capitalised as labels), the calibration harness, the export bundle's `budget_tier`, the record and the
report (lower-case, the stored value), every fixture. Migration 009 rewrites existing rows; because SQLite cannot
alter a CHECK in place, the store now runs every migration with foreign keys off, rebuilds the table, and runs
`foreign_key_check` before commit.

**Why.** The maintainer did not want S/M/L as names; the proposal already had better ones.

**Consequence.** The knob values are unchanged; calibration rows carry the knobs, not the name.
