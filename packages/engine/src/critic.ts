import { CriticAnswersSchema, CriticSchema, type DecisionRecord, type Scope } from "@theoria/core";
import type { ModelClient } from "@theoria/providers";
import { citableIds, claimLines, renderDecisionRecord } from "./decision.ts";
import type { VerificationResult } from "./verify/index.ts";

const CRITIC_SYSTEM =
  "You are Theoria's critic, reading a decision record you had no part in writing. Run a premortem: assume the " +
  "recommended option was taken and failed, and say why, as objections. Aim each objection at an option by its " +
  "exact name, or at one cell of the evidence matrix by naming the option and the criterion, and say what evidence " +
  "would settle it. Start with the recommendation's weakest support: a cell scored high on no claim, a claim that " +
  "does not say what its score needs, a rival scored down without evidence, a criterion the rationale ignores. " +
  "Return at most six objections. You never rewrite the record's prose.";

const CRITIC_ANSWERS_SYSTEM =
  "You are Theoria's research lead. The critic has objected to the decision record; answer each objection in order " +
  "from the claims by id and nothing else: meet it with evidence, or concede it. If what is conceded undoes the " +
  "recommendation's support, change the pick to the option the evidence now favours, by its exact name; otherwise " +
  "keep it. You cannot research further.";

function criticPrompt(input: { record: DecisionRecord; scope: Scope; verification: VerificationResult; omit: ReadonlySet<string> }): string {
  return [
    `Decision record:\n${renderDecisionRecord(input.record)}`,
    `Claims by id (verified or quote-missing; a cell may cite only verified ones):\n${claimLines(input.scope, input.verification, input.omit)}`,
  ].join("\n\n");
}

/**
 * §3.4's premortem, decision mode above Quick: one fresh-context critic call, then one lead call that answers each
 * objection with ledger evidence or by changing the pick. Neither call rewrites the record's prose.
 */
export async function critique(
  client: ModelClient,
  input: { record: DecisionRecord; scope: Scope; verification: VerificationResult; omit: ReadonlySet<string>; signal: AbortSignal },
): Promise<Pick<DecisionRecord, "objections" | "recommendation" | "recommended_by" | "writer_recommendation">> {
  const { record, signal } = input;
  const prompt = criticPrompt(input);
  const { output: critic } = await client.complete({ role: "critic", system: CRITIC_SYSTEM, prompt, schema: CriticSchema, effort: "high", signal });
  const objections = critic.objections.map((item, index) => `${index + 1}. [${item.target.option}${item.target.criterion ? ` × ${item.target.criterion}` : ""}] ${item.objection} Would settle it: ${item.evidence_to_settle}`);
  const { output: lead } = await client.complete({
    role: "lead",
    system: CRITIC_ANSWERS_SYSTEM,
    prompt: `${prompt}\n\nObjections:\n${objections.join("\n")}`,
    schema: CriticAnswersSchema,
    effort: "high",
    signal,
  });
  if (lead.answers.length !== critic.objections.length) {
    throw new Error(`critic: ${critic.objections.length} objections, ${lead.answers.length} answers`);
  }
  if (!record.options.some((option) => option.name === lead.recommendation)) {
    throw new Error(`critic: the lead picked "${lead.recommendation}", which is not an option of the record`);
  }
  const citable = citableIds(input.verification, input.omit);
  const changed = lead.recommendation !== record.recommendation;
  return {
    objections: critic.objections.map((objection, index) => {
      const answer = lead.answers[index]!;
      return { ...objection, ...answer, claims: answer.claims.filter((id) => citable.has(id)) };
    }),
    recommendation: lead.recommendation,
    recommended_by: changed ? "lead" : record.recommended_by,
    ...(changed ? { writer_recommendation: record.recommendation } : {}),
  };
}
