# 0018 — The codex exec adapter, the settings file, per-role overrides, the critic leg off by default

Date: 2026-09-21. Source: THEO-23 (#60), M5a. Binding.

**Decision.** `CodexExecClient` (`packages/providers`) is the second `ModelClient`, over `codex exec` on the
ChatGPT subscription: the prompt on stdin, a fixed argv (`--output-schema` for a structured call,
`--output-last-message` for the result, model and effort pinned, `max` mapped to `xhigh`), `--sandbox
read-only --ephemeral` in a per-call temp directory so it reads no project's `AGENTS.md` and persists no
session, the same events, 0002's inactivity timeout and hard ceiling, 0003's key stripping (the test covers
both clients). It offers no web tools: a role that needs them stays on Claude (superseded: codex searches since THEO-65, see the amendments below and 0031). Its `costUsdEstimate` is 0 —
codex reports tokens, not a price, and Theoria pins no price table. The first settings file,
`$THEORIA_HOME/settings.json` (default `~/.config/theoria/settings.json`), one zod schema:
`roles.<role>.{provider: claude|codex, model?, effort?}` (four providers since 0031), every key optional; absent, every role is
`claude-opus-5` on the Agent SDK. A `RoleRouter` in `packages/providers` implements `ModelClient` and picks
the client by role, so the engine still receives one client. Nothing in the default settings names codex;
`roles.critic.provider = "codex"` turns the cross-vendor critic leg on. `--replay` ignores settings.

**Why.** §9.2–9.3: subscription only, no API-key path; the codex leg is the escape hatch if the SDK policy
changes and the critic leg §3.4 wants, off by default.

**Consequence.** Dollars on the codex leg need a price table (not planned); a `provider` column on `calls`
is one migration if a report ever needs it.

**Amended 2026-09-23 (THEO-63 #140, after a read-only audit against codex-cli 0.156.0).** `max` passes through as
`max` (the installed models take it; the `xhigh` mapping is withdrawn). Each call runs with a fresh `CODEX_HOME`
holding only a link to `auth.json`, `--ignore-user-config` and `web_search="disabled"`, so neither the user's
`config.toml` nor their global `AGENTS.md` reaches a call and no call searches the web ungated. The output schema is
sent in codex's strict form (every key required, an optional key as nullable) and the nulls are stripped before the
zod parse. Only `turn.failed` or a non-zero exit fails a call; a retryable `error` event does not.
Amended again by THEO-65 (#145): a researcher call runs with `web_search="live"`; the cap is enforced by counting
searches and stopping the process (0031's amendment of the same date).
Amended by THEO-70 (#152, 2026-09-23): the default model is `claude-opus-5-5` for Claude and `gpt-6-luna` for codex; gemini is unchanged.
Amended by THEO-75 (#163, 2026-09-23): every codex call disables `shell_tool`, `unified_exec`, apps, browser use and computer use, keeping only the requested `web_search`, so a model cannot read the linked `auth.json`.
Amended by THEO-79 (#171, 2026-09-24): a search the gate denies is not counted as a tool call; the answer file and each JSONL line are read under a byte cap, and a call past either fails with a clear error.
