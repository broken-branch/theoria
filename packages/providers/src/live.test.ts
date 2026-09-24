import { describe, expect, it } from "vitest";
import { z } from "zod";
import { AgentSdkClient } from "./agent-sdk-client.ts";

// The one test that reaches a model. It runs only when asked, never on the presence of a login.
const live = process.env.THEORIA_LIVE_MODEL === "1";
if (!live) console.log("live model test skipped: set THEORIA_LIVE_MODEL=1 to run it");

describe.runIf(live)("AgentSdkClient (live)", () => {
  it("completes a structured call on the subscription and reports usage", { timeout: 300_000 }, async () => {
    const client = new AgentSdkClient({ inactivityTimeoutMs: 120_000, hardTimeoutMs: 280_000 });
    const { output, usage, elapsedMs } = await client.complete({
      role: "writer",
      system: "Answer with the JSON the schema asks for and nothing else.",
      prompt: "What is 2 + 2? Put the number in `answer` as a word.",
      schema: z.object({ answer: z.string() }),
      effort: "low",
      signal: new AbortController().signal,
    });
    expect(output.answer.toLowerCase()).toContain("four");
    expect(usage.inputTokens).toBeGreaterThan(0);
    expect(usage.outputTokens).toBeGreaterThan(0);
    expect(elapsedMs).toBeGreaterThan(0);
  });
});
