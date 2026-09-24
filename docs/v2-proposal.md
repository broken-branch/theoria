# Theoria v2 — proposal

*2026-09-20. Synthesis of the two reviews in `docs/v2-review/` (teardown of v1 as built; research on 2026 deep-research agents, budgeting, model access, GUI stack). Tracking: issue #3.*

## 1. Verdict

**Rewrite from scratch. Keep the lessons, three small modules, and the name.**

Both reviews reached this independently, for the same reasons:

- v1 is optimised for *idea → implementation plan*. Its terminal artifact is build cards; its research mode has no synthesis stage; its intake has no questions; its decision cards are gate templates that were auto-approved in every recorded run.
- Its central quality mechanism — five fixed engineering personas → verifier-scored best-of-N — decided on noise in three of four recorded runs (winner margins 0.01/0.06/0.05 against a measured noise floor of 0.13) and parked the one real external run after four rounds without a decision.
- The critic never received candidate bodies; the verifier was told "NO TOOLS"; the default was single-vendor. The separation principle was sound; the build undermined it.
- ~90% of the repo by bytes is scaffolding for the multi-session build process (v1's build-process scaffolding), not product.
- No run ever logged tokens or wall-clock, so v1 could not answer its own cost question.

Refactoring means fighting a 1,459-line driver fused with spike/substrate/sampling branches to remove machinery the evidence does not support, while keeping a CLI/stderr surface a GUI cannot use.

## 2. What v2 is

A local-first app. You give it a **brief** and say what you want back — a **decision** or **research** — and who it is for — **human, AI, or both**. It asks **at most four clarifying questions, once**, shows you its plan and budget, then runs **autonomously** to a detailed, cited, verified report. It interrupts only for a genuine fork. You review the result in the GUI, then export it as **PDF or copy-paste text** (human) or a **JSON bundle** (AI).

Two user touchpoints after the brief: *confirm the plan* and — rarely — *a decision card*.

### The user flow (GUI screens)

| # | Screen | What happens |
|---|---|---|
| 1 | **New run** | Brief (text, file, or URL). Mode: Decision / Research. Audience: Human / AI / Both. |
| 2 | **Clarify** | ≤4 multiple-choice questions, each with 2–4 choices, its default preselected and an "other" free-text choice; a *Use defaults* button. Only questions whose answer would change the plan are asked. Decision mode shows intake's proposed criteria with weights, editable: rename, reweight, remove, add. |
| 3 | **Plan** | Question tree (Quick ≤3 sub-questions; every other tier ≤8; editable), proposed budget tier Quick/Standard/Deep/Exhaustive with estimated calls and time, overridable. One click: *Run*. |
| 4 | **Running** | Live progress: current model work or web search/fetch, each sub-question with its sufficiency state, claims found, novelty per round, a ticking elapsed-time and in-flight token spend bar, event log. *Pause* / *Stop and write up what we have*. |
| 5 | **Decision card** (rare) | Modal in v1's proven shape: plain question, 2–4 options, recommendation first, strength, why. Content-derived, never a template. |
| 6 | **Review** | The report rendered. Sidebar: sections and claims with verification badges (verified / quote-missing / dropped), sources, open questions. Per-claim *Exclude from export* and *Note* controls, saved as they change. |
| 7 | **Export** | Audience (prefilled from screen 1) → Delivery (Copy / Save to file) → Format (Human: TXT/Markdown/PDF; AI: JSON bundle + `llms.md` companion). |

## 3. The engine

Every shipping deep-research product in 2026 (OpenAI, Gemini, Anthropic, LangChain ODR, GPT-Researcher) converges on **scope → bounded research loop → mechanical citation check → one-shot write**. Fan-out is for retrieval only; nobody fans out the writing. v2 is that loop with explicit knobs.

```
INTAKE   1 call          brief + mode + audience
                         → ≤4 clarifying questions (each with choices and a default)
                         → proposed question tree, proposed tier          ← no separate classifier call
                         → decision mode: proposed criteria + weights
USER     answers once; edits tree / tier if wanted; Run
SCOPE    1 call          research brief = north star + a sufficiency criterion per sub-question
RESEARCH rounds ≤ R(tier)
   ├─ lead assigns open sub-questions to ≤ P(tier) researchers (isolated contexts, web search + fetch on)
   ├─ each researcher: search ≤ k, fetch ≤ m, returns COMPRESSED claims
   │     {text, url, quote, confidence, sub_question, load_bearing, primary}   ≤ ~2k tokens — never raw pages
   ├─ ledger: dedupe on (url, normalised claim); a sub-question is SUFFICIENT when every
   │     load-bearing claim has ≥2 independent sources (or 1 primary source)
   └─ STOP when   all sub-questions sufficient
             OR   novelty(round) = new_claims / claims_returned_this_round < 0.15
             OR   spend ≥ 0.8 × tier ceiling        → write up, flag gaps as open questions
             OR   round = R
VERIFY   tool, no model  resolve every URL; confirm the quote is in the page; flag or drop; recompute confidence
WRITE    1 call          one-shot report or decision record from the ledger; AI bundle is the same data serialised
CARD     only on a genuine fork (§3.3): the budget fork at a round boundary; in decision mode, a contradiction the
                         written recommendation rests on (the record is then written again) and, after CRITIC,
                         low confidence at high stakes
CRITIC   decision mode, tiers Standard/Deep/Exhaustive, one pass, fresh context, on the written record
                         premortem on recommendation + evidence matrix → objections → lead answers each or changes the pick
                         on Quick: skipped, and the record's confidence is lowered by 0.1
REVIEW → EXPORT
```

### 3.1 Models

**Every role runs on Opus 5** (owner's rule; superseded as product policy by 0031 — the default stays Opus 5, the user chooses per role). Cost is controlled by **effort level** per role and the **budget tier**, not by model tier.

### 3.2 Budget and stopping — the knobs

| Tier | Sub-questions | Researchers P | Rounds R | Claims per researcher | Searches | Fetches | Token ceiling | Report |
|---|---|---|---|---|---|---|---|---|
| **Quick** | 3 | 1 | 1 | 4 | 4 | 2 | 300k | At most 250 words: five-line summary, up to six one-sentence sourced findings, one-line open questions; Quick decisions render only the recommendation and confidence, three-sentence rationale, what would change the answer, up to two risks and open questions |
| **Standard** (default) | 8 | 3 | 1 | 16 | 15 | 10 | 1.2M | Full report |
| **Deep** | 8 | 4 | 2 | 16 | 40 | 30 | 2.5M | Full report |
| **Exhaustive** | 8 | 4 | 3 | 16 | 100 | 70 | 5M | Full report |

- The tier is **proposed by the intake call** (which already exists — no separate difficulty classifier, no extra call), shown, and overridable. This replaces v1's classifier: same decision, zero cost, the user can correct it.
- Ceilings are measured from real per-call usage (tokens and tool calls) and shown as a progress bar. The subscription-only cost rationale was superseded by 0031: a keyed OpenAI-compatible endpoint can bill per token. Tiers impose token allowances, not dollar caps; token counts are recorded, but this adapter's dollar cost is unknown.
- The **novelty stop** is computed from the ledger, not from model confidence — it sidesteps "confidently wrong". This is the answer to "thorough without runaway".
- **Escalation**: a sub-question with zero sources or a contradiction after two attempts is retried once at `effort: max`; anything still open becomes an *open question* in the report, not more research.
- The total tool-call allowance is searches + fetches from the tier; the lead cannot raise it. Claude and OpenAI-compatible check before use. Codex observes a web search after it starts and stops on overage, so its cap can be exceeded by that search.
- On Quick, exhausting an allowance writes up immediately with gaps as open questions. On the other tiers, the budget fork appears whenever an allowance is exhausted with questions open. The user may approve one more round, or—behind an explicit confirmation—run without token and tool-call limits until the questions are answered, novelty stops the run, they press Stop, or the 12-round sanity limit is reached.
- **Every completed call logs tokens, cost estimate and wall-clock** from day one. Failed calls keep elapsed time and the error in events.

These values use measured round costs from calibration and owner runs, so the token gate catches an unusual run rather than an ordinary one. **Calibration goes bottom-up** (owner's rule): run the same briefs at the smallest budget first, then step the budget up (sub-questions, researchers, rounds, claims, searches, token ceiling) one notch at a time, grading each result. When a step stops improving the output, stop — that plateau is the ceiling, and the spread of the last few steps is the variance we accept. Never start from the hardest setting and trim down.

### 3.3 When the user is interrupted

A decision card fires only on a fork the engine cannot resolve and should not guess:

1. **On Standard, Deep or Exhaustive, a token, tool-call or round allowance is exhausted with questions open** — "spend one more round (~N tokens) or write up with gaps?" This is the one fork that matters for usage. Quick writes up without interrupting.
2. **A sub-question the lead flagged as contradicted, when the recommendation's evidence cites a claim from it** — the user picks which source to trust, or asks for one targeted probe.
3. **Decision mode, confidence < 0.6 and the user marked stakes high** — present the top two options with what would change the answer.

Everything else the engine decides and records in the run log.

### 3.4 Decision mode vs research mode

Same pipeline through VERIFY. Decision mode adds criteria confirmation at intake, the critic pass, and a different writer template.

**Decision record** (MADR-style, evidence attached): frame (decision sentence, reversibility, constraints) → options incl. *do nothing* → weighted criteria (user-confirmed) → evidence matrix (option × criterion, every cell cited and verified) → recommendation + numeric confidence + three-sentence rationale → **what would change the answer** → assumptions → risks and mitigations → open questions.

**Where red-team earns its cost.** The 2026 evidence is consistent: adversarial critique helps *detection* on complex decisions (an underwriting critic cut hallucinations 11.3%→3.8%) and hurts *generation* (every adversarial variant degraded a data-cleaning task). So: research mode has no critic — spend on coverage and verification. Decision mode has exactly one fresh-context premortem critic on the Standard, Deep and Exhaustive tiers that emits objections and never rewrites prose. On Quick, skip it and lower the stated confidence by a fixed 0.1, named in the record.

### 3.5 Verification is a tool, not a model

The dominant trust failure in deep-research agents is fabricated or dead citation URLs (3–13% fabricated, 5–18% non-resolving across 53k audited URLs); a liveness tool gets that under 1%. v1 spent a whole model stage on "verify" with tools off. v2's verifier resolves every URL, confirms the quoted span exists in the fetched page after tag stripping and whitespace normalisation (including punctuation-spacing artifacts), and flags or drops what fails. The soundness argument attaches to the verifier — a tool is sounder than a second model — which is why single-vendor is acceptable by default and cross-vendor critique is an option, not a rule.

## 4. Stack

| Layer | Choice | Why |
|---|---|---|
| Language | TypeScript / Node 24, pnpm monorepo (`core`, `providers`, `engine`, `gui`, `cli`) | Shares tooling and reusable modules with viewport-qa; Node is cross-platform for free |
| Model access | **Claude Agent SDK (TS)** on the Claude subscription — one `query()` per role, `WebSearch` allowed and page fetches through Theoria's own guarded `fetch_page` tool (0025), JSON-schema structured output for every non-prose stage, event stream driving the GUI | Zero extra cost on the existing plan; built-in search/fetch; in-process hooks and abort |
| No API, ever *(superseded by 0031)* | **Subscription only.** No API-key setting exists. The provider layer strips `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` and equivalents from every child environment so a run can never bill a key by accident | Owner's rule. Personal-plan use of the Agent SDK is explicitly permitted. The only open question is *accounting*: in June 2026 Anthropic announced, then paused the same day, a move of SDK usage to a separate monthly SDK credit instead of the plan's normal limits. If that resumes, Theoria still works — its runs just count against that separate allowance. `ModelClient` lets any role be re-pointed at the codex (ChatGPT-subscription) adapter if that allowance ever proves too small |
| Second provider | `codex exec --output-schema` adapter (subscription-backed) — the cross-vendor critic leg, and the escape hatch above | Same "spawn, read JSONL for usage, the answer from `--output-last-message`" adapter shape; critic off by default |
| GUI | **Loopback web app** — Node serves `127.0.0.1`, random port, per-launch token, idle shutdown; `<data dir>/server.json` identifies the live server and its tokenised URL, whose `/api/status` route exposes its current and recent runs; `theoria open` reuses that server and opens the system browser on Linux, macOS and Windows; `--app` uses Omarchy's webapp launcher there and Playwright's Chromium elsewhere (0020) | Exactly viewport-qa's server pattern |
| Progress | SSE from the same process | Long runs need streamed events; v1's stderr surface cannot drive a GUI |
| Storage | SQLite per install; one row set per run: brief, audience, plan, scope, research summary, verification, events, usage, claim notes, the decision record, stakes | v1's migration/transaction idiom carries over; a run whose process died resumes from the last stage on its row (THEO-34) |
| PDF | Playwright's Chromium (`playwright install chromium`), `page.pdf()` on the report HTML with print CSS, written to the typed path | The same renderer as the Review screen; the PDF's Markdown is the human export's (appendix filtered by the review's exclusions, plus Notes) |
| Schemas | `zod` — one definition is the JSON schema handed to the model *and* the validator for exports | Replaces v1's regex trailers |
| Packaging | `pnpm tarball` → `npm install -g`, `packaging/aur/PKGBUILD` (0020) | Same as viewport-qa |

## 5. Exports

Mirrors viewport-qa: audience → delivery → format; hash-bound; schema-versioned; every string treated as data by a consumer.

**Human** — Markdown → HTML → PDF, Markdown → TXT. Executive summary, findings (or the decision record), evidence with sources, risks, open questions, then the citation-verification appendix and the reviewer's notes.

**AI** — `theoria-research-bundle` / `theoria-decision-record` JSON, schema-versioned:

- `brief`, `clarifications[]` (question, answer, default_taken), `mode`, `audience`, `budget_tier`
- `claims[]`: `{id, text, confidence, sources[], verification: {status: verified|unverified|contradicted, method}, sub_question, note?}`
- `sources[]`: `{id, url, title, accessed_at, quote, quote_sha256, liveness}`
- `decision` (decision mode): MADR fields — context, drivers, options with per-criterion scores, criteria with weights, outcome, confidence, `rationale`, `what_would_change[]`, consequences, `open_questions`, `objections[]` (each with its `answer` and `claims`), `confidence_lowered_by`, `recommended_by`, `writer_recommendation`
- `open_questions[]`, `assumptions[]`, `contradictions[]` — in decision mode, `contradictions[]` holds the decision record's settled contradictions
- `run`: `{tokens, cost_usd, searches, fetches, rounds, stopped_because}` — a consuming agent should know *why* research stopped
- `integrity`: SHA-256 of the body

Plus `<name>.llms.md` beside the human file: an llms.txt-style compact Markdown companion (headings, claims, links, no prose) for agents that want text.

No new standard: the value is the claim → source → verification triple plus "what would change the answer".

## 6. Policies and shapes adapted from v1

- `src/runners/claude-launch.ts` + supervisor and `src/runners/codex-launch.ts` — the provider boundary: stdin transport, inactivity vs hard timeout, tool deny list, `--output-last-message`. ~560 lines encoding months of live breakage. The codex leg uses the same adapter shape; its *policies* (inactivity timeout, hard ceiling, tool allow/deny) apply to the SDK path.
- The SQLite migration/transaction idiom from `state-store.ts`.
- The `DecisionCard` data shape (question, options, recommendation first, strength, why).

**As principles:**
- Fail-closed, no self-approval: the writer never grades itself; acceptance comes from the tool verifier and (decision mode) a fresh-context critic.
- A distinct evidence-gathering step with tools **on by default** — v1's only real evidence came from the one tier where web tools were granted.
- Mechanical caps on concurrent provider calls; tool-call allowances follow each provider's enforcement point, including Codex's after-start observation.
- Summarise between stages; never inline all priors (v1's `E2BIG`).
- Log tokens and wall-clock per call from the first commit.
- Pre-registered evaluation before adopting a change to the engine — as a script and a fixture set, not a driver code path.

## 7. What v1 had that v2 drops

| v1 | v2 | Evidence |
|---|---|---|
| 7-stage spine, 5-outcome gates | 5 phases, 2 touchpoints | A report has no kill/park/spin-off semantics worth a state machine; cards were rubber-stamped |
| 5 fixed personas → best-of-N | Fan out over *questions*; one-shot write | +0.10 at ~5× cost, n=3; margins within noise; every product converges writing in one shot |
| Model-based verify, tools off | URL liveness + quote match tool | Fabricated URLs are the dominant trust failure; a tool fixes them |
| Difficulty classifier (separate model) | Tier proposed by the intake call, shown, overridable | Same decision, zero cost, correctable |
| 12-subagent cap, codex pools, host slots | ≤4 researchers, 1 optional critic, mechanical tool-call cap | Beyond 3–4 researchers the marginal claim is a duplicate |
| Cross-family separation as a hard rule | Tool verifier always; cross-family critic optional | Soundness attaches to the verifier |
| Knowledge ledger + handoff bundle (two sinks) | One ledger; exports are views of it | v1's ledger was write-only |
| Regex trailers (`VERDICT:`/`SCORE:`/`CARD:`) | zod schemas → structured output | Fail-loud parsing of prose is the wrong tool |
| v1's build-process scaffolding and dogfood harness | Gone; v1 archived under a tag | Build-process scaffolding, not product |

## 8. Build plan

Each milestone becomes an issue under #3. Each ends with something runnable.

| M | Deliverable | Proves |
|---|---|---|
| **M0** Skeleton | v1 stays in the private history; new monorepo (`core`, `providers`, `cli`); `ModelClient` interface + Agent SDK adapter with per-call usage/time logging; SQLite run store; event stream; `theoria run --brief … --mode research --tier quick` headless → Markdown | The provider boundary and cost logging work |
| **M1** The loop | Intake → clarify (CLI prompts for now) → plan → research → verify → write; research mode; tiers; novelty stop; tool verifier; golden-run fixtures | Thorough output within budget; stop rules behave |
| **M2** GUI | Loopback server, screens 1–6, SSE progress, decision-card modal, pause/stop | The two-touchpoint UX |
| **M3** Export | Human TXT/MD/PDF via Playwright; AI JSON bundle + `llms.md`; copy / save-to-file; per-claim exclude + notes | Screen 7 |
| **M4** Decision mode | Criteria confirmation; MADR record; premortem critic; decision-card triggers | Decisions, not just reports |
| **M5** Hardening | codex adapter (subscription) as critic leg and per-role escape hatch; prior-findings cache keyed on question fingerprint; packaging (npm global, AUR) | A subscription-only fallback if the SDK policy changes; saves usage on repeat topics |

Calibration after M1 and M4, bottom-up: a fixed set of real briefs, each run at increasing budget steps (smallest first), recording tokens, time, stop reason and a hand quality grade per step. The step where gains stagnate sets the tier ceiling; the spread across the last steps is the accepted variance.

## 9. Decisions taken (2026-09-20, owner)

1. **Repo layout.** v1 stays in the private history. The first card (THEO-1, M0) replaces the v1 tree on `main`.
2. **Model access.** *(Superseded by 0031: four providers, the user's choice per role; the no-key default stands.)* **Subscription only — no API keys anywhere.** Claude Agent SDK on the Claude plan; the provider layer strips API-key variables from child environments. Personal-plan SDK use is permitted; the only risk is Anthropic resuming its paused plan to bill SDK usage from a separate monthly credit, in which case runs count against that allowance instead. Roles can be re-pointed at the codex subscription adapter through `ModelClient`; there is no per-token billing path and none will be added.
3. **Cross-vendor critic.** The `codex exec` (subscription) adapter is built in M5: critic leg available, off by default; also the only alternative provider for any role.
4. **Models.** Every role runs on Opus 5 by default; the user picks a provider per role (0031 supersedes this as product policy).

Everything else in this document is a recommendation the build follows unless told otherwise.
