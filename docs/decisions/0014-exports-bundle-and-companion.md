# 0014 — Exports: one zod schema each, stable claim and source ids, one artifact per Copy

Date: 2026-09-21. Source: THEO-15 (#43), M3a. Binding.

**Decision.** Every export is built by the server from the run row, never from the page, and validated by
its own zod schema in `packages/core/src/export.ts`: the `theoria-research-bundle` JSON (schema-versioned,
§5's fields, `integrity` = SHA-256 of the body) and the `report.llms.md` companion (headings, claims, links,
no prose; every interpolated string has its whitespace collapsed so the companion always passes its own
schema). Claim ids are positional (`c1…`) in the persisted verification order and keep their gaps when a claim
is excluded, so a saved control keeps addressing the same evidence; sources are keyed by URL **and** quote,
one source per verified quote with its own `quote_sha256`; `default_taken` records whether intake's default
was kept. Per-claim *Exclude from export* and *Note* live in one JSON column (`runs.claim_notes`, migration
006): an excluded claim leaves the bundle, the companion and the report's appendix; a note goes into the
bundle word for word and into the human export's "Notes" section, including notes on dropped claims. Copy
delivers exactly one artifact — Human the selected text, AI and Both the bundle JSON alone; Save writes the
human file, the bundle and the companion beside it under the typed base name (`~/` expanded, extension by
format). A run that is not `done` cannot be exported (409); an unwritable path is a 400 naming the path.

**Why.** §5: the value is the claim → source → verification triple, so a source must carry the quote its
claim cites; a clipboard holds one thing; and every export is a schema, never prose parsing (AGENTS.md).

**Consequence.** Source `title` is the URL's hostname, `accessed_at` is the run's finish time (the fetch time is
not persisted), `liveness` is always `live` (a dropped claim never reaches `sources`), and
`assumptions` is empty until a run persists it; `contradictions[]` holds the decision record's settled
contradictions in decision mode and is empty in research mode (0017). The companion is `<name>.llms.md`
beside the human file (M3 audit D1). PDF and the full Markdown renderer are THEO-16's.
Amended by THEO-80 (#172, 2026-09-24): exported files are written 0600 and the directories the export creates 0700, like the run store.
