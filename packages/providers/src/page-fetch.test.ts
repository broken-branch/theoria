import { createServer, type Server } from "node:http";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, expect, it } from "vitest";
import { fetchPage, publicAddress, publicFetch } from "./page-fetch.ts";

let server: Server;
let origin: string;
let requests: string[];

beforeAll(async () => {
  server = createServer((request, response) => {
    const path = request.url ?? "/";
    requests.push(path);
    if (path === "/latest") {
      response.setHeader("content-type", "text/html");
      response.end('<html><head><meta http-equiv="refresh" content="0; url=/post"></head><body>Redirect: click here to be redirected.</body></html>');
    } else if (path === "/post") {
      response.setHeader("content-type", "text/html");
      response.end("<article>Rust 1.98.1 is now available.</article>");
    } else if (path === "/private-loopback") {
      response.setHeader("content-type", "text/html");
      response.end('<meta content="0; url=http://127.0.0.1:3000/secret" http-equiv="refresh">Redirect');
    } else if (path === "/private-network") {
      response.setHeader("content-type", "text/html");
      response.end('<meta http-equiv="refresh" content="0; url=http://10.1.2.3/secret">Redirect');
    } else if (path === "/http-first") {
      response.writeHead(302, { location: "/latest" }).end();
    } else if (path === "/http-to-hops") {
      response.writeHead(302, { location: "/hop/0" }).end();
    } else if (/^\/hop\/\d+$/.test(path)) {
      const hop = Number(path.slice(5));
      response.setHeader("content-type", "text/html");
      response.end(`<meta http-equiv="refresh" content="0; url=/hop/${hop + 1}">Redirect`);
    } else {
      response.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});

const pinnedLocalFetcher: typeof fetch = (input, init) => publicFetch(input, init, (target, _address, requestInit) =>
  fetch(`${origin}${target.pathname}`, requestInit));

it.each(["ff02::1", "::a00:1", "64:ff9b::a00:1", "2002:0a00:0001::1"])("refuses private or multicast IPv6 %s", async (address) => {
  await expect(publicAddress(new URL(`http://[${address}]/`))).rejects.toThrow("private or loopback");
});

it.each(["::808:808", "64:ff9b::808:808", "2002:0808:0808::1"])("allows public embedded IPv4 in %s", async (address) => {
  await expect(publicAddress(new URL(`http://[${address}]/`))).resolves.toBeTruthy();
});

it("sends the installed package version as User-Agent", async () => {
  requests = [];
  let agent = "";
  await fetchPage("https://1.1.1.1/post", (input, init) => {
    agent = new Headers(init?.headers).get("user-agent") ?? "";
    return pinnedLocalFetcher(input, init);
  }, new AbortController().signal, 1000);
  const version = (JSON.parse(readFileSync(new URL("../../cli/package.json", import.meta.url), "utf8")) as { version: string }).version;
  expect(agent).toContain(`Theoria/${version}`);
});

it("removes script, style and noscript contents before extracting page text", async () => {
  const html = '<script>script-only quote</script><style>style-only quote</style><noscript>noscript-only quote</noscript><article>visible quote</article>';
  const text = await fetchPage("https://1.1.1.1/", async () => new Response(html), new AbortController().signal, 1000);
  expect(text).toBe("visible quote");
});

it("refuses a redirect to loopback before the transport sees it", async () => {
  const seen: string[] = [];
  const fetcher: typeof fetch = (input, init) => publicFetch(input, init, async (target) => {
    seen.push(target.href);
    return new Response(null, { status: 302, headers: { location: "http://127.0.0.1/private" } });
  });
  await expect(fetchPage("https://1.1.1.1/", fetcher, new AbortController().signal, 1000)).rejects.toThrow("private or loopback");
  expect(seen).toEqual(["https://1.1.1.1/"]);
});

it("rejects a page one byte over the response cap", async () => {
  await expect(fetchPage("https://1.1.1.1/", async () => new Response("x".repeat(2 * 1024 * 1024 + 1)), new AbortController().signal, 1000))
    .rejects.toThrow("response exceeds 2097152 bytes");
});

it("follows a short HTML meta refresh to the quoted post", async () => {
  requests = [];
  const text = await fetchPage("https://1.1.1.1/latest", pinnedLocalFetcher, new AbortController().signal, 1000);
  expect(text).toContain("Rust 1.98.1 is now available.");
  expect(requests).toEqual(["/latest", "/post"]);
});

it.each(["/private-loopback", "/private-network"])("refuses a meta refresh to a private target from %s", async (path) => {
  requests = [];
  await expect(fetchPage(`https://1.1.1.1${path}`, pinnedLocalFetcher, new AbortController().signal, 1000))
    .rejects.toThrow("private or loopback");
  expect(requests).toEqual([path]);
});

it("counts HTTP and meta refreshes against the same five-hop limit", async () => {
  requests = [];
  await expect(fetchPage("https://1.1.1.1/http-first", pinnedLocalFetcher, new AbortController().signal, 1000))
    .resolves.toContain("Rust 1.98.1 is now available.");
  requests = [];
  await expect(fetchPage("https://1.1.1.1/http-to-hops", pinnedLocalFetcher, new AbortController().signal, 1000))
    .rejects.toThrow("too many redirects");
  expect(requests).toEqual(["/http-to-hops", "/hop/0", "/hop/1", "/hop/2", "/hop/3", "/hop/4"]);
});
