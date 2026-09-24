# 0019 — The prior-findings cache: exact fingerprint, the latest done run, verified claims only, re-verified

Date: 2026-09-21. Source: THEO-24 (#61), M5b. Binding.

**Decision.** Before the lead assigns researchers, each scoped sub-question's fingerprint — its text
lowercased with whitespace and punctuation collapsed, nothing fuzzier — is looked up among the `done` runs
in the same store; the most recent run that verified it (one run id per sub-question, never a union) lends
its `verified` claims as known claims, and a sub-question the cache makes sufficient (0007) is not
researched. A cached claim is re-verified by the tool like any other before it reaches the writer, so a dead
page drops it; the Running screen and the record say which claims came from which prior run. Quote-missing
claims are never carried forward. `scripts/eval.ts`, run by hand for a before/after comparison (CI runs it once through `eval-script.test.ts`
to keep it working; the app never does), runs every set
named in `fixtures/eval.json` through `runBrief` and prints one line per set (claims, verified/flagged/
dropped, rounds, stop reason, tool events, tokens) so an engine change can be compared before and after.

**Why.** §6: the v1 ledger idea made real on the read path, saving usage on repeat topics without trusting a
stale page; the evaluation discipline stays a script, not a driver code path.

**Consequence.** A fuzzier match (embeddings, stemming) is not planned; a new fixture set is one entry in
`fixtures/eval.json`.
