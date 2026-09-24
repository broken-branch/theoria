# 0008 — The verifier is a tool: exact quote inclusion, unreachable means dropped, a mechanical appendix

Date: 2026-09-20. Source: THEO-4 (#21), M1c. Binding.

**Decision.** VERIFY resolves every distinct claim URL once (six in flight, a 10 s timeout, an honest
`User-Agent`) and checks the quote by exact inclusion after the same normalisation on both sides — Unicode NFKC,
lower-cased, typographic quotes and apostrophes to ASCII, every dash to `-`, zero-width characters removed,
whitespace collapsed (THEO-31, #76, after calibration flagged nearly half of all quotes), Markdown backticks
stripped and no whitespace before `.,;:!?)` or after `(` (THEO-40, #92: THEO-39's probe showed half the flagged
quotes were on the page word for word and missed on the space tag-stripping leaves before punctuation, or on
a code span the researcher wrote; the other half were paraphrases or stitched spans, which stay flagged), and the six named character references `&amp; &lt; &gt; &quot; &apos;
&nbsp;` and numeric `&#NNN;`/`&#xHH;` decoded after tag stripping (THEO-49, #110: a React-rendered page serves
every apostrophe as `&#x27;`): no fuzzy match, no HTML parser. The researcher is told to copy 8–40 words exactly as they appear on the page. Any non-2xx response, timeout or fetch failure is
`unreachable` and the claim is dropped; a reachable page without the quote is `quote-missing`, kept at half its
confidence. The writer's prompt carries only the retained claims, each tagged `[verified]` or `[quote-missing]`
with its original confidence; the report's "Citation verification" appendix (counts, flagged and dropped
URLs) is appended mechanically, never by the model. The aggregate — verified, flagged, dropped, elapsed ms —
is a nullable `verification` column on `runs` (migration 004, `RunStore.setVerification`); no `calls` row,
because VERIFY is not a model call.

**Why.** Acceptance comes from a tool, never a scalar: a page either contains the quote
or it does not, and the model cannot omit or soften what the tool found because the appendix does not pass
through it.

**Consequence.** The export (M3) reads the appendix and the `verification` column as they are; a fixture URL
that must be unreachable points at loopback port 9, not the web.
