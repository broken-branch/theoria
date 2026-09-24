# 0002 — `ModelClient` is the one provider seam; the Agent SDK adapter behind it

Date: 2026-09-20. Source: THEO-1 (#14), M0. Binding.

**Decision.** Every model call goes through `ModelClient.complete({ role, system, prompt, schema?, tools?,
effort, signal })` → `{ output, usage: { inputTokens, outputTokens, costUsdEstimate }, elapsedMs }` plus an event
stream (`packages/providers/src/model-client.ts`). `AgentSdkClient` implements it on
`@anthropic-ai/claude-agent-sdk` with model `claude-opus-5` for every role, `permissionMode: 'dontAsk'`,
`settingSources: []`, `persistSession: false`; `tools` and `allowedTools` are exactly what the call asks for, so
`WebSearch`/`WebFetch` are off unless requested. `schema` becomes the SDK's structured output and the result is
validated by the same zod schema. Inactivity, hard ceiling and the caller's signal abort through one controller
(`ModelCallAbortedError`, reason `inactivity | ceiling | caller`).

**Logging by subscription.** The run store subscribes to the client's events; `call.finished` writes the `calls`
row (role, tokens, cost estimate, wall-clock). No logging code lives in an adapter, so the replay fake and the real
adapter obey the same rule.

**Test seam.** `spawnClaudeCodeProcess` (the SDK's own hook) is the only seam in the adapter: tests observe the
child's argv and environment through it and never call a model. `ReplayModelClient` answers from recorded
completions (`fixtures/*.json`); `theoria run --replay <fixture>` runs the CLI on a recording and is the
golden-run mechanism later milestones use.

**Why.** One seam keeps every test off the network and makes a second provider (the M5 codex critic) an adapter,
not a fork. Isolation options stop the SDK from reading the caller's CLAUDE.md, hooks or MCP servers.

**Consequence.** A new role is a new `role` string and a system prompt, not a new client. Anything that needs the
model's argv or environment in a test goes through the spawner hook.
Amended by THEO-70 (#152, 2026-09-23): the default model is `claude-opus-5-5` for Claude and `gpt-6-luna` for codex; gemini is unchanged.
Amended by THEO-75 (#163, 2026-09-23): a model-chosen `WebFetch` is denied by a `PreToolUse` hook unless its URL passes the shared DNS-resolved public-address check (`page-fetch.ts`).
