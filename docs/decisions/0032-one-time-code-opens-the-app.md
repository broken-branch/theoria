# 0032 — A one-time code opens the app; the launch token never enters an argv or a page URL

Date: 2026-09-22. Source: THEO-58 (#127, PR #128, merged abdebee), from the Omarchy marketplace's security review of the bar plugin
(`omacom/omarchy-plugin-marketplace#8106`: the token in `omarchy-launch-webapp`'s argv) and the maintainer's rule the same
morning ("we need better reviews"). Binding; amends 0011 (the page URL `theoria open` lands on) and 0020 (the launcher).

**Decision.** The launch token stays what it was — random per server, written to `server.json` at mode 0600, the
credential of `curl` and the CLI (`?token=` or `Authorization: Bearer`). It no longer reaches a browser. The
server also holds a session secret for its lifetime, set as an `HttpOnly; SameSite=Strict; Path=/` cookie, and
serves the page, its assets, its fetches and its event streams under that cookie alone: nothing in `packages/gui`
carries `token=` any more. The handoff between the two is `POST /api/open` (token-authorized; body `{ run? }` or
`{ brief? }`), which answers a one-time `/open/<code>` URL — 24 random bytes, single use, 60 seconds — whose `GET`
consumes the code, sets the cookie and redirects to the home screen, the run or the prefilled brief. A request
carrying a foreign `Origin` is refused before authentication, so a page on another origin cannot ride the cookie.
`theoria open` mints the code in-process (a fresh server locally, a reused one over the API) and hands the browser,
Chromium's `--app=`, `xdg-open` or `omarchy-launch-webapp` only that URL. The bar plugin does the same through
`curl` with the token on stdin (BAR-4). Version 2.2.0: the plugin requires it.

**Shape kept.** `GuiServer.url` and `server.json` stay token-bearing discovery URLs;
`GuiServer.openUrl(target)` (in `packages/gui/src/open.ts`) is the only minting surface; one session secret per
server lifetime, independent codes bound to relative targets; the handler validates and 404s, the minter only
sweeps, creates and records; the browser specs enter through `e2e/open.ts`, the same flow as a user.

**Why.** A process argument is readable by every local account on a default Linux; the same is true of a URL a
launcher receives. A code that is consumed by the first request and dead after a minute is worth nothing to a
reader of `/proc`. The fix lives in the server because every client (the CLI, the plugin, a future one) had the
same exposure; fixing each client would repeat it.

**Left for a later card (the review's pre-existing finding).** `reusableServer` sends the token to whatever answers
on the port `server.json` names without checking the saved `pid` is alive; a stale file plus a local squatter on that
port could receive it. THEO-59.

**Review rule kept from this card.** A security finding is reviewed as a class over the whole surface, not as the
lines a brief cites.
