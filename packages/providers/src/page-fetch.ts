import { lookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { readFileSync } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";

export const MAX_BODY_BYTES = 2 * 1024 * 1024;
function version(): string {
  let directory = import.meta.dirname;
  for (;;) {
    for (const file of [path.join(directory, "package.json"), path.join(directory, "cli", "package.json")]) {
      try {
        const manifest = JSON.parse(readFileSync(file, "utf8")) as { name?: string; version?: string };
        if (manifest.name === "theoria" && manifest.version) return manifest.version;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    const parent = path.dirname(directory);
    if (parent === directory) throw new Error("theoria package version not found");
    directory = parent;
  }
}
const USER_AGENT = `Theoria/${version()} (local research citation verifier)`;

export async function readLimited(response: Response, limit = MAX_BODY_BYTES): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let result = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return result + decoder.decode();
      bytes += value.byteLength;
      if (bytes > limit) throw new Error(`response exceeds ${limit} bytes`);
      result += decoder.decode(value, { stream: true });
    }
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}

function privateAddress(address: string): boolean {
  if (address.toLowerCase().startsWith("::ffff:")) return true;
  if (isIP(address) === 6) {
    const [left, right] = address.split("::");
    const before = left ? left.split(":").map((part) => Number.parseInt(part, 16)) : [];
    const after = right ? right.split(":").map((part) => Number.parseInt(part, 16)) : [];
    const groups = right !== undefined ? [...before, ...Array(8 - before.length - after.length).fill(0), ...after] : before;
    const first = groups[0]!;
    const embedded = (index: number) => `${groups[index]! >> 8}.${groups[index]! & 255}.${groups[index + 1]! >> 8}.${groups[index + 1]! & 255}`;
    if (groups.slice(0, 6).every((group) => group === 0) ||
      (groups[0] === 0x64 && groups[1] === 0xff9b && groups.slice(2, 6).every((group) => group === 0))) {
      return privateAddress(embedded(6));
    }
    if (first === 0x2002) return privateAddress(embedded(1));
    return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80 || (first & 0xff00) === 0xff00;
  }
  const octets = address.split(".").map(Number);
  const [a, b] = octets;
  if (a === undefined || b === undefined) return true;
  return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19));
}

export async function publicAddress(url: URL): Promise<string> {
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error("web fetch requires a public http(s) URL");
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(hostname) ? [hostname] : (await lookup(hostname, { all: true })).map(({ address }) => address);
  if (addresses.length === 0 || addresses.some(privateAddress)) throw new Error("web fetch refused a private or loopback address");
  return addresses[0]!;
}

function pinnedRequest(url: URL, address: string, init: RequestInit): Promise<Response> {
  return new Promise((resolve, reject) => {
    const headers = new Headers(init.headers);
    headers.set("host", url.host);
    const request = (url.protocol === "https:" ? httpsRequest : httpRequest)({
      host: address,
      port: url.port || (url.protocol === "https:" ? 443 : 80),
      path: url.pathname + url.search,
      method: init.method ?? "GET",
      headers: Object.fromEntries(headers),
      ...(url.protocol === "https:" ? { servername: url.hostname.replace(/^\[|\]$/g, "") } : {}),
      signal: init.signal ?? undefined,
    }, (incoming) => {
      const responseHeaders = new Headers();
      for (const [name, value] of Object.entries(incoming.headers)) {
        if (Array.isArray(value)) for (const item of value) responseHeaders.append(name, item);
        else if (value !== undefined) responseHeaders.set(name, value);
      }
      resolve(new Response([204, 205, 304].includes(incoming.statusCode ?? 0) ? null : Readable.toWeb(incoming) as ReadableStream, {
        status: incoming.statusCode ?? 500, headers: responseHeaders,
      }));
    });
    request.on("error", reject);
    request.end();
  });
}

/** Checks and pins each target, including redirect destinations, before the HTTP request. */
export async function publicFetch(
  input: string | URL | Request,
  init: RequestInit = {},
  transport: (url: URL, address: string, init: RequestInit) => Promise<Response> = pinnedRequest,
): Promise<Response> {
  let url = new URL(input instanceof Request ? input.url : input);
  for (let redirects = 0; redirects <= 5; redirects++) {
    const address = await publicAddress(url);
    const response = await transport(url, address, init);
    if (init.redirect === "manual") return response;
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const location = response.headers.get("location");
    await response.body?.cancel();
    if (!location) throw new Error("redirect without location");
    if (redirects === 5) throw new Error("too many redirects");
    url = new URL(location, url);
  }
  throw new Error("too many redirects");
}

function pageText(html: string): string {
  return html.replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ").replace(/<[^>]*>/g, " ").replace(/&(?:amp|lt|gt|quot|apos|nbsp|#\d+|#x[\da-f]+);/gi, (entity) => {
    const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
    const name = entity.slice(1, -1).toLowerCase();
    const decoded = named[name];
    if (decoded !== undefined) return decoded;
    const codePoint = name.startsWith("#x") ? Number.parseInt(name.slice(2), 16) : Number.parseInt(name.slice(1), 10);
    return Number.isInteger(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : entity;
  }).replace(/\s+/g, " ").trim();
}

function metaRefreshTarget(html: string): string | undefined {
  if (pageText(html).length >= 200) return undefined;
  const first4Kb = Buffer.from(html).subarray(0, 4096).toString("utf8");
  for (const tag of first4Kb.match(/<meta\b[^>]*>/gi) ?? []) {
    const attributes = new Map<string, string>();
    for (const match of tag.matchAll(/\b(http-equiv|content)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
      attributes.set(match[1]!.toLowerCase(), match[2] ?? match[3] ?? match[4]!);
    }
    if (attributes.get("http-equiv")?.toLowerCase() !== "refresh") continue;
    const content = attributes.get("content") ?? "";
    const target = /^\s*\d+(?:\.\d+)?\s*;\s*url\s*=\s*(.*?)\s*$/i.exec(content)?.[1];
    if (target) return target.replace(/^(?:"([\s\S]*)"|'([\s\S]*)')$/, (_match, double: string | undefined, single: string | undefined) => double ?? single ?? "");
  }
  return undefined;
}

export class PageFetchError extends Error {
  constructor(url: string, reason: string) { super(`could not fetch ${url}: ${reason}`); }
}

export async function fetchPage(url: string, fetcher: typeof globalThis.fetch, signal: AbortSignal, timeoutMs: number): Promise<string> {
  try {
    const fetchSignal = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
    let target = new URL(url);
    for (let redirects = 0; redirects <= 5; redirects++) {
      const response = await fetcher(target, { headers: { "User-Agent": USER_AGENT }, signal: fetchSignal, redirect: "manual" });
      const httpRedirect = [301, 302, 303, 307, 308].includes(response.status);
      if (httpRedirect) {
        const location = response.headers.get("location");
        await response.body?.cancel();
        if (!location) throw new Error("redirect without location");
        if (redirects === 5) throw new Error("too many redirects");
        target = new URL(location, target);
        continue;
      }
      if (!response.ok) throw new Error(String(response.status));
      const html = await readLimited(response);
      const text = pageText(html);
      const location = response.headers.get("content-type")?.toLowerCase().includes("text/html") ? metaRefreshTarget(html) : undefined;
      if (!location) return text;
      if (redirects === 5) throw new Error("too many redirects");
      target = new URL(location, target);
    }
    throw new Error("too many redirects");
  } catch (error) {
    if (signal.aborted) throw error;
    throw new PageFetchError(url, error instanceof Error ? error.message : String(error));
  }
}
