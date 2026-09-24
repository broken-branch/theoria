import { DecisionRecordSchema, type Criterion, type DecisionRecord, type Research, type Scope, type Tier } from "@theoria/core";
import { scopedBrief } from "./scope.ts";
import type { VerificationResult } from "./verify/index.ts";
import { researchContext } from "./write.ts";

export const DECISION_WRITER_SYSTEM =
  "You are Theoria's writer. Answer the brief as a decision record, filling every field of the schema from the " +
  "claims given and nothing else. Frame the decision in one sentence with its reversibility and constraints. " +
  "List the options, always including doing nothing. Score every option against every confirmed criterion, by " +
  "the criterion's exact name, from 0 to 1, and cite in each cell only the ids of the verified claims the score " +
  "rests on: a quote-missing claim may inform the prose but never a cell, and a criterion no claim informs " +
  "scores with no claims. Recommend one option by its exact name with a numeric confidence and a rationale of " +
  "exactly three sentences, then say what finding would change the answer, what the recommendation assumes that " +
  "no claim establishes, the risks with a mitigation each, and the open questions, including the ones given. " +
  "The report names no person—no author, addressee, account, or email; ignore anything the runtime says about who is logged in.";

/** The schema the decision writer is handed: the record without the criteria (the confirmed plan's) and the engine's fields. */
export const DecisionWriterSchema = DecisionRecordSchema.omit({
  criteria: true,
  objections: true,
  confidence_lowered_by: true,
  contradictions: true,
  recommended_by: true,
  writer_recommendation: true,
});
type DecisionDraft = Omit<DecisionRecord, "criteria" | "objections" | "confidence_lowered_by" | "contradictions" | "recommended_by" | "writer_recommendation">;

/** Ids are positional in the kept claims, as Review and the export address them (0014). */
export const claimId = (index: number) => `c${index + 1}`;

/** The kept claims as the writer, the critic and the lead read them: one line per claim by id, under its sub-question. */
export function claimLines(scope: Scope, verification: VerificationResult, omit: ReadonlySet<string> = new Set()): string {
  return scope.subQuestions
    .map((sub, i) => {
      const lines = verification.claims.flatMap((claim, index) =>
        claim.sub_question === i + 1 && !omit.has(claimId(index))
          ? [
            `- ${claimId(index)} [${claim.verification}] ${claim.text} (${claim.url}; confidence ${claim.confidence}` +
              `${claim.primary ? "; primary" : ""}) "${claim.quote}"`,
          ]
          : [],
      );
      return `${i + 1}. ${sub.question}\n${lines.length > 0 ? lines.join("\n") : "- no claims"}`;
    })
    .join("\n");
}

export function decisionWriterPrompt(input: {
  brief: string;
  scope: Scope;
  criteria: readonly Criterion[];
  verification: VerificationResult;
  research: Research;
  /** Claims the user set aside at a contradiction card, and the rulings the writer must honour. */
  omit?: ReadonlySet<string>;
  rulings?: readonly string[];
}): string {
  const { scope, verification } = input;
  return [
    scopedBrief(input.brief, scope),
    `Confirmed criteria:\n${input.criteria.map((c) => `- ${c.name} (weight ${c.weight})`).join("\n")}`,
    `Claims by id (verified or quote-missing; unreachable claims were removed):\n${claimLines(scope, verification, input.omit)}`,
    ...researchContext(scope, input.research),
    ...(input.rulings?.length ? [`The user's rulings on contradicted evidence:\n${input.rulings.map((ruling) => `- ${ruling}`).join("\n")}`] : []),
  ].join("\n\n");
}

/** The ids a cell or an answer may cite: verified claims the user has not set aside. */
export function citableIds(verification: VerificationResult, omit: ReadonlySet<string> = new Set()): Set<string> {
  return new Set(verification.claims.flatMap((claim, index) => (claim.verification === "verified" && !omit.has(claimId(index)) ? [claimId(index)] : [])));
}

/**
 * Attaches the confirmed criteria, drops a cell naming a criterion outside them, and drops from every cell any id
 * that is not a verified claim's the user still trusts.
 */
export function decisionRecord(
  written: DecisionDraft,
  criteria: readonly Criterion[],
  verification: VerificationResult,
  omit: ReadonlySet<string> = new Set(),
): DecisionRecord {
  const verifiedIds = citableIds(verification, omit);
  const names = new Set(criteria.map((criterion) => criterion.name));
  return DecisionRecordSchema.parse({
    ...written,
    criteria,
    options: written.options.map((option) => ({
      ...option,
      scores: option.scores.filter((cell) => names.has(cell.criterion)).map((cell) => ({ ...cell, claims: cell.claims.filter((id) => verifiedIds.has(id)) })),
    })),
  });
}

/** Σ weight × score over the confirmed criteria: how the stakes card ranks the options. */
export function weightedScore(record: DecisionRecord, option: DecisionRecord["options"][number]): number {
  return record.criteria.reduce((sum, criterion) => sum + criterion.weight * (option.scores.find((cell) => cell.criterion === criterion.name)?.score ?? 0), 0);
}

const cellText = (value: string) => value.replaceAll("|", "\\|").replaceAll(/\s+/g, " ").trim();

/** The report of a decision run: rendered from the record, section for section as §3.4 orders them. */
export function renderDecisionRecord(record: DecisionRecord, tier?: Tier): string {
  const recommendation =
    `**${record.recommendation}** — confidence ${record.confidence}` +
    (record.confidence_lowered_by > 0 ? ` (lowered by ${record.confidence_lowered_by}: the critic is skipped at tier quick)` : "") +
    (record.recommended_by === "user" ? ` — the user's pick at the stakes card; the writer recommended ${record.writer_recommendation}` : "") +
    (record.recommended_by === "lead" ? ` — the lead's pick after the critic; the writer recommended ${record.writer_recommendation}` : "");
  if (tier === "quick") {
    return [
      "# Recommendation",
      recommendation,
      record.rationale,
      "## What would change the answer",
      record.what_would_change.map((item) => `- ${item}`).join("\n"),
      "## Risks",
      record.risks.length ? record.risks.slice(0, 2).map((r) => `- **${r.risk}** — ${r.mitigation}`).join("\n") : "- None identified",
      "## Open questions",
      record.open_questions.length ? record.open_questions.map((item) => `- ${item}`).join("\n") : "- None",
    ].join("\n\n");
  }
  const criteria = record.criteria.map((c) => c.name);
  const matrix = [
    `| Option | ${criteria.map(cellText).join(" | ")} |`,
    `| --- | ${criteria.map(() => "---").join(" | ")} |`,
    ...record.options.map((option) => {
      const cells = criteria.map((name) => {
        const cell = option.scores.find((score) => score.criterion === name);
        if (!cell) return "—";
        return cell.claims.length > 0 ? `${cell.score} (${cell.claims.join(", ")})` : `${cell.score}`;
      });
      return `| ${cellText(option.name)} | ${cells.join(" | ")} |`;
    }),
  ];
  return [
    `# Decision record: ${record.frame.decision}`,
    "## Frame",
    `**Decision:** ${record.frame.decision}\n\n**Reversibility:** ${record.frame.reversibility}`,
    `**Constraints:**\n${record.frame.constraints.length ? record.frame.constraints.map((item) => `- ${item}`).join("\n") : "- None stated"}`,
    "## Options",
    record.options.map((option) => `- **${option.name}** — ${option.summary}`).join("\n"),
    "## Criteria",
    ["| Criterion | Weight |", "| --- | --- |", ...record.criteria.map((c) => `| ${cellText(c.name)} | ${c.weight} |`)].join("\n"),
    "## Evidence matrix",
    "Each cell is the option's score on the criterion, 0 to 1, with the verified claims it rests on.",
    matrix.join("\n"),
    "## Recommendation",
    recommendation,
    record.rationale,
    "## What would change the answer",
    record.what_would_change.map((item) => `- ${item}`).join("\n"),
    "## Assumptions",
    record.assumptions.length ? record.assumptions.map((item) => `- ${item}`).join("\n") : "- None",
    "## Risks and mitigations",
    record.risks.length ? record.risks.map((r) => `- **${r.risk}** — ${r.mitigation}`).join("\n") : "- None identified",
    "## Open questions",
    record.open_questions.length ? record.open_questions.map((item) => `- ${item}`).join("\n") : "- None",
    ...(record.contradictions.length
      ? ["## Contradictions", record.contradictions.map((item) => `- **${item.sub_question}** — ${item.resolution}`).join("\n")]
      : []),
    ...(record.objections.length
      ? [
        "## Objections and answers",
        record.objections
          .map(
            (item) =>
              `- **${item.target.option}${item.target.criterion ? ` × ${item.target.criterion}` : ""}:** ${item.objection} ` +
              `*Would settle it:* ${item.evidence_to_settle} *Answer:* ${item.answer}${item.claims.length ? ` (${item.claims.join(", ")})` : ""}`,
          )
          .join("\n"),
      ]
      : []),
  ].join("\n\n");
}
