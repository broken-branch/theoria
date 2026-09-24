import { researcherOutputSchema, type Effort, type ResearcherOutput, type Scope } from "@theoria/core";
import type { Completion, ModelClient, ToolGate } from "@theoria/providers";
import { knownClaims } from "./lead.ts";
import type { Ledger } from "./ledger.ts";

const SYSTEM =
  "You are one of Theoria's researchers. Research only the sub-questions assigned to you, with web search and " +
  "fetch, within the search and fetch limits given. Return claims only: each one sentence, the URL of the page " +
  "that supports it, a quote from that page, your confidence, the sub-question's number, whether the answer " +
  "depends on it, and whether the page is the primary source. A quote copies 8-40 words exactly as they appear " +
  "on the page, from one sentence or two adjacent ones; never rephrase, never summarise; a claim without such a " +
  "span is not a claim. When two pages support the same claim, return it once per page with the same text. Never " +
  "return page contents, and skip claims already known unless a new page supports them.";

export function researcher(
  client: ModelClient,
  input: {
    scope: Scope;
    ledger: Ledger;
    subQuestions: readonly number[];
    focus: string;
    limits: { searches: number; fetches: number; claims: number };
    effort: Effort;
    signal: AbortSignal;
    canUseTool: ToolGate;
  },
): Promise<Completion<ResearcherOutput>> {
  const { scope } = input;
  const assigned = input.subQuestions
    .map((index) => {
      const sub = scope.subQuestions[index - 1];
      return `${index}. ${sub?.question}\n   Sufficient when: ${sub?.sufficiency}`;
    })
    .join("\n");
  const prompt = [
    `North star: ${scope.northStar}`,
    `Your sub-questions:\n${assigned}`,
    `Focus: ${input.focus}`,
    `Limits: at most ${input.limits.searches} searches, ${input.limits.fetches} fetches, and ${input.limits.claims} claims.`,
    `Already known:\n${knownClaims(scope, input.ledger, input.subQuestions)}`,
  ].join("\n\n");
  return client.complete({
    role: "researcher",
    system: SYSTEM,
    prompt,
    schema: researcherOutputSchema(input.limits.claims),
    tools: ["WebSearch", "WebFetch"],
    canUseTool: input.canUseTool,
    effort: input.effort,
    signal: input.signal,
  });
}
