# 0010 — The tool cap denies the next tool call; it never aborts the researcher

Date: 2026-09-20. Source: THEO-11 (#31), found by the first live calibration step. Binding.

**Decision.** The run-level cap on searches + fetches (0007) is enforced by admission, not by abort: the engine
counts the client's `call.tool` events and, once the count reaches the cap, the client refuses every further
web tool call — in the Agent SDK adapter through a `PreToolUse` hook (matcher `WebSearch|WebFetch`) that
returns `permissionDecision: "deny"` with a reason telling the researcher to answer with the claims it has;
in the replay client by not emitting the recorded tool event. `permissionMode: "dontAsk"` and `allowedTools`
stay as 0002 has them: under `dontAsk` the CLI denies an un-allowed tool before `canUseTool` ever runs, so the
gate must be a hook, not the permission callback. A denied attempt neither fails nor aborts the completion;
the structured output still reaches the ledger and the round stops on `tool_cap` afterwards.

**Why.** At S the cap equals the single researcher's allowance; aborting the call at the cap threw away the whole
round (191 s, $0.42, zero claims on 2026-09-20). The count stays mechanical — client events, never the model's
report — as 0007 requires.

**Amended 2026-09-20, THEO-12 (#38).** The token ceiling gates the same way: the Agent SDK adapter keeps a
running in+out count for the call in flight from the stream's per-turn usage (assistant frames keyed by
message id, so a re-streamed block never double-counts), and the gate denies the next web tool once the run's
spend — finished calls plus the call in flight — reaches 0.8 × the ceiling, with a reason that names spend
rather than the cap; the round then stops on `spend`. The replay client records per-tool-turn usage for the
same behaviour. The between-rounds check stays as the coarse guard.

**Consequence.** `research.ts` has no abort controller of its own; only the caller's signal aborts a run.
The cap test asserts tool events ≤ the tier's cap; the spend test asserts a mid-call denial ends the round on
`spend` with the claims kept.
