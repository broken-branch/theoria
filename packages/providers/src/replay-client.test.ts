import type { ModelEvent } from "@theoria/core";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ReplayModelClient } from "./replay-client.ts";

const usage = { inputTokens: 10, outputTokens: 5, costUsdEstimate: 0.001 };
const request = { role: "writer" as const, system: "s", prompt: "p", effort: "low" as const, signal: new AbortController().signal };

describe("ReplayModelClient", () => {
  it("answers calls with the recorded completions in order and emits started, text, finished", async () => {
    const client = new ReplayModelClient([
      { output: "first", usage, elapsedMs: 7 },
      { output: "second", usage, elapsedMs: 8 },
    ]);
    const events: ModelEvent[] = [];
    client.events.on("event", (event) => events.push(event));

    await expect(client.complete(request)).resolves.toEqual({ output: "first", usage, elapsedMs: 7 });
    await expect(client.complete(request)).resolves.toMatchObject({ output: "second", elapsedMs: 8 });
    expect(events.slice(0, 3).map((event) => event.type)).toEqual(["call.started", "call.text", "call.finished"]);
    expect(events[2]).toMatchObject({ role: "writer", usage, elapsedMs: 7 });
  });

  it("holds a recorded structured output to the call's schema", async () => {
    const schema = z.object({ answer: z.string() });
    const client = new ReplayModelClient([
      { output: { answer: "42" }, usage, elapsedMs: 1 },
      { output: { answer: 42 }, usage, elapsedMs: 1 },
    ]);

    await expect(client.complete({ ...request, schema })).resolves.toMatchObject({ output: { answer: "42" } });
    await expect(client.complete({ ...request, schema })).rejects.toThrow();
  });

  it("emits one failed event when recorded output fails validation", async () => {
    const schema = z.object({ answer: z.string() });
    const client = new ReplayModelClient([{ output: { answer: 42 }, usage, elapsedMs: 9 }]);
    const events: ModelEvent[] = [];
    client.events.on("event", (event) => events.push(event));

    await expect(client.complete({ ...request, schema })).rejects.toThrow();
    expect(events.map((event) => event.type)).toEqual(["call.started", "call.failed"]);
    expect(events[1]).toMatchObject({ type: "call.failed", role: "writer", elapsedMs: 9 });
  });

  it("denies recorded tool calls at the gate without discarding the completion", async () => {
    const client = new ReplayModelClient([
      { output: "claims still returned", usage, elapsedMs: 9, toolCalls: { WebSearch: 2, WebFetch: 2 } },
    ]);
    const events: ModelEvent[] = [];
    client.events.on("event", (event) => events.push(event));
    let admitted = 0;

    await expect(client.complete({ ...request, canUseTool: () => admitted++ < 3 ? "allow" : "tool_cap" })).resolves.toMatchObject({
      output: "claims still returned",
    });
    expect(events.filter((event) => event.type === "call.tool")).toHaveLength(3);
  });

  it("fails with a readable error once the recording is used up", async () => {
    const client = new ReplayModelClient([]);
    await expect(client.complete(request)).rejects.toThrow("no recorded completion left for role 'writer'");
  });
});
