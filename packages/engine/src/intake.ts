import { IntakeSchema, type Intake, type Mode } from "@theoria/core";
import type { Completion, ModelClient } from "@theoria/providers";

const SYSTEM =
  "You are Theoria's intake. From the brief, propose: at most four clarifying questions whose answers would " +
  "change the plan, each with two to four short, distinct choices and a default that is one of them — the user " +
  "answers by clicking a choice, not by typing (ask none if the brief is clear); a question tree that together answers " +
  "the brief, capped at three sub-questions when proposing Quick and eight for every other tier; and a budget tier — quick for a narrow question one page answers, " +
  "standard for most briefs, deep when the brief has several sides, exhaustive when being wrong is expensive.";

const DECISION_SYSTEM =
  `${SYSTEM} The brief is a decision: also propose the criteria the options should be judged on, each with a ` +
  "weight between 0 and 1.";

export function intake(
  client: ModelClient,
  input: { brief: string; mode: Mode; signal: AbortSignal },
): Promise<Completion<Intake>> {
  return client.complete({
    role: "intake",
    system: input.mode === "decision" ? DECISION_SYSTEM : SYSTEM,
    prompt: input.brief,
    schema: IntakeSchema,
    effort: "medium",
    signal: input.signal,
  });
}
