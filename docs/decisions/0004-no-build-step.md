# 0004 — No build step: Node 24 runs the TypeScript source

Date: 2026-09-20. Source: THEO-1 (#14), M0. Binding until M5.

**Decision.** Packages' `exports` and `bin` point at `.ts` files; Node 24's type stripping runs the workspace
source directly, including across workspace symlinks. `pnpm check` is `typecheck && lint && test && playwright test`
(the browser run since THEO-8, #32); nothing compiles. Code is written in the erasable subset (`erasableSyntaxOnly`).

**Why.** One fewer moving part in every run and test. Nothing before packaging needs an artifact.

**Consequence.** M5's `npm install -g` packaging will add a build then; it is the first card allowed to.

**Amended by 0020 (THEO-25, #62).** The build step landed: `pnpm build` (`tsc -b`) to `dist/` for the
published package; the workspace's `exports` and `bin` stay on `src/` and every run and test still runs the
source.
