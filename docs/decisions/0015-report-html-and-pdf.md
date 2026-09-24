# 0015 — One Markdown renderer on the server; PDF from the same HTML, one Chromium per export

Date: 2026-09-21. Source: THEO-16 (#44), M3b. Binding.

**Decision.** The report's Markdown is rendered once, on the server, with `marked` (`packages/gui/src/
report-html.ts`); the page receives `reportHtml` in the progress payload and the PDF prints the same renderer's output —
of the human export's Markdown, whose appendix is filtered by the review's exclusions and gains the Notes
section — with the print stylesheet through Playwright's Chromium — the one `playwright install chromium` provides for the
browser tests — launched per export and closed after (exports are rare and take about half a second). Raw
HTML in the model's report is escaped before rendering: `marked` does not sanitise and a sanitiser would be a
third dependency.

**Why.** §4: what was reviewed is what is exported. One renderer with one caller, nothing shipped to the
browser, and model output kept inert on the loopback page.

**Consequence.** `playwright` is a dependency of `packages/gui`; M5's packaging must ship or install the
browser. Cross-platform launch of the GUI is packaging's too (M2 audit R10).
Amended by THEO-80 (#172, 2026-09-24): the Markdown renderer keeps only `http`, `https` and `mailto` links and `http(s)`/`data:image` images; any other scheme renders as text, so a model-written `javascript:` link cannot run in the app's origin. The PDF is chmodded 0600 after Playwright writes it.
