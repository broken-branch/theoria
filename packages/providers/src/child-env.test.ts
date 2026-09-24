import { describe, expect, it } from "vitest";
import { CriticAnswersSchema, CriticSchema, IntakeSchema, LeadSchema, ScopeSchema, researcherOutputSchema } from "@theoria/core";
import { DecisionWriterSchema } from "../../engine/src/decision.ts";
import { childEnv, codexOutputSchema } from "./child-env.ts";

describe("childEnv", () => {
  it("strips a configured key variable even when its name does not end in API_KEY", () => {
    expect(childEnv({ OPENROUTER_TOKEN: "secret", BRAVE_API_KEY: "search-secret", SAFE_VALUE: "kept" }, ["OPENROUTER_TOKEN", "BRAVE_API_KEY"])).toEqual({ SAFE_VALUE: "kept" });
  });
  it("removes ambient provider redirects from every child", () => {
    const redirects = ["ANTHROPIC_BASE_URL", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_FOUNDRY", "OPENAI_BASE_URL"];
    expect(childEnv(Object.fromEntries(redirects.map((name) => [name, "redirect"])))).toEqual({});
  });
});

describe("codexOutputSchema", () => {
  it("drops unsupported formats from every schema a codex role can receive and keeps URL validation", () => {
    const schemas = [
      IntakeSchema,
      ScopeSchema,
      LeadSchema,
      researcherOutputSchema(16),
      DecisionWriterSchema,
      CriticSchema,
      CriticAnswersSchema,
    ];
    const formats = (value: unknown): string[] => {
      if (Array.isArray(value)) return value.flatMap(formats);
      if (value === null || typeof value !== "object") return [];
      const node = value as Record<string, unknown>;
      return [
        ...(typeof node.format === "string" ? [node.format] : []),
        ...Object.values(node).flatMap(formats),
      ];
    };

    for (const schema of schemas) {
      expect(formats(codexOutputSchema(schema))).toEqual([]);
    }

    const urlSchema = codexOutputSchema(researcherOutputSchema(16));
    expect(formats(urlSchema)).toEqual([]);
    expect(researcherOutputSchema(16).parse({
      claims: [{
        text: "The page documents the feature.",
        url: "https://example.com/docs",
        quote: "The page documents this feature for users.",
        confidence: 0.9,
        sub_question: 1,
        load_bearing: true,
        primary: true,
      }],
    }).claims[0]?.url).toBe("https://example.com/docs");
    expect(researcherOutputSchema(16).safeParse({
      claims: [{
        text: "The page documents the feature.",
        url: "not a url",
        quote: "The page documents this feature for users.",
        confidence: 0.9,
        sub_question: 1,
        load_bearing: true,
        primary: true,
      }],
    }).success).toBe(false);
  });
});
