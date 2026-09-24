# 0011 — The GUI is a loopback server with a per-launch token, one run at a time, SSE read from the store

Date: 2026-09-20. Source: THEO-8 (#32), M2a. Binding.

**Decision.** `packages/gui` serves plain HTML/CSS/JS (no framework, no bundler, no runtime dependency) on
`127.0.0.1` only, at a free or chosen port, and every request carries the per-launch token from the URL
`theoria open` prints; a request without it is 401. The server idles out after 30 minutes without a request
or an open SSE stream. It admits **one active run at a time**, because the `ModelClient` event stream carries
no run id; a new run may replace one parked at confirmation (the superseded run is rejected and recorded
`failed`), never one that is executing. `/runs/:id/events` streams the run's stored `ModelEvent`s (0005),
replayed from the store first, then polled from it on a short interval — the persisted log is the one
ordering source. The page keeps the run id in its URL from the moment intake parks, so a reload returns to the run: a parked
Clarify or Plan shows again — the event stream re-sends the shaped intake on connect, and the browser's
`history.state` keeps which step it was on and its answers (THEO-53, #118; before it a reload during Clarify or
Plan started over). `RunDeps.confirm`
replaced `clarify`: it returns the answers, the edited question tree and the tier; `audience` is a column on
`runs` (default `human`). The plan screen's call estimate is `rounds × (researchers + 1) + 3` from the tier
knobs; only the time strings are data.

**Why.** Zero build and zero compositor risk (§4): the user's own browser on loopback. One run at a time is the
smallest correct answer while events have no run id; a per-run client is M2's later cards' problem if they need
it.

**Consequence.** THEO-9's progress and THEO-10's decision card ride the same server and SSE; export (M3) reads
`audience` from the row. User-caused errors are 400 with a message, system errors one stderr line and 500.

**Amended 2026-09-21 (THEO-50, #113).** The running server is discoverable: `theoria open` writes
`<data dir>/server.json` — `{ url, pid, startedAt }`, mode 0600, the exclusive-create flag — once it listens,
and removes it on close only when the file's `pid` is its own; before starting, it reads the file and, when
`GET /api/status?token=…` answers 200 within a second, opens the browser at that URL and exits without a second
server (a stale file is removed; two concurrent opens settle on one server through the exclusive create).
`GET /api/status` reports the run this server executes or holds for the user — `id`, the brief's first line,
`mode`, `tier`, `stage`, `round`, `waiting` (`clarify`, `plan`, `card` or null), `spend`, `startedAt` — and up to
five recent runs. The Omarchy bar plugin (`omarchy-theoria`) is its consumer; `theoria open` is the other.

**Amended 2026-09-21 (THEO-53, #118).** `theoria open` on a live server lands on the current run
(`/?run=<id>&token=…`) when `/api/status` reports one; `?brief=<text>` on the page URL prefills the New run
screen and submits nothing — the bar plugin's brief box hands a brief to the app this way.

**Amended 2026-09-22 (THEO-58, #128; 0032).** The page URL carries no token any more: `theoria open` and the bar
plugin (`omarchy-theoria`) open a one-time `/open/<code>` link from `POST /api/open`, which sets the session
cookie and redirects to `/`, `/?run=<id>` or `/?brief=<text>`. `server.json`'s `url` and `GET /api/status?token=…`
are unchanged.
Amended by THEO-80 (#172, 2026-09-24): `server.json` carries a random `instanceId`; an unauthenticated `GET /api/status` returns only that id, and `theoria open` sends its bearer token only to a loopback URL whose id matches. Three failed probes of an unchanged record from a live PID mean it is stale: the opener replaces it and serves. A record that changes mid-probe gets its own bounded probe. The plugin's `?token=` status call is unchanged.
