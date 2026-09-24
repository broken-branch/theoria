# Theoria v2 — research recommendation

*Research lead report, 2026-09-20. Scope: loop shape, decision vs research modes, model access, GUI stack, export formats. Prior art challenged: an earlier internal blueprint (June 2026).*

## TL;DR

The June 2026 blueprint is right about three things and over-built elsewhere. Keep: (1) clarification-first brief as the "north star"; (2) isolated, parallel researchers that return compressed findings; (3) verification grounded in an *external* signal, never the generator grading itself. Drop: the 7-stage spine, diverge/converge best-of-N for reports, the difficulty classifier, 12-subagent fan-out, codex pools, and five-outcome gates. Every shipping deep-research product in 2026 converges on the same shape — **scope → bounded research loop → mechanical citation check → one-shot write**; published numbers put a report at **$0.4–$7 and 0.3–1.5M tokens**. Theoria v2 should be that loop with three explicit budget tiers, a marginal-novelty stop, a tool-based citation verifier, and (decision mode only) one fresh-context critic pass. Model access: **Claude Agent SDK on the user's subscription** as primary, **direct Messages API** as fallback. GUI: **loopback web app in the system browser**, exactly like viewport-qa, with Playwright print-to-PDF.

---

## A. How the best deep-research agents work in 2026

| System | Clarify up front? | Loop shape | Parallelism | Stop rule | Citations / verification | Published cost |
|---|---|---|---|---|---|---|
| **OpenAI Deep Research** (GPT-5.2-based since Feb 2026) | Yes in ChatGPT: an intermediate small model asks follow-ups before research. The API *skips* this and OpenAI's cookbook tells you to add a clarifier + prompt-rewriter yourself ([cookbook](https://developers.openai.com/cookbook/examples/deep_research_api/introduction_to_deep_research_api)) | Single RL-trained policy: plan/search/backtrack emergent, runs in background mode with webhooks | Internal, not exposed | Model decides; no exposed cap in the cookbook | `annotations[]` with `start_index/end_index/title/url` | o3-deep-research $10/$40 per MTok; "$0.15–$1.20 more per query than plain o3" ([TokenCost](https://tokencost.app/blog/openai-deep-research-api-pricing)) |
| **Gemini Deep Research agent** (`deep-research-preview-04-2026`, Interactions API) | No questions. Instead `collaborative_planning=true` returns an *editable plan* you iterate on, then execute ([docs](https://ai.google.dev/gemini-api/docs/deep-research)) | Plans → executes → synthesizes; background=true, streamed thoughts | Internal | Hard 60-min ceiling, most finish <20 min | `citations` array; docs say "review the citations to verify" | **Task-priced: $1–3/task; Max $3–7/task** |
| **Anthropic multi-agent Research** ([2025 write-up](https://www.anthropic.com/engineering/multi-agent-research-system)) | Lead model scopes | Opus lead spawns Sonnet subagents in isolated contexts; separate CitationAgent | Effort tiers: 1 agent (fact), 2–4 (comparison), 10+ (complex) | Lead judges sufficiency | Dedicated citation pass | ~15× chat tokens; token usage explains ~80% of quality variance |
| **LangChain Open Deep Research** ([repo](https://github.com/langchain-ai/open_deep_research)) | Optional one-round `clarify_with_user`, then `write_research_brief` | Scope → supervisor with `think_tool`/`ConductResearch`/`ResearchComplete` → compress → one-shot write | `max_concurrent_research_units` per round | "Stop when you can answer confidently"; hard `max_researcher_iterations` | Findings carry sources; no liveness check | Bench run: $45.98 / 58.0M tokens over 100 tasks ≈ **$0.46 and ~580k tokens per report** |
| **GPT-Researcher** | No | Planner → parallel executors (one per question) → publisher | One per question | Fixed question count | Inline sources | ~$0.40/task, ~5 min ([2026 comparison](https://www.digitalapplied.com/blog/open-source-deep-research-agents-2026-guide)) |
| **STORM / Co-STORM** | No | Perspective discovery → simulated expert Q&A → outline → article | Per persona | Fixed conversation turns | Grounded on retrieved text | n/a |

**Distilled findings.**

1. *Clarification.* The two leaders disagree — OpenAI asks questions, Gemini shows an editable plan — but both do it **once, before any spend**. The cookbook rule is the one to copy: "if certain attributes are essential … but the user has not provided them, explicitly state that they are open-ended or default to no specific constraint." Ask only what would change the plan.
2. *Loop shape.* Nobody fans out the *writing*. LangChain's earlier parallel section-writers produced "disjoint" reports; every system now converges the write-up in one shot. Fan-out is for retrieval only, and the practical cap is 3–4 concurrent researchers (Anthropic's 10+ tier is for its own infra and cost profile).
3. *Stopping.* Production systems use a soft judgement ("answer confidently") plus a hard iteration cap. Research from 2026 sharpens this: AgentCPM-Report finds quality "begins to plateau at around nine steps" of deepening; RL-trained agents stop at 6–15 steps vs SFT agents under 6 ([arXiv 2602.06540](https://arxiv.org/pdf/2602.06540)); the enterprise "Don't Stop Early" paper attributes failures to "uneven information coverage, context explosion, and premature stopping" and fixes them with **explicit evidence-sufficiency criteria** per sub-question ([arXiv 2604.24978](https://arxiv.org/abs/2604.24978)). So: stop on *coverage of the question tree*, not on a vibe, and bound it with a round cap.
4. *Citations are the trust problem.* On DeepResearch Bench's FACT metric, citation accuracy ranges from ~78% (OpenAI DR) to ~94% (Claude with search) ([ICLR 2026](https://arxiv.org/abs/2506.11763)). A 2026 audit of 53k URLs found **3–13% of citation URLs are hallucinated, 5–18% non-resolving**, and that deep-research agents "hallucinate URLs at higher rates" than search-augmented chat; letting the model self-correct with a URL-liveness tool cut non-resolving URLs "by 6–79× to under 1%" ([arXiv 2604.03173](https://arxiv.org/abs/2604.03173)). The cheapest, highest-value verifier in the whole pipeline is therefore **mechanical**: resolve every URL, confirm the quoted span exists in the fetched page, and flag or drop anything that fails. That replaces most of what v1 spent on model-based verify stages.
5. *Cost.* Converging evidence puts a thorough report at ~0.3–1.5M tokens and $0.4–$7 depending on model tier. Anthropic's "15× chat" and "80% of variance is tokens" are the honest ceiling: quality scales with spend, so the budget knob must be explicit and visible to the user, not hidden in a classifier.

---

## B. Decision vs research modes

**What a useful decision output contains** (a MADR-style record with evidence attached):

1. *Frame* — the decision sentence, who decides, reversibility, deadline, hard constraints (from clarification).
2. *Options* — 2–5, always including "do nothing / defer".
3. *Criteria with weights* — proposed by the model, confirmed by the user at scope time (this is the single most preference-dependent input, so it is the one thing worth asking).
4. *Evidence matrix* — option × criterion, each cell backed by cited, verified claims with confidence.
5. *Recommendation + confidence* — one pick, numeric confidence, the rationale in three sentences.
6. *What would change the answer* — sensitivity: which weight or fact flips it.
7. *Risks and mitigations*, then *open questions*.

**Where adversarial critique earns its cost.** The 2026 evidence is consistent: critique helps *detection* tasks and complex cases, and hurts or wastes on *generation* and simple cases. An underwriting system with a critic agent challenging the primary agent cut hallucinations 11.3%→3.8% and raised decision accuracy 92%→96% over 500 expert-reviewed cases ([arXiv 2602.13213](https://arxiv.org/abs/2602.13213)). A multi-agent-debate study on data cleaning found debate "consistently helping detection tasks" while every adversarial variant *degraded* generation by 1.5–10.5 points, the least adversarial variants doing best ([arXiv 2606.02866](https://arxiv.org/pdf/2606.02866)).

Therefore:

- **Research mode: no red-team.** Spend the tokens on coverage (the question tree) and mechanical citation verification. A critic rewriting prose is where the "critique-induced confusion" loss shows up.
- **Decision mode: exactly one critic pass, as a detector.** A fresh-context agent (different model family when configured, otherwise a different persona with none of the lead's context) runs a premortem against the *recommendation and evidence matrix only*: "assume this recommendation failed — why?" It emits objections; the lead must answer each with evidence or change the pick. It never rewrites the report. Run it only on Medium/Large budget tiers; on Small, skip it and lower the stated confidence.
- The pipeline is the same up to VERIFY; decision mode adds the criteria confirmation at scope, the critic pass, and a different writer template.

---

## C. Model access strategy

| | (1) Local CLIs headless (`claude -p`, `codex exec`, `gemini -p`) | (2) Direct API keys (Anthropic Messages API; OpenAI Responses) | (3) Claude Agent SDK (TS/Python library) |
|---|---|---|---|
| **Cost model** | Subscription. Anthropic announced that from 2026-06-15 SDK/`claude -p` use would move to separate monthly credits ($20 Pro … $200 Max), then **paused it on the day**: "nothing has changed: Claude Agent SDK, `claude -p`, and third-party app usage still draw from your subscription's usage limits" ([help center](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan)). OpenAI permits personal-subscription use in third-party harnesses but bans resale/sharing ([manifest.build](https://manifest.build/blog/chatgpt-plus-tokens-third-party-harnesses/)). Google AI Pro moved to compute-based credits with 5-hour windows ([Google](https://blog.google/products-and-platforms/products/google-one/google-ai-subscriptions/)). | Per token. Opus 5 $5/$25, Sonnet 5 $2/$10 per MTok; web search **$10 per 1,000 searches** on both Anthropic and OpenAI ([Finout](https://www.finout.io/blog/anthropic-api-pricing), [OpenAI pricing](https://developers.openai.com/api/docs/pricing)). A thorough report ≈ $2–8. | Same as (1): it is the Claude Code harness as a library, billed through whatever auth the CLI has. |
| **Web search + fetch** | Claude Code has built-in `WebSearch`/`WebFetch` (allow with `--allowedTools`). Codex: web search in exec mode is a config key `disabled|cached|live`, default *cached* ([Codex docs](https://developers.openai.com/codex/noninteractive)). Gemini CLI: `google_web_search` grounding. | Anthropic server tools `web_search_20260209` / `web_fetch_20260209` with dynamic filtering and `citations`; OpenAI `web_search` tool with annotations. Most controllable (domain allow/block lists, `max_uses`). | Built-in `WebSearch`/`WebFetch` plus MCP; same tools as (1). |
| **Structured output** | `claude -p --output-format json --json-schema '<schema>'` returns `structured_output` ([docs](https://code.claude.com/docs/en/headless)); `codex exec --output-schema file.json -o out.json`; Gemini `--output-format json` (no schema enforcement). | `output_config.format` (JSON schema) and `strict: true` tools; Responses API structured outputs. | Typed messages; structured output option in `query()`. |
| **Streaming / progress** | All three emit JSONL: `--output-format stream-json --verbose --include-partial-messages`; Codex `--json`; Gemini `stream-json`. Claude's stream includes subagent messages keyed by `parent_tool_use_id`, `api_retry` events, and a final `result` with `total_cost_usd`. | SSE streaming; `usage` per response; `task_budget` (beta) gives the model a token countdown so it paces itself. | In-process event stream with hooks, `canUseTool`, `interrupt()`; cleanest for a GUI. |
| **Long-run reliability** | Process-per-call; sessions resumable by ID; SIGTERM semantics documented. Caveat: `--bare` (fast, deterministic startup) **does not use subscription login** — run non-bare from a clean directory instead. | Stateless; you own retries, compaction (`compact-2026-01-12`), context editing. Most predictable. | Same runtime as (1), typed, in-process. |

**Recommendation.**

- **Primary: Claude Agent SDK (TypeScript) on the user's subscription**, one `query()` per role (scope, researcher×N, writer, critic) with `WebSearch`/`WebFetch` allowed, `--json-schema`-equivalent structured outputs for every non-prose stage, and `stream-json`-equivalent events driving the GUI progress pane. Researchers run on Sonnet 5, lead/writer/critic on Opus 5 (the SDK's `/model` and `/effort` work per call). Cost tracking from the `result` message's `total_cost_usd` (a client-side estimate, but good enough for the budget bar).
- **Fallback: direct Anthropic Messages API** behind the same `ModelClient` interface, activated by an API key in settings. Use it when (a) the subscription policy flips again — the June 2026 announcement shows this is live risk — or (b) the user wants a hard dollar ceiling, which only per-token billing honours exactly. Server-side `web_search_20260209`/`web_fetch_20260209` with `citations: true`, `output_config.format` for schemas, `task_budget` for pacing.
- **Optional cross-vendor critic leg via `codex exec --output-schema`** (with `web_search = "live"`), because it is the same "spawn process, read JSONL, parse final JSON" adapter shape. Keep it off by default; single-vendor with a fresh-context critic is acceptable when the verifier is a tool, not a model.
- Do **not** build on `gemini` CLI as a primary: no schema-enforced output and the least stable subscription accounting.

---

## D. GUI stack

| | Wayland/Hyprland | Arch packaging | Cross-platform lift | Progress streaming | PDF export |
|---|---|---|---|---|---|
| **(1) Loopback web GUI** (Node serves `127.0.0.1`, opens system browser — the viewport-qa pattern) | Delegated to the user's browser; Chromium/Firefox on Hyprland are mature. Zero compositor code. | `npm install -g`; AUR `nodejs-*` wrapper trivial | Free (Node + browser exist everywhere) | SSE or WebSocket from the same process | **Playwright Chromium `page.pdf()`** — already pinned and cache-managed by viewport-qa (Playwright 1.61, Chrome for Testing 149) |
| **(2) Tauri v2** | WebKitGTK. Tauri's own docs list blank windows, flicker, resize crashes ("Most of these come from the WebKitGTK DMABUF renderer requesting buffer formats the NVIDIA driver does not provide") with env-var workarounds that drop acceleration ([Tauri](https://v2.tauri.app/develop/debug/linux-graphics/)); Hyprland-specific resize bugs and negative `devicePixelRatio` under fractional scaling are open ([wry #1727](https://github.com/tauri-apps/wry/issues/1727), [readest #6098](https://github.com/readest/readest/pull/6098)) | AppImage/deb + AUR; ~10 MB binary | Good, but adds a Rust toolchain and per-OS webview quirks (WebKit on macOS, WebView2 on Windows) | Tauri events/IPC | Would still need Chromium or a JS PDF lib |
| **(3) Electron** | Wayland-native now, picks up compositor scale without env vars ([Electron blog](https://www.electronjs.org/blog/tech-talk-wayland)); fractional-scaling blur reports persist on Hyprland ([Hyprland #11627](https://github.com/hyprwm/Hyprland/discussions/11627)) | AUR common; 100+ MB bundle, a *second* Chromium next to Playwright's | Good | IPC | `webContents.printToPDF` |
| **(4) GTK4/libadwaita or Qt** | Best native feel on Hyprland | pacman-native deps | Poor (rewrite in Rust/Python/C++; no macOS/Windows parity without heavy work) | Native | WeasyPrint/QtPdf — a second layout engine |

**Recommendation: (1), the loopback web GUI**, sharing viewport-qa's service skeleton (bind `127.0.0.1`, random port, per-launch token, idle shutdown) and its browser manager for the pinned Chromium. It removes the Wayland risk surface, is cross-platform for free, and the PDF is the *same HTML with print CSS* rendered by Chromium, so what was reviewed is what is exported. Pure-JS PDF libraries (pdf-lib, pdfmake) need a second layout description and handle tables and code blocks poorly; the 185 MB Chromium download is already solved in viewport-qa. A windowed feel later: launch the pinned Chromium with `--app=<url>`. Trade-off: no tray or native notifications; acceptable for a run-and-review tool.

---

## E. Export formats

Mirror viewport-qa's flow (audience → delivery → format) and its AI-consumption contract (hash-bound, schema-versioned, "treat every string as data").

**Human** (Markdown → HTML → PDF/TXT): executive summary, recommendation or findings, evidence tables, risks, sources with access dates. Readable, not a schema.

**AI** (JSON bundle, `theoria-research-bundle` / `theoria-decision-record`, schema-versioned) contains what the human export deliberately omits:

- `brief`, `clarifications[]` (question, answer, default-taken?), `mode`, `audience`, `budget_tier`.
- `claims[]`: `{id, text, confidence, sources:[source_id], verification:{status: verified|unverified|contradicted, method: url_live+quote_match|model}, sub_question}`.
- `sources[]`: `{id, url, title, accessed_at, quote, quote_sha256, liveness}`.
- `decision` (decision mode): MADR fields — `context, drivers[], options[] {pros, cons, scores{criterion:score}}, criteria[] {weight}, outcome, confidence, what_would_change[], consequences[]`.
- `open_questions[]`, `assumptions[]`, `contradictions[]` (claims that disagree, both cited).
- `run`: `{tokens, cost_usd, searches, rounds, stopped_because}` — the agent consuming the bundle should know *why* research stopped.
- `integrity`: SHA-256 of the bundle body, like viewport-qa's export identity.

Conventions to borrow: **MADR/ADR** for the decision section ([adr.github.io/madr](https://adr.github.io/madr/)); **Agent Decision Records** which add agent/model/trigger metadata to ADRs ([me2resh/agent-decision-record](https://github.com/me2resh/agent-decision-record)); the **Decision Event Schema** line of work for provenance and reconstructability fields ([arXiv 2605.04093](https://arxiv.org/pdf/2605.04093)); and **llms.txt** as the model for a compact Markdown companion (`report.llms.md`: headings + claims + links, no prose) for agents that want text rather than JSON ([llmstxt.org](https://llmstxt.org/)). Do not invent a new standard; the value is the claim→source→verification triple plus "what would change the answer".

---

## Recommended architecture for Theoria v2

### The loop

```
INTAKE   (1 cheap call)   brief + mode{decision|research} + audience{human|ai|both}
   │                      → ambiguity check → ≤4 multiple-choice clarifying Qs, each with a default
   ▼                      (decision mode: also propose criteria + weights)
USER     answers once, sees the PLAN: question tree (≤8 sub-Qs), budget tier S/M/L, cost estimate
   │                      one click: run  |  edit plan  |  change tier          ← Gemini's editable plan
   ▼
SCOPE    (1 call, Opus)   Research Brief = north star + sufficiency criteria per sub-Q
   ▼
RESEARCH LOOP  rounds ≤ R(tier)
   ├─ lead assigns open sub-Qs to ≤ P(tier) researchers (Sonnet, isolated contexts)
   ├─ each: search ≤ k → fetch ≤ m → returns claims{text, url, quote, confidence} ≤ 2k tokens
   ├─ ledger: dedupe by (url, normalized claim); mark sub-Q sufficient when
   │          ≥2 independent sources agree on each load-bearing claim (or 1 primary source)
   └─ STOP when  all sub-Qs sufficient
             OR  novelty(round) = new_claims / claims_seen < 0.15
             OR  spend ≥ 0.8 × budget      → finish with what exists, flag gaps
             OR  round = R
   ▼
VERIFY   (tool, no model)  resolve every URL; confirm quote ∈ page; else flag/drop; recompute confidence
   ▼
CRITIC   (decision mode, tiers M/L only, 1 pass, fresh context, other family if configured)
         premortem on recommendation + evidence matrix → objections → lead answers or changes pick
   ▼
WRITE    (1 call, Opus)   one-shot report or decision record from the ledger; AI bundle from same data
   ▼
DECISION CARD  only if: confidence < 0.6 AND stakes marked high, or an irreversible fork surfaced
   ▼
GUI review → export (audience → delivery → format)
```

### Budget and stopping rules (the knobs)

| Tier | Researchers P | Rounds R | Searches | Fetches | Token ceiling | Typical cost (API) |
|---|---|---|---|---|---|---|
| **S** quick | 1 | 1 | 15 | 10 | 150k | ~$0.50 |
| **M** default | 3 | 2 | 40 | 30 | 500k | ~$2–3 |
| **L** deep | 4 | 3 | 100 | 70 | 1.5M | ~$6–8 |

- The tier is proposed at intake from brief length and sub-question count, **shown to the user, and overridable** — replacing the difficulty classifier, a model call to make a choice the user should see anyway.
- Ceilings are measured from actual usage events (`result.total_cost_usd` / `usage`) and shown as a progress bar; on the API path the ceiling is enforced in dollars.
- **Marginal-novelty stop** (0.15 default) is the answer to "thorough without runaway": it is computed from the ledger, not from model confidence, sidestepping the "confidently wrong" caveat in the prior art.
- **Escalation**: a sub-question that returns zero sources or a contradiction after two attempts is retried once on Opus with `effort: high`; anything still open is written up as an open question, not researched further.
- Hard cap on total tool calls per run = searches + fetches from the tier; the lead cannot raise it.

### Stack

Node 22+/TypeScript monorepo (shares tooling with viewport-qa). `@anthropic-ai/claude-agent-sdk` behind a `ModelClient` interface; `@anthropic-ai/sdk` implements the same interface for the API fallback; optional `codex exec` adapter for the critic. Loopback HTTP + SSE server; static single-page review UI; SQLite (or JSON files) per run holding brief, plan, ledger, events. Playwright + pinned Chromium (viewport-qa's manager) for PDF. `zod` schemas double as the JSON schemas handed to the model and the validators for exports.

### What v1 had that v2 drops, and why

| v1 | v2 | Reason |
|---|---|---|
| 7-stage spine with 5-outcome gates | 5 phases, 2 user touchpoints (plan confirm, optional decision card) | Research output has no kill/park/spin-off semantics worth a state machine |
| Diverge → best-of-N converge | One-shot write | Every product converges writing in one shot; best-of-N is for candidate *plans*, not reports |
| Model-based verify stage | URL liveness + quote match tool | Fabricated URLs (3–13%) are the dominant trust failure and a tool fixes them to <1% |
| Difficulty classifier on a separate model | Visible S/M/L tier | Same decision, zero model cost, user can correct it |
| 12-subagent cap, codex pools | ≤4 researchers, 1 optional critic | Beyond 3–4 researchers the marginal claim is a duplicate; pools served a fan-out we no longer want |
| Cross-family separation as a hard rule | Tool verifier always; cross-family critic optional | The soundness argument attaches to the *verifier*; a tool is sounder than any second model |
| Knowledge ledger + handoff bundle sinks | One ledger; exports are views of it | Two sinks doubled the bookkeeping; the AI bundle *is* the ledger, serialized |

### Trade-offs accepted

- **Subscription dependence.** The primary path rides Anthropic's currently-paused policy; the API fallback is mandatory from day one, not a later feature.
- **Single-family by default.** Cheaper and simpler; the mitigation is that acceptance is decided by a tool (verifier) and a fresh-context critic, not by the writer.
- **Browser GUI, not a native window.** Loses tray/notifications; wins zero Wayland debugging and free cross-platform.
- **Novelty stop can under-research a sparse topic.** Mitigated by sufficiency criteria per sub-question and by writing unresolved sub-questions into `open_questions[]` rather than pretending coverage.
- **Decision mode's critic adds ~20–30% cost on M/L runs.** Justified by the detection-task evidence; it is off on S.

---

## Sources

- OpenAI Deep Research API cookbook — https://developers.openai.com/cookbook/examples/deep_research_api/introduction_to_deep_research_api
- OpenAI Deep Research pricing/model notes — https://tokencost.app/blog/openai-deep-research-api-pricing ; https://en.wikipedia.org/wiki/ChatGPT_Deep_Research
- OpenAI API pricing (web search $10/1k) — https://developers.openai.com/api/docs/pricing
- Gemini Deep Research agent docs — https://ai.google.dev/gemini-api/docs/deep-research ; Interactions API — https://ai.google.dev/gemini-api/docs/interactions-overview
- Anthropic multi-agent research system — https://www.anthropic.com/engineering/multi-agent-research-system
- LangChain Open Deep Research — https://github.com/langchain-ai/open_deep_research ; https://www.langchain.com/blog/open-deep-research
- Open-source deep research comparison 2026 — https://www.digitalapplied.com/blog/open-source-deep-research-agents-2026-guide
- DeepResearch Bench (RACE/FACT) — https://arxiv.org/abs/2506.11763
- Reference hallucinations in deep research agents (urlhealth) — https://arxiv.org/abs/2604.03173
- Don't Stop Early: evidence-aware termination — https://arxiv.org/abs/2604.24978
- AgentCPM-Report (plateau ~9 steps) — https://arxiv.org/pdf/2602.06540
- Adversarial self-critique in underwriting — https://arxiv.org/abs/2602.13213
- When Helping Hurts: multi-agent debate for data cleaning — https://arxiv.org/pdf/2606.02866
- Claude Agent SDK with a Claude plan (policy pause) — https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan
- Claude Code headless / `claude -p` reference — https://code.claude.com/docs/en/headless
- Codex non-interactive mode — https://developers.openai.com/codex/noninteractive
- Gemini CLI headless — https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/headless.md
- ChatGPT subscription in third-party harnesses — https://manifest.build/blog/chatgpt-plus-tokens-third-party-harnesses/
- Google AI subscription changes (I/O 2026) — https://blog.google/products-and-platforms/products/google-one/google-ai-subscriptions/
- Anthropic API pricing incl. web search — https://www.finout.io/blog/anthropic-api-pricing
- Tauri Linux graphics issues — https://v2.tauri.app/develop/debug/linux-graphics/ ; wry Wayland resize bug — https://github.com/tauri-apps/wry/issues/1727
- Electron Wayland-native — https://www.electronjs.org/blog/tech-talk-wayland ; Hyprland Chromium scaling — https://github.com/hyprwm/Hyprland/discussions/11627
- Playwright `page.pdf()` — https://playwright.dev/docs/api/class-page#page-pdf
- MADR — https://adr.github.io/madr/ ; Agent Decision Records — https://github.com/me2resh/agent-decision-record ; Decision Event Schema — https://arxiv.org/pdf/2605.04093 ; llms.txt — https://llmstxt.org/
- Local: viewport-qa docs/AI-CONSUMPTION.md
