# Theoria: three visual directions

Six static 1440 × 900 studies for the maintainer's selection, covering New run and Review.
Open each direction's `index.html` directly: New run is first, Review is below it
(or use `#review`). Controls are visual only; there is no page JavaScript,
framework, server, new dependency, or change to the production GUI.

| Direction | Idea | Screenshots |
| --- | --- | --- |
| Clearspace · light | White space, cool paper, and one cobalt accent. A quiet hierarchy keeps the brief and evidence in focus. | [New run](light-new-run.png) · [Review](light-review.png) |
| Night desk · dark | Charcoal surfaces and a soft mint accent, anchored by a persistent navigation rail. A more compact reading desk keeps evidence close to the report. | [New run](dark-new-run.png) · [Review](dark-review.png) |
| Fieldnotes · parchment | Faded paper, ochre ink, and prominent serif headings, laid out with modern spacing. Original inline SVG drawings of a small winged creature, an owl, and a climbing vine inhabit the margins without interrupting the report. | [New run](parchment-new-run.png) · [Review](parchment-review.png) |

## Capture

From the repository root, with its existing dependencies and Playwright Chromium installed:

```sh
node design/mockups/shoot.ts
```

The foreground script opens local files, waits for fonts, and captures each screen
at 1440 × 900, device scale 1. It closes Chromium even if a capture fails.
No network or model calls are involved. The pages share `style.css` to keep content
spacing comparable; each direction is its own hand-written static HTML document.

Fonts are local **Adwaita Sans**, **Adwaita Mono**, and **C059** (parchment headings).
Fallbacks are Arial, monospace, and Georgia respectively. These screenshots use the
named fonts installed where they were captured; reproducing on a machine with only the
fallbacks may change line wrapping. No hosted fonts or raster artwork are used.
The parchment grain is an SVG turbulence filter embedded in CSS; creatures and
vine are inline SVG paths, drawn specifically for this study.

## Content provenance and illustrative states

The brief is “Should a small team adopt pnpm workspaces?” from
`fixtures/m1-calibration/briefs.md`; the two-to-five-package TypeScript context is
from `fixtures/m1-scope.json`. Report paragraphs are condensed from claims in
`fixtures/m1-research/round-1.json` and `round-2.json`: strict dependency access,
`workspace:*`, `onlyBuiltDependencies`, and `approve-builds`. The unresolved
hoisting question comes from the scope and the research's empty claim results.
Source labels correspond to those fixtures' pnpm URL paths.

These are designed report excerpts, not the output of an actual run.
The fixtures use unreachable loopback URLs, and `fixtures/m1-write.json` describes
the resulting empty verification. To show all three required badge treatments,
C1 is illustrated as verified, C5 as quote-missing, and C2 as dropped. The sidebar
shows three of the six distinct recorded claims. C2 is omitted from the report;
C5's unconfirmed Sharp example is also kept out of the report prose. The round-limit
stop, 91,000 tokens, 5m 20s, and $0.72 estimate are illustrative display values,
not measured usage. Each screenshot identifies itself as a static study with
illustrative verification and usage.

## Scope

Clearspace and Night desk were applied in THEO-30 (0022); the built screens are captured
in `design/captures/theo-30/`. Fieldnotes is unbuilt.
No tests are added: the six screenshots are this card's deliverable. ESLint's
existing ignore list excludes `design/mockups/` in one added entry because its
typed project service otherwise picks up the manual capture script outside the
root TypeScript include paths. No other shared configuration is changed.
