import { RoleRouter } from "@theoria/providers";
import { describe, expect, it } from "vitest";
import { runBrief } from "./run.ts";
import { fixtureFetch, recorded, recordingClient, runDeps, store, useDefaults, WHOLE_RUN } from "./test-support.ts";

describe("providers by role", () => {
  it("sends the critic to the codex client with the settings' model and effort, and every other role to the SDK client", async () => {
    // The whole recorded M decision run, with the critic's completion held by the codex side only.
    const claude = recordingClient([
      ...recorded("m4-decision/intake"),
      ...recorded(...WHOLE_RUN.slice(1, -1)),
      ...recorded("m4-decision/write", "m4-decision/critic-answers"),
    ]);
    const codex = recordingClient(recorded("m4-decision/critic"));
    const gemini = recordingClient([]);
    const openAiCompatible = recordingClient([]);
    const client = new RoleRouter(
      { claude: claude.client, codex: codex.client, gemini: gemini.client, "openai-compatible": openAiCompatible.client },
      { roles: { critic: { provider: "codex", model: "gpt-test", effort: "low" } } },
    );

    await runBrief(
      { brief: "Should a small team adopt pnpm workspaces?", mode: "decision", tier: "deep" },
      {
        ...runDeps(client),
        confirm: async (intake) => ({ answers: await useDefaults(intake), tree: intake.tree, tier: "deep", criteria: intake.criteria }),
        fetch: fixtureFetch,
      },
    );

    expect(codex.requests.map((request) => request.role)).toEqual(["critic"]);
    expect(codex.requests[0]).toMatchObject({ model: "gpt-test", effort: "low" });
    expect(claude.requests.map((request) => request.role)).not.toContain("critic");
    expect(claude.requests.every((request) => request.model === undefined)).toBe(true);
    const calls = store.listCalls(store.listRuns()[0]!.id).map((call) => call.role);
    expect(calls.filter((role) => role === "critic")).toEqual(["critic"]);
    expect(calls.length).toBe(claude.requests.length + codex.requests.length);
  });
});
