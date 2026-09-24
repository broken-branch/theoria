import { ScopeSchema, type Plan, type Scope } from "@theoria/core";
import type { Completion, ModelClient } from "@theoria/providers";

const SYSTEM =
  "You are Theoria's scope. From the brief, the user's answers and the settled question tree, write the research " +
  "brief: one north star sentence saying what the report must establish, and for each sub-question, in order, " +
  "the criterion by which its research is sufficient — what evidence, from how many independent sources, would " +
  "settle it.";

export function scope(
  client: ModelClient,
  input: { brief: string; plan: Plan; signal: AbortSignal },
): Promise<Completion<Scope>> {
  const { plan } = input;
  const prompt = [
    `Brief:\n${input.brief}`,
    plan.answers.length > 0
      ? `Answers:\n${plan.answers.map((a) => `- ${a.question} ${a.answer}`).join("\n")}`
      : "Answers: none needed.",
    `Sub-questions:\n${plan.tree.map((q, i) => `${i + 1}. ${q}`).join("\n")}`,
  ];
  if (plan.criteria) prompt.push(`Criteria:\n${plan.criteria.map((c) => `- ${c.name} (weight ${c.weight})`).join("\n")}`);
  return client.complete({
    role: "scope",
    system: SYSTEM,
    prompt: prompt.join("\n\n"),
    schema: ScopeSchema,
    effort: "medium",
    signal: input.signal,
  });
}

/** The scoped brief as the writer reads it. */
export function scopedBrief(brief: string, scope: Scope): string {
  const subQuestions = scope.subQuestions
    .map((s, i) => `${i + 1}. ${s.question}\n   Sufficient when: ${s.sufficiency}`)
    .join("\n");
  return `North star: ${scope.northStar}\n\nSub-questions:\n${subQuestions}\n\nOriginal brief:\n${brief}`;
}
