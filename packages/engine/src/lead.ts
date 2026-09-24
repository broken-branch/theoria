import { LeadSchema, type Lead, type Scope } from "@theoria/core";
import type { Completion, ModelClient } from "@theoria/providers";
import type { Ledger } from "./ledger.ts";

const SYSTEM =
  "You are Theoria's research lead. Each round you assign the open sub-questions to researchers: at most the number " +
  "of researchers given, each with a focus saying what evidence to look for and where. Assign only open " +
  "sub-questions; a sub-question can go to one researcher. Also list the sub-questions whose claims so far " +
  "contradict each other. You do not research and you cannot change the budget.";

/** The ledger as the lead and the researchers read it: one line per claim, grouped under its sub-question. */
export function knownClaims(scope: Scope, ledger: Ledger, indices: readonly number[]): string {
  const lines = indices.map((index) => {
    const claims = ledger.forSubQuestion(index);
    if (claims.length === 0) return `${index}. ${scope.subQuestions[index - 1]?.question}\n   (no claims yet)`;
    return `${index}. ${scope.subQuestions[index - 1]?.question}\n${claims.map((c) => `   - ${c.text} — ${c.url}${c.priorRun ? ` (verified in run ${c.priorRun})` : ""}`).join("\n")}`;
  });
  return lines.join("\n");
}

export function lead(
  client: ModelClient,
  input: {
    scope: Scope;
    ledger: Ledger;
    open: readonly number[];
    round: number;
    rounds: number;
    researchers: number;
    signal: AbortSignal;
  },
): Promise<Completion<Lead>> {
  const { scope } = input;
  const all = scope.subQuestions.map((_, i) => i + 1);
  const prompt = [
    `North star: ${scope.northStar}`,
    `Round ${input.round} of ${input.rounds}; at most ${input.researchers} researchers.`,
    `Open sub-questions to assign: ${input.open.join(", ")}`,
    `Claims so far:\n${knownClaims(scope, input.ledger, all)}`,
  ].join("\n\n");
  return client.complete({ role: "lead", system: SYSTEM, prompt, schema: LeadSchema, effort: "medium", signal: input.signal });
}
