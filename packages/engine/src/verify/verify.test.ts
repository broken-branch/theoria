import { createServer, type Server } from "node:http";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import type { Claim } from "@theoria/core";
import type { publicFetch as PublicFetch } from "@theoria/providers";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { verifyClaims } from "./index.ts";

vi.mock("@theoria/providers", async (importOriginal) => {
  const actual = await importOriginal<{ publicFetch: typeof PublicFetch }>();
  return {
    ...actual,
    publicFetch: (input: string | URL | Request, init: RequestInit = {}) => {
      const target = new URL(input instanceof Request ? input.url : input);
      if (target.hostname !== "1.1.1.1" && target.hostname !== "10.1.2.3") return actual.publicFetch(input, init);
      return actual.publicFetch(input, init, (url, _address, requestInit) => fetch(`${origin}${url.pathname}`, requestInit));
    },
  };
});

let server: Server;
let origin: string;
const requests = new Map<string, { count: number; userAgent: string | undefined }>();
let activeRequests = 0;
let maxActiveRequests = 0;

beforeAll(async () => {
  server = createServer((request, response) => {
    const url = request.url ?? "/";
    const previous = requests.get(url);
    requests.set(url, { count: (previous?.count ?? 0) + 1, userAgent: request.headers["user-agent"] });
    if (url === "/ok") {
      response.end("<html><body>the <strong>quoted</strong> span is\n here.</body></html>");
    } else if (url === "/markdown-code") {
      response.end("<p>Use claude -p and /model.</p>");
    } else if (url === "/punctuation-spacing") {
      response.end("<p>Run <code>claude -p</code>, and continue (<em>carefully</em>).</p>");
    } else if (url === "/typography") {
      response.end("<p>She said \u201cit\u2019s here\u201d \u2013 the span, on\u00a0one\u200bline, in Title Case\u2026</p>");
    } else if (url === "/entities") {
      response.end('<p>It&#x27;s R&amp;D at AT&#38;T,&nbsp;&quot;done&quot;</p>');
    } else if (url === "/releases") {
      response.end("<table><tr><td>sept. 3</td><td>announcing rust 1.98.1</td></tr></table>");
    } else if (url === "/pipe") {
      response.end("<p>sept. 3 | announcing rust 1.98.1</p>");
    } else if (url === "/missing") {
      response.end("<p>A page without the evidence.</p>");
    } else if (url === "/nearest") {
      response.end(`<p>${"l".repeat(80)} alpha beta gamma delta actual ending ${"r".repeat(80)}</p>`);
    } else if (url === "/slow") {
      setTimeout(() => response.end("the quoted span is here"), 100);
    } else if (url === "/public-stub") {
      response.setHeader("content-type", "text/html");
      response.end(`<meta http-equiv="refresh" content="0; url=${origin}/secret">Redirect`);
    } else if (url === "/secret") {
      response.end("the quoted span is here");
    } else if (url.startsWith("/concurrency/")) {
      activeRequests++;
      maxActiveRequests = Math.max(maxActiveRequests, activeRequests);
      setTimeout(() => {
        activeRequests--;
        response.end("the quoted span is here");
      }, 20);
    } else {
      response.writeHead(404).end("not found");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  origin = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
});

function claim(path: string, quote = "the quoted span is here", confidence = 0.8): Claim {
  return {
    text: `Claim from ${path}`,
    url: `${origin}${path}`,
    quote,
    confidence,
    sub_question: 1,
    load_bearing: true,
    primary: false,
  };
}

// A page on this loopback server is fetched well inside two seconds even on a loaded runner; 25 ms was not, and a cold
// first fetch then read as "unreachable". Only the timeout test below asks for a deadline shorter than its page.
const options = (timeoutMs = 2_000) => ({ signal: new AbortController().signal, timeoutMs, fetch: globalThis.fetch });

describe("verifyClaims", () => {
  it("marks a claim verified when its exact quote is present after tags and whitespace are normalised", async () => {
    const result = await verifyClaims([claim("/ok")], options());
    expect(result.claims[0]?.verification).toBe("verified");
  });

  describe("normalises both sides before the quote must appear whole", () => {
    const verified = async (quote: string) => (await verifyClaims([claim("/typography", quote)], options())).claims[0]?.verification;

    it("typographic quotes and apostrophes match their ASCII forms", async () => {
      expect(await verified("she said \"it's here\"")).toBe("verified");
    });

    it("an en dash matches a hyphen", async () => {
      expect(await verified("here\u201d - the span")).toBe("verified");
    });

    it("non-breaking and zero-width spaces match a space", async () => {
      expect(await verified("on one line")).toBe("verified");
    });

    it("case does not matter", async () => {
      expect(await verified("in title case")).toBe("verified");
    });

    it("an ellipsis character matches three dots", async () => {
      expect(await verified("title case...")).toBe("verified");
    });

    it("Markdown code spans verify (fails if the backtick replacement is deleted)", async () => {
      const result = await verifyClaims([claim("/markdown-code", "Use `claude -p` and `/model`.")], options());
      expect(result.claims[0]?.verification).toBe("verified");
    });

    it("tag spacing around punctuation verifies (fails if either punctuation-space replacement is deleted)", async () => {
      const result = await verifyClaims([claim("/punctuation-spacing", "claude -p, and continue (carefully)")], options());
      expect(result.claims[0]?.verification).toBe("verified");
    });

    it("HTML character references verify (fails if entity decoding is deleted)", async () => {
      const result = await verifyClaims([claim("/entities", `It's R&D at AT&T, "done"`)], options());
      expect(result.claims[0]?.verification).toBe("verified");
    });

    it("a rendered table-cell pipe matches whitespace in page text", async () => {
      const result = await verifyClaims([claim("/releases", "Sept. 3 | Announcing Rust 1.98.1")], options());
      expect(result.claims[0]?.verification).toBe("verified");
    });

    it("a page's own pipe matches whitespace in a quote", async () => {
      const result = await verifyClaims([claim("/pipe", "Sept. 3 Announcing Rust 1.98.1")], options());
      expect(result.claims[0]?.verification).toBe("verified");
    });
  });

  it("flags a missing quote and halves its confidence", async () => {
    const result = await verifyClaims([claim("/missing", "not on this page", 0.8)], options());
    expect(result.claims[0]).toMatchObject({ verification: "quote-missing", confidence: 0.4, originalConfidence: 0.8 });
  });

  it("returns the window around the longest matching prefix (fails if the prefix search stops one word earlier)", async () => {
    const result = await verifyClaims([claim("/nearest", "alpha beta gamma delta expected ending")], options());
    expect(result.claims[0]).toMatchObject({
      verification: "quote-missing",
      nearest: `${"l".repeat(59)} alpha beta gamma delta actual ending ${"r".repeat(45)}`,
    });
  });

  it('returns "" when no three-word prefix matches (fails if the minimum is changed to two words)', async () => {
    const result = await verifyClaims([claim("/missing", "a page absent evidence")], options());
    expect(result.claims[0]).toMatchObject({ verification: "quote-missing", nearest: "" });
  });

  it("drops a claim whose page returns 404", async () => {
    const result = await verifyClaims([claim("/404")], options());
    expect(result.dropped[0]?.verification).toBe("unreachable");
  });

  it("drops a claim whose page exceeds the timeout", async () => {
    // /slow answers after 100 ms.
    const result = await verifyClaims([claim("/slow")], options(25));
    expect(result.dropped[0]?.verification).toBe("unreachable");
  });

  it.each(["127.0.0.1", "10.1.2.3"])("drops a claim at %s before requesting the private host", async (host) => {
    requests.clear();
    const url = `http://${host}:${new URL(origin).port}/secret`;
    const result = await verifyClaims([{ ...claim("/secret"), url }], { signal: new AbortController().signal });
    expect(result.counts).toEqual({ verified: 0, flagged: 0, dropped: 1 });
    expect(result.dropped[0]).toMatchObject({ url, verification: "unreachable" });
    expect(requests.size).toBe(0);
  });

  it("drops a public page that meta refreshes to loopback without requesting the destination", async () => {
    requests.clear();
    const result = await verifyClaims([{ ...claim("/secret"), url: "https://1.1.1.1/public-stub" }],
      { signal: new AbortController().signal });
    expect(result.counts).toEqual({ verified: 0, flagged: 0, dropped: 1 });
    expect(requests.get("/public-stub")?.count).toBe(1);
    expect(requests.has("/secret")).toBe(false);
  });

  it("fetches a shared URL once and identifies itself honestly", async () => {
    requests.clear();
    const result = await verifyClaims([claim("/ok"), claim("/ok", "quoted span")], options());
    expect(result.counts).toEqual({ verified: 2, flagged: 0, dropped: 0 });
    const version = (JSON.parse(readFileSync(new URL("../../../cli/package.json", import.meta.url), "utf8")) as { version: string }).version;
    expect(requests.get("/ok")).toEqual({ count: 1, userAgent: `Theoria/${version} (local research citation verifier)` });
  });

  it("allows at most six page fetches in flight", async () => {
    maxActiveRequests = 0;
    await verifyClaims(
      Array.from({ length: 7 }, (_, index) => claim(`/concurrency/${index}`)),
      // No fetch may time out here: an aborted one frees a slot while the server still counts it in flight.
      options(),
    );
    expect(maxActiveRequests).toBe(6);
  });
});
