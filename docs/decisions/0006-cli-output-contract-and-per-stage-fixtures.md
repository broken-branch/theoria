# 0006 — `theoria run` prints only the report and the `usage:` line on stdout; one recording per stage

Date: 2026-09-20. Source: THEO-2 (#19), M1a. Binding.

**Decision.** stdout of `theoria run` is exactly the Markdown report followed by one `usage:` line that sums every
call of the run (tokens, cost estimate, wall-clock); prompts, the plan and the tier go to stderr. `--replay` is
repeatable, one recorded-completion file per stage (`fixtures/m1-intake.json`, `fixtures/m1-scope.json`, …), not
one file per run.

**Why.** stdout pipes into a file or another tool unchanged. Per-stage fixtures stay small enough to read, and a
card that adds a stage records only that stage.

A recorded completion's `toolCalls` is a `{ tool: count }` map, replayed as that many `call.tool` events, so a
fixture stays one line per call (THEO-3, #20).

**Consequence.** A new stage ships with its own fixture and the replay test that uses it; nothing else on stdout.
