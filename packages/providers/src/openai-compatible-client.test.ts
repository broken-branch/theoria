import { createServer, type RequestListener, type Server, type ServerResponse } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { readSettings, type ModelEvent, type Settings } from "@theoria/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { OpenAiCompatibleClient } from "./openai-compatible-client.ts";
import { publicFetch } from "./page-fetch.ts";

let server: Server | undefined;
afterEach(async () => {
  delete process.env.THEORIA_TEST_OPENROUTER_KEY;
  if (server !== undefined) await new Promise<void>((resolve, reject) => server!.close((error) => (error ? reject(error) : resolve())));
  server = undefined;
});

async function serve(handler: RequestListener): Promise<string> {
  server = createServer(handler);
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
}

const limits = { inactivityTimeoutMs: 10_000, hardTimeoutMs: 10_000 };
const request = {
  role: "writer" as const,
  system: "Answer accurately.",
  prompt: "Is it working?",
  effort: "high" as const,
  signal: new AbortController().signal,
};

function settings(baseUrl: string, apiKeyEnv?: string, effort?: "low" | "medium" | "high" | "xhigh" | "max", maxOutputTokens?: number): Settings {
  return {
    roles: {
      writer: { provider: "openai-compatible", model: "test-model", baseUrl, ...(apiKeyEnv ? { apiKeyEnv } : {}), ...(effort ? { effort } : {}), ...(maxOutputTokens ? { maxOutputTokens } : {}) },
    },
  };
}

function send(outgoing: ServerResponse, content: string | null, usage?: unknown): void {
  outgoing.setHeader("content-type", "text/event-stream");
  outgoing.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`);
  if (usage !== undefined) outgoing.write(`data: ${JSON.stringify({ choices: [], usage })}\n\n`);
  outgoing.end("data: [DONE]\n\n");
}

describe("OpenAiCompatibleClient", () => {
  it("returns schema-validated output and logs the endpoint's usage", async () => {
    let seen: { url: string | undefined; authorization: string | undefined; body: Record<string, unknown> } | undefined;
    const baseUrl = await serve((incoming, outgoing) => {
      let body = "";
      incoming.setEncoding("utf8").on("data", (chunk) => (body += chunk)).on("end", () => {
        seen = {
          url: incoming.url,
          authorization: incoming.headers.authorization,
          body: JSON.parse(body) as Record<string, unknown>,
        };
        send(outgoing, JSON.stringify({}), { prompt_tokens: 41, completion_tokens: 7 });
      });
    });
    const client = new OpenAiCompatibleClient(settings(baseUrl, undefined, "max"), limits);
    const events: ModelEvent[] = [];
    client.events.on("event", (event) => events.push(event));

    const completion = await client.complete({ ...request, schema: z.object({ answer: z.string().optional() }) });

    expect(completion.output).toEqual({});
    expect(completion.usage).toEqual({ inputTokens: 41, outputTokens: 7, costUsdEstimate: 0 });
    expect(seen).toMatchObject({
      url: "/v1/chat/completions",
      body: {
        model: "test-model",
        messages: [
          { role: "system", content: "Answer accurately." },
          { role: "user", content: "Is it working?" },
        ],
        response_format: { type: "json_schema", json_schema: { name: "writer", strict: false } },
        reasoning_effort: "high",
        stream: true,
        stream_options: { include_usage: true },
      },
    });
    expect(seen!.authorization).toBeUndefined();
    expect(seen!.body).not.toHaveProperty("max_completion_tokens");
    expect(events.map((event) => event.type)).toEqual(["call.started", "call.text", "call.usage", "call.finished"]);
    expect(events[2]).toMatchObject({ inputTokens: 41, outputTokens: 7 });
  });

  it("carries an endpoint's error message", async () => {
    const baseUrl = await serve((_incoming, outgoing) => {
      outgoing.statusCode = 401;
      outgoing.end(JSON.stringify({ error: { message: "invalid token" } }));
    });

    await expect(new OpenAiCompatibleClient(settings(baseUrl), limits).complete(request)).rejects.toThrow(
      "openai-compatible failed: 401: invalid token",
    );
  });

  it("reports a plain-text error status before parsing the body", async () => {
    const baseUrl = await serve((_incoming, outgoing) => { outgoing.statusCode = 404; outgoing.end("not found"); });
    await expect(new OpenAiCompatibleClient(settings(baseUrl), limits).complete(request)).rejects.toThrow("openai-compatible failed: 404");
  });

  it("sends Authorization only when the named variable exists", async () => {
    const authorizations: Array<string | undefined> = [];
    const baseUrl = await serve((incoming, outgoing) => {
      authorizations.push(incoming.headers.authorization);
      send(outgoing, "ok");
    });
    const completion = await new OpenAiCompatibleClient(settings(baseUrl), limits).complete(request);
    await new OpenAiCompatibleClient(settings(baseUrl, "THEORIA_TEST_OPENROUTER_KEY"), limits).complete(request);
    process.env.THEORIA_TEST_OPENROUTER_KEY = "named-secret";
    await new OpenAiCompatibleClient(settings(baseUrl, "THEORIA_TEST_OPENROUTER_KEY"), limits).complete(request);

    expect(authorizations).toEqual([undefined, undefined, "Bearer named-secret"]);
    expect(completion.usage).toEqual({ inputTokens: 0, outputTokens: 0, costUsdEstimate: 0 });
  });

  it("accepts null and fractional usage without failing the completed call", async () => {
    let call = 0;
    const baseUrl = await serve((_incoming, outgoing) => {
      send(outgoing, "ok", call++ === 0 ? null : { prompt_tokens: 4.8, completion_tokens: 2.2 });
    });
    const client = new OpenAiCompatibleClient(settings(baseUrl), limits);

    await expect(client.complete(request)).resolves.toMatchObject({ usage: { inputTokens: 0, outputTokens: 0 } });
    await expect(client.complete(request)).resolves.toMatchObject({ usage: { inputTokens: 4, outputTokens: 2 } });
  });

  it.each([
    ["null content", null],
    ["prose instead of structured JSON", "not JSON"],
  ])("names the role, provider and endpoint for %s", async (_name, reply) => {
    const baseUrl = await serve((_incoming, outgoing) => send(outgoing, reply));

    await expect(
      new OpenAiCompatibleClient(settings(baseUrl), limits).complete({ ...request, schema: z.object({ answer: z.string() }) }),
    ).rejects.toThrow(`openai-compatible returned an invalid response for the writer role from ${baseUrl}/chat/completions`);
  });

  it("keeps an active chunked response alive past the inactivity interval", async () => {
    const payload = `data: ${JSON.stringify({ choices: [{ delta: { content: "ok" } }] })}\n\ndata: [DONE]\n\n`;
    const baseUrl = await serve((_incoming, outgoing) => {
      outgoing.setHeader("content-type", "text/event-stream");
      outgoing.flushHeaders();
      let offset = 0;
      const timer = setInterval(() => {
        outgoing.write(payload.slice(offset, offset + 5));
        offset += 5;
        if (offset >= payload.length) {
          clearInterval(timer);
          outgoing.end();
        }
      }, 50);
    });

    await expect(
      new OpenAiCompatibleClient(settings(baseUrl), { inactivityTimeoutMs: 100, hardTimeoutMs: 10_000 }).complete(request),
    ).resolves.toMatchObject({ output: "ok" });
  });

  it("omits reasoning effort unless the role opts in and maps max to high", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const baseUrl = await serve((incoming, outgoing) => {
      let body = "";
      incoming.setEncoding("utf8").on("data", (chunk) => (body += chunk)).on("end", () => {
        bodies.push(JSON.parse(body) as Record<string, unknown>);
        send(outgoing, "ok");
      });
    });

    await new OpenAiCompatibleClient(settings(baseUrl), limits).complete(request);
    await new OpenAiCompatibleClient(settings(baseUrl, undefined, "max"), limits).complete(request);

    expect(bodies[0]).not.toHaveProperty("reasoning_effort");
    expect(bodies[1]).toHaveProperty("reasoning_effort", "high");
  });

  it("sends a configured output cap", async () => {
    let body: Record<string, unknown> = {};
    const baseUrl = await serve((incoming, outgoing) => {
      let text = "";
      incoming.on("data", (chunk) => (text += chunk)).on("end", () => { body = JSON.parse(text); send(outgoing, "ok"); });
    });
    await new OpenAiCompatibleClient(settings(baseUrl, undefined, undefined, 2048), limits).complete(request);
    expect(body.max_completion_tokens).toBe(2048);
  });

  it("uses the normalized settings URL for chat completions", async () => {
    const urls: string[] = [];
    const baseUrl = await serve((incoming, outgoing) => {
      urls.push(incoming.url ?? "");
      send(outgoing, "ok");
    });
    const dir = mkdtempSync(path.join(os.tmpdir(), "theoria-url-"));
    try {
      const file = path.join(dir, "settings.json");
      writeFileSync(file, JSON.stringify({ roles: { writer: { provider: "openai-compatible", model: "test", baseUrl: `${baseUrl}///` } } }));
      await new OpenAiCompatibleClient(readSettings(file), limits).complete(request);
      expect(urls).toEqual(["/v1/chat/completions"]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it.each(["tool_cap", "spend"] as const)("runs search even when a tool-call stream ends with stop, returns a %s denial, and sums usage", async (denial) => {
    const bodies: Array<{ messages: Array<{ role: string; content: string }>; tools: unknown[] }> = [];
    let searches = 0;
    const baseUrl = await serve((incoming, outgoing) => {
      if (incoming.url?.startsWith("/search?")) {
        searches++;
        outgoing.end(JSON.stringify({ results: Array.from({ length: 12 }, (_, index) => ({ title: `Source ${index}`, url: "https://example.org", content: "Evidence" })) }));
        return;
      }
      let body = "";
      incoming.on("data", (chunk) => (body += chunk)).on("end", () => {
        const parsed = JSON.parse(body);
        bodies.push(parsed);
        outgoing.setHeader("content-type", "text/event-stream");
        const round = bodies.length;
        if (round < 3) {
          outgoing.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: `call-${round}`, function: { name: "web_search", arguments: JSON.stringify({ query: "theoria" }) } }] }, finish_reason: round === 1 ? "stop" : "tool_calls" }] })}\n\n`);
        } else outgoing.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "done" }, finish_reason: "stop" }] })}\n\n`);
        outgoing.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: round * 10, completion_tokens: 2 } })}\n\n`);
        outgoing.end("data: [DONE]\n\n");
      });
    });
    const events: ModelEvent[] = [];
    const client = new OpenAiCompatibleClient({ ...settings(baseUrl), search: { provider: "searxng", baseUrl: baseUrl.replace("/v1", "") } }, limits);
    client.events.on("event", (event) => events.push(event));
    const seenUsage: number[] = [];
    const result = await client.complete({
      ...request, tools: ["WebSearch"], canUseTool: (_tool, usage) => {
        seenUsage.push(usage.inputTokens + usage.outputTokens);
        return seenUsage.length === 1 ? "allow" : denial;
      },
    });
    expect(result.output).toBe("done");
    expect(result.usage).toMatchObject({ inputTokens: 60, outputTokens: 6 });
    expect(seenUsage).toEqual([12, 34]);
    expect(searches).toBe(1);
    expect(events.filter((event) => event.type === "call.tool")).toHaveLength(1);
    expect(bodies[0]?.tools).toMatchObject([{ function: { name: "web_search" } }]);
    expect(JSON.parse(bodies[1]?.messages.at(-1)?.content ?? "[]")).toHaveLength(10);
    expect(bodies[2]?.messages.at(-1)?.content).toContain(denial === "spend" ? "token ceiling" : "tool-call cap");
  });

  it("surfaces a mid-stream provider error", async () => {
    const baseUrl = await serve((_incoming, outgoing) => {
      outgoing.setHeader("content-type", "text/event-stream");
      outgoing.end('data: {"error":{"message":"upstream quota reached"}}\n\n');
    });
    await expect(new OpenAiCompatibleClient(settings(baseUrl), limits).complete(request)).rejects.toThrow("openai-compatible failed: upstream quota reached");
  });

  it("caps a completion stream before parsing unbounded SSE", async () => {
    const baseUrl = await serve((_incoming, outgoing) => {
      outgoing.setHeader("content-type", "text/event-stream");
      outgoing.end(`data: ${"x".repeat(2 * 1024 * 1024 + 1)}\n\n`);
    });
    await expect(new OpenAiCompatibleClient(settings(baseUrl), limits).complete(request)).rejects.toThrow("completion stream exceeds");
  });
});

describe("web fetch target guard", () => {
  it.each(["127.0.0.1", "[::1]", "10.1.2.3", "169.254.1.2"])("refuses %s before requesting it", async (host) => {
    const fetcher = vi.fn();
    await expect(publicFetch(`http://${host}/secret`, {}, fetcher)).rejects.toThrow("private or loopback");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("refuses a redirect to loopback", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(null, { status: 302, headers: { location: "http://127.0.0.1:3000/api/runs" } }));
    await expect(publicFetch("https://1.1.1.1/start", {}, fetcher)).rejects.toThrow("private or loopback");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("refuses non-http targets", async () => {
    const fetcher = vi.fn();
    await expect(publicFetch("file:///etc/passwd", {}, fetcher)).rejects.toThrow("public http(s) URL");
    expect(fetcher).not.toHaveBeenCalled();
  });
});
