# 0007 — What the ledger computes: sufficiency, independence, contradiction, novelty, escalation

Date: 2026-09-20. Source: THEO-3 (#20), M1b. Binding.

**Decision.** A claim carries two booleans from the researcher, `load_bearing` and `primary`, because §3's rule —
every load-bearing claim has ≥2 independent sources or 1 primary — cannot be computed from the ledger otherwise,
and a confidence threshold standing in for "primary" would let a scalar decide. Independent
sources are distinct hostnames (`www.` stripped) carrying the same normalised claim text. Contradictions come from
the lead's `contradicted` list, judged over the ledger lines it is shown; a contradiction inside an already
sufficient sub-question is the verifier's to surface, not the loop's. Novelty is `newClaims / claimsReturned` over
the round's totals including its escalation call; an empty round has novelty 0 and stops the run. Escalation
(one call at `effort: max`) is skipped once a budget stop (`tool_cap`, `spend`) has fired, and an escalated
sub-question counts as settled whatever it returns: never more research.

**Caps.** The mechanical guard is the run-level cap on tool events (searches + fetches from the tier), counted
from the SDK's events. Per-researcher limits, `floor(tier total / (P × R))` min 1, are advisory text in the prompt.

**Why.** Every stop and every cap is computed from the ledger or the event stream, never from a model's own
report of what it did — v1's runaway was advisory limits.

**Consequence.** THEO-5's calibration steps these knobs; nothing else changes them at run time, with one
exception: the user's "spend one more round" on the decision card (0013) raises the round, token and tool
allowances by one round's worth, once. The ledger itself
is not persisted — `research` is a JSON column on `runs` (per 0005) and the verifier runs in-process on the
ledger — but since THEO-10 (#36) the verified and dropped claims, each with its verifier badge, are stored on
`runs.verification`, and the Review screen and the export (M3) read that shape.
