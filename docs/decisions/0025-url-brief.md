# 0025 — A URL as the brief

Date: 2026-09-21. Source: THEO-33 (#78), closing proposal §2 screen 1. Binding.

**Decision.** A brief that is a single `http(s)://` URL is fetched by the verifier's own fetcher (its
timeout, user agent and tag-stripping — one HTTP client in the engine, `FETCH_TIMEOUT_MS` shared; since THEO-72 that client is `fetchPage` in `packages/providers/src/page-fetch.ts`), and the
brief becomes "Brief from <url>:\n\n<page text, at most 20,000 characters>" with the page's case kept; the
matching normalisation of 0008 is applied by the verifier on its own side only. The URL is the brief's first line and nothing
else keeps it (THEO-36 removed the `brief_source` column nobody read). An unreachable URL is a 400 naming the URL
and the status at the server and a message at the CLI; the New run placeholder says a URL is accepted.

**Why.** §2 promised text, file or URL; the verifier already had the fetch contract THEO-8 waited for.

**Consequence.** Pages behind logins or scripts yield their static text only; that is the reader's problem
to notice in the brief shown on the Plan screen.

**Amended 2026-09-23 (THEO-72 #156).** The verifier now fetches every model-cited URL through `publicFetch` — the
public-address guard (DNS-resolved, loopback, private and link-local refused on every redirect and meta-refresh
hop) — because a model or an injected page chooses those URLs. The brief URL is the user's own choice and keeps the
plain fetcher, so a brief may name a page on the user's own network. Both still go through `fetchPage` (timeout, user
agent, size cap, tag-stripping); only the transport differs.
Amended by THEO-75 (#163, 2026-09-23): the public-address rule covers Claude's `WebFetch` and Gemini's `web_fetch` (the hook denies every other Gemini tool), and refuses IPv6 multicast and private IPv4 embedded in IPv4-compatible, NAT64 and 6to4 forms.
Amended by THEO-79 (#171, 2026-09-24): Claude's built-in `WebFetch` is disallowed; the model fetches through an in-process `fetch_page` tool on `fetchPage` over `publicFetch` (every hop pinned, body and result capped). Gemini's `web_fetch` is denied outright: the CLI fetches on its own, where no pin or cap can reach. Page text drops `<script>`, `<style>` and `<noscript>` contents, so a quote hidden there cannot verify.
