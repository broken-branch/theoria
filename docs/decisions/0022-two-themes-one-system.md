# 0022 — Clearspace (light) and Night desk (dark) are the GUI's two themes, one token system, one toggle

Date: 2026-09-21. Source: THEO-29 (#70, the three mockups on gpt-6-astra) and THEO-30 (#72), the maintainer's
choice at 07:50. Binding.

**Decision.** The GUI's colour, type and spacing are CSS custom properties on `:root`: Clearspace's values
(cool paper, one cobalt accent, a quiet type scale, outline / reading column / evidence sidebar on Review)
by default and Night desk's (charcoal surfaces, soft mint accent, the navigation rail) under
`[data-theme="dark"]`. The theme surrounds the screens and re-implements no control: every id, form,
button and label the page and the browser specs rely on is unchanged, and the rail is the same header
element restyled. One header button names the mode it switches to ("Dark" / "Light"); the first visit
follows `prefers-color-scheme`; the choice is kept per browser in `localStorage` behind try/catch, with no
flash on load. Fonts are local Adwaita Sans and Adwaita Mono with plain fallbacks; no hosted font, no
dependency, no build. A parity spec proves brief → clarify → plan → Run stores the same plan in both modes.
The mockups (`design/mockups/`) stay as the reference; the built screens are captured beside them in
`design/captures/theo-30/`.

**Why.** The maintainer did not like the first visuals; of astra's three directions he chose these two as the
light/dark pair. One token system keeps the two themes one surface.

**Consequence.** Fieldnotes (the parchment direction) is a third theme only if he asks; the mockups'
visual-only tabs, glyphs and "Settings" entry were not built, since no such controls or screen exist.
