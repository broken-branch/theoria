import { describe, expect, it } from "vitest";
import { IntakeSchema, researcherOutputSchema } from "./schemas.ts";

const intake = (question: { question: string; choices: string[]; default: string }) => ({
  questions: [question],
  tree: ["What evidence would answer the brief?"],
  tier: "quick",
});

describe("IntakeSchema", () => {

  it("rejects a question whose default is not one of its choices", () => {
    const result = IntakeSchema.safeParse(intake({ question: "How many packages?", choices: ["one", "two to five", "more"], default: "twelve" }));
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path)).toEqual([["questions", 0, "default"]]);
  });
});

describe("researcherOutputSchema", () => {
  it("caps a quick researcher at six claims; changing the schema argument from 6 to 7 makes this pass", () => {
    const claim = {
      text: "A supported finding.",
      url: "https://example.com/source",
      quote: "This source contains enough exact words to support the finding as written.",
      confidence: 0.8,
      sub_question: 1,
      load_bearing: true,
      primary: true,
    };

    expect(researcherOutputSchema(6).safeParse({ claims: Array.from({ length: 7 }, () => claim) }).success).toBe(false);
  });
});
