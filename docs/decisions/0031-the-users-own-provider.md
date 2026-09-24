# 0031 — Theoria runs on the user's own AI, not the author's

Date: 2026-09-22. Source: the maintainer, 2026-09-22 (the Claude-only rules were the maintainer's own
setup; end users should be able to use the AI they already have). Binding. Supersedes the
"every role runs Opus 5" and "subscription only, no API keys" rules of the proposal (§7, §9.2, §9.4) as product
policy.

**Decision.** A provider is a user choice, per role, in `settings.json`. Theoria ships with four:

- `claude` — the Claude Agent SDK on a Claude subscription. The default, `claude-opus-5`, unchanged (now `claude-opus-5-5`, THEO-70).
- `codex` — `codex exec` on a ChatGPT subscription (0018), unchanged.
- `gemini` — the `gemini` CLI on a Google subscription: the same exec shape as `codex`, structured output by
  JSON schema, no web tools (search since THEO-65; fetch denied since THEO-79).
- `openai-compatible` — one HTTP adapter for every OpenAI-compatible endpoint: OpenAI, OpenRouter, a local
  Ollama or llama.cpp server. The role names `baseUrl`, `model` and, when the endpoint needs one, `apiKeyEnv`.

**The key rule stands, narrowed.** 0003's stripping is unchanged for every child process: no `*_API_KEY` reaches
a CLI adapter, ever. An `openai-compatible` role reads exactly one variable — the one its own settings name in
`apiKeyEnv` — and only for the request it makes. A role that names no `apiKeyEnv` sends no key (a local server
needs none). Nothing is read from the ambient environment by default, so a user who sets no provider cannot bill
a key by accident. The test that proves the stripping is extended, not replaced.

**Why.** The product was written to one person's subscription. A user installing it from npm has whatever they
have: a Claude plan, a ChatGPT plan, a Gemini plan, an OpenRouter key, or a local model and no bill at all.
Refusing all of those on the author's behalf is not a feature. The four above are the ones the existing
`ModelClient` boundary reaches without new machinery: two are already written, the third is the second one's
shape, and the fourth is one HTTP call.

**Consequence.** `doctor` checks only the providers the settings actually name, and says what is missing for each.
Cost logging is unchanged and now matters more: an `openai-compatible` role can cost real money, so its rows carry
the endpoint's own usage numbers and the run's cost estimate is no longer always zero-risk. The adapter records the endpoint's token counts; its dollar cost is unknown (logged as 0) because Theoria keeps no price table, and the README says so. `README.md` is the
user's document and says this plainly; the proposal's §7 and §9 keep the old rules as history with a pointer here.

**Amended 2026-09-22 (THEO-55 #123, THEO-56 #124, THEO-57 #126, after three independent reviews).** What the
four providers turned out to need:

- `gemini` pins the installed CLI's stable default (`gemini-2.5-pro`), carries its JSON schema in the prompt
  (the CLI takes no schema flag) and validates the reply with the same zod schema; `doctor` reads its OAuth
  credential file rather than making a billable probe.
- `openai-compatible` sends `strict: false` — OpenAI's strict mode demands every property be required and the
  engine's schemas have optional ones, so `strict: true` failed the first call of every run. The reply is still
  validated by the same zod schema.
- `baseUrl` is `http`/`https` only, may carry no username or password (the `fetch` error would put the password
  in the run store and on screen), and must be `https` whenever `apiKeyEnv` is set unless the host is loopback.
- `reasoning_effort` is sent only when the role names an effort, mapped `xhigh|max → high`: a non-reasoning
  model rejects the parameter outright.
- The `researcher` role must stay on `claude`: it always asks for web tools, which no other provider offers.
  Settings refuse it at start-up rather than failing mid-run.
- The key rule reaches further than 0003 did: the variables a role names in `apiKeyEnv` are stripped from every
  subscription-backed child too, and the gemini child additionally loses `GOOGLE_GENAI_USE_VERTEXAI`,
  `GOOGLE_GEMINI_BASE_URL`, `GOOGLE_APPLICATION_CREDENTIALS` and `GOOGLE_CLOUD_PROJECT`, with
  `GOOGLE_GENAI_USE_GCA=true` pinned, so an ambient variable cannot bill a GCP project or redirect the prompt.
- A completed call that reports no usage logs zeros in every adapter; no adapter fails a finished run over a
  missing usage block. Every CLI child gets a SIGKILL five seconds after its SIGTERM.

**Amended 2026-09-23 (THEO-64 #143, THEO-65 #145; research is no longer Claude-only).** Every provider may be the
researcher; the start-up refusal is gone. OpenAI-compatible: Theoria owns the tool loop — `web_search` through the
`search` setting (SearXNG, or Brave with the key read only from its `apiKeyEnv`), `web_fetch` through the guarded
fetch (DNS-resolved, loopback/private/link-local refused on every redirect hop, bodies capped) — so the tool cap and
the token ceiling are exact. Gemini: a per-call policy file allows the two web tools and a `BeforeTool` hook asks
the same tool gate over a same-user Unix socket, so the cap is a real gate; the ceiling is checked when stats
arrive. Codex: `web_search="live"`, searches counted from the JSONL stream and the process stopped past the cap,
so the cap and the ceiling hold after the fact.
Amended by THEO-70 (#152, 2026-09-23): the default model is `claude-opus-5-5` for Claude and `gpt-6-luna` for codex; gemini is unchanged.
Amended by THEO-76 (#164, 2026-09-23): every provider's model list starts with its adapter default and falls back to it when the catalogue is unavailable; a saved model stays selectable when discovery no longer lists it; an OpenAI-compatible endpoint without a catalogue takes the model as text.
Amended by THEO-75 (#163, 2026-09-23): children also lose `ANTHROPIC_BASE_URL`, `OPENAI_BASE_URL` and `CLAUDE_CODE_USE_VERTEX`/`_BEDROCK`/`_FOUNDRY`; run data is created 0700 (directory) and 0600 (database).
Amended by THEO-79 (#171, 2026-09-24): Gemini researches with `google_web_search` only; `web_fetch` is denied in the policy file and the hook, because the CLI fetches on its own, unpinned and uncapped. Claude's fetch is Theoria's `fetch_page` tool (0025). Codex and Gemini answers are read under byte caps.
