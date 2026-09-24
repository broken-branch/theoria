# 0020 — Packaging: one published package, `tsc` to `dist/`, `theoria doctor`, the launcher

Date: 2026-09-21. Source: THEO-25 (#62), M5c. Binding; amends 0004 (the build step arrives here).

**Decision.** The published package is one package, `theoria` 2.0.0: `pnpm build` runs `tsc` to `dist/` for
every workspace package, and the pack step copies the libraries under `dist/<name>/` and rewrites the
`@theoria/*` specifiers to relative paths (one regex over `from "@theoria/<name>"`, the only form the
emitted JS contains), because `npm install -g` creates every non-bundled workspace dependency's directory
empty. The workspace's `exports` and `bin` stay on `src/` (Node 24 type stripping, 0004) and the package's
point at `dist/`; `.d.ts` files are not shipped. The workspace libraries stay at `0.0.0`, unpublished. CI's
`check` job runs the build. `packaging/aur/PKGBUILD` wraps the npm registry tarball (`sha256sums` `SKIP`
until the maintainer publishes). `theoria doctor` checks Node ≥ 24, Playwright's Chromium, `claude` (and `codex`
when settings name it) by the CLIs' exit status, and the data directory; one line per check, exit 1 on any
`fix:`. `theoria open` opens the system browser on Linux, macOS and Windows, and `--app` opens Playwright's
Chromium with `--app=<url>` and a profile under `$THEORIA_HOME/chromium`.

*Amended by THEO-45 (#102), the maintainer 2026-09-21 15:50: "proper software that's installed … do it how they have
Basecamp installed."* `theoria install` writes the launcher the way Omarchy's web apps are installed —
`~/.local/share/applications/Theoria.desktop` with `Exec=theoria open --app` and a 256×256 icon under
`~/.local/share/icons/hicolor/`, through `omarchy-webapp-install` when it is on `PATH` and by hand otherwise;
`theoria uninstall` removes both; `doctor` warns (`warn:`, exit 0) until it is done. On a host with
`omarchy-launch-webapp`, `--app` opens the user's default browser in app mode under `uwsm` instead of
Playwright's Chromium. Closing the window no longer kills a run in flight: idle shutdown waits for the active
run to settle. The icon is `packaging/icon.svg` → `icon.png`: the header mark in Night desk colours (THEO-48).

**Why.** §4: `npm install -g theoria`, AUR later; 0004 allowed exactly one card to add a build.

**Consequence.** Publishing to npm and the AUR is the maintainer's; `README.md` is the user's document.
