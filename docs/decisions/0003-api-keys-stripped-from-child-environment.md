# 0003 — API-key variables never reach a model process

Date: 2026-09-20. Source: THEO-1 (#14), M0; owner's rule in proposal §9.2. Binding.

**Decision.** `AgentSdkClient` builds the child environment from `process.env` minus `ANTHROPIC_API_KEY`,
`OPENAI_API_KEY`, `ANTHROPIC_AUTH_TOKEN` and every variable ending in `_API_KEY`
(`packages/providers/src/agent-sdk-client.ts`, `STRIPPED_ENV`). `agent-sdk-client.test.ts` sets them in the parent
and asserts the child never sees them.

**Why.** Theoria runs on the Claude subscription only. A key inherited from a developer's shell would bill an API
account by accident and open the per-token billing path the proposal rules out.

**Consequence.** No API-key setting will exist (superseded by 0031: an `openai-compatible` role and the Brave search setting each read the one variable they name; the stripping rule here is unchanged). A provider adapter added later inherits this rule and the test.
