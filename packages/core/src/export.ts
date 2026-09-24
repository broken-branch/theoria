import { createHash } from "node:crypto";
import { z } from "zod";
import type { ModelEvent } from "./events.ts";
import { AudienceSchema, CriterionSchema, DecisionRecordSchema, ModeSchema, StopReasonSchema, TierSchema, type DecisionRecord, type Verification } from "./schemas.ts";
import type { CallRow, RunRow } from "./run-store.ts";

const ExportClaimSchema = z.object({
  id: z.string(),
  text: z.string(),
  confidence: z.number().min(0).max(1),
  sources: z.array(z.string()),
  verification: z.object({ status: z.enum(["verified", "unverified", "contradicted"]), method: z.string() }),
  sub_question: z.string(),
  note: z.string().optional(),
});

const BundleBodySchema = z.object({
  schema_version: z.literal(1),
  brief: z.string(),
  clarifications: z.array(z.object({ question: z.string(), answer: z.string(), default_taken: z.boolean() })),
  mode: ModeSchema,
  audience: AudienceSchema,
  budget_tier: TierSchema,
  claims: z.array(ExportClaimSchema),
  sources: z.array(z.object({
    id: z.string(),
    url: z.url(),
    title: z.string(),
    accessed_at: z.string(),
    quote: z.string(),
    quote_sha256: z.string().regex(/^[a-f0-9]{64}$/),
    liveness: z.enum(["live", "unreachable"]),
  })),
  open_questions: z.array(z.string()),
  assumptions: z.array(z.string()),
  contradictions: z.array(z.string()),
  run: z.object({
    tokens: z.number().int().nonnegative(),
    cost_usd: z.number().nonnegative(),
    searches: z.number().int().nonnegative(),
    fetches: z.number().int().nonnegative(),
    rounds: z.number().int().nonnegative(),
    stopped_because: StopReasonSchema,
  }),
});

const IntegritySchema = z.string().regex(/^[a-f0-9]{64}$/);

const ResearchBundleBodySchema = BundleBodySchema.extend({ schema: z.literal("theoria-research-bundle") });
export const TheoriaResearchBundleSchema = ResearchBundleBodySchema.extend({ integrity: IntegritySchema });
export type TheoriaResearchBundle = z.infer<typeof TheoriaResearchBundleSchema>;

/** §5's MADR fields, serialised from the run's decision record; a score cites only claims the bundle carries. */
const DecisionExportSchema = z.object({
  context: z.object({ decision: z.string(), reversibility: z.string() }),
  drivers: z.array(z.string()),
  options: DecisionRecordSchema.shape.options,
  criteria: z.array(CriterionSchema),
  outcome: z.string(),
  confidence: z.number().min(0).max(1),
  rationale: z.string(),
  what_would_change: z.array(z.string()),
  consequences: z.array(z.object({ risk: z.string(), mitigation: z.string() })),
  open_questions: z.array(z.string()),
  objections: DecisionRecordSchema.shape.objections,
  confidence_lowered_by: z.number().min(0).max(1),
  recommended_by: DecisionRecordSchema.shape.recommended_by,
  writer_recommendation: z.string().optional(),
});
const DecisionRecordBodySchema = BundleBodySchema.extend({
  schema: z.literal("theoria-decision-record"),
  decision: DecisionExportSchema,
});
export const TheoriaDecisionRecordSchema = DecisionRecordBodySchema.extend({ integrity: IntegritySchema });
export type TheoriaDecisionRecord = z.infer<typeof TheoriaDecisionRecordSchema>;

function decisionExport(record: DecisionRecord, exportedClaimIds: ReadonlySet<string>): z.infer<typeof DecisionExportSchema> {
  return {
    context: { decision: record.frame.decision, reversibility: record.frame.reversibility },
    drivers: record.frame.constraints,
    options: record.options.map((option) => ({
      ...option,
      scores: option.scores.map((cell) => ({ ...cell, claims: cell.claims.filter((id) => exportedClaimIds.has(id)) })),
    })),
    criteria: record.criteria,
    outcome: record.recommendation,
    confidence: record.confidence,
    rationale: record.rationale,
    what_would_change: record.what_would_change,
    consequences: record.risks,
    open_questions: record.open_questions,
    objections: record.objections,
    confidence_lowered_by: record.confidence_lowered_by,
    recommended_by: record.recommended_by,
    ...(record.writer_recommendation ? { writer_recommendation: record.writer_recommendation } : {}),
  };
}

/** Compact agent companion: headings and list items only, with every exported claim linked to evidence. */
export const LlmsCompanionSchema = z.string().min(1).refine(
  (value) => value.split("\n").every((line) => line === "" || /^#{1,3} /.test(line) || /^- /.test(line)),
  "llms.md may contain headings and list items only",
);

export interface ExportArtifacts {
  bundle: TheoriaResearchBundle | TheoriaDecisionRecord;
  llms: string;
  markdown: string;
  text: string;
}

/** Appended mechanically to the writer's prose, for Review and for export, so the report never trusts the writer for verifier outcomes. */
function verificationAppendix(
  claims: NonNullable<Verification["claims"]>,
  dropped: NonNullable<Verification["droppedClaims"]>,
): string {
  const flagged = claims
    .filter((claim) => claim.verification === "quote-missing")
    .map((claim) => `- Flagged (quote missing): ${claim.url}; confidence ${claim.confidence}`);
  return [
    "## Citation verification",
    `${claims.length - flagged.length} verified; ${flagged.length} flagged; ${dropped.length} dropped.`,
    ...flagged,
    ...dropped.map((claim) => `- Dropped (unreachable): ${claim.url}`),
  ].join("\n");
}

/** The report as Review shows it, live and reconstructed: the writer's prose with the appendix after it. */
export function reportWithAppendix(report: string, claims: NonNullable<Verification["claims"]>, dropped: NonNullable<Verification["droppedClaims"]>): string {
  return `${report}\n\n${verificationAppendix(claims, dropped)}\n`;
}

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

export function buildExport(
  row: RunRow,
  calls: readonly CallRow[],
  events: readonly { event: ModelEvent }[],
): ExportArtifacts {
  if (!row.report || !row.plan || !row.scope || !row.research || !row.verification || (row.mode === "decision" && !row.decision)) {
    throw new Error("run is not ready to export");
  }
  const questionText = (n: number) => row.scope!.subQuestions[n - 1]?.question ?? `Sub-question ${n}`;
  const kept = row.verification.claims ?? [];
  const included = kept
    .map((claim, index) => ({ claim, id: `c${index + 1}`, notes: row.claim_notes[`c${index + 1}`] }))
    .filter(({ notes }) => !notes?.excluded);
  const sourceKey = (url: string, quote: string) => `${url}\n${quote}`;
  const sourceClaims = [...new Map(included.map(({ claim }) => [sourceKey(claim.url, claim.quote), claim])).values()];
  const sourceId = new Map(sourceClaims.map((claim, index) => [sourceKey(claim.url, claim.quote), `s${index + 1}`]));
  const accessedAt = new Date(row.finished_at ?? row.created_at).toISOString();
  const sources = sourceClaims.map((claim) => {
    return {
      id: sourceId.get(sourceKey(claim.url, claim.quote))!,
      url: claim.url,
      title: new URL(claim.url).hostname,
      accessed_at: accessedAt,
      quote: claim.quote,
      quote_sha256: sha256(claim.quote),
      liveness: "live" as const,
    };
  });
  const toolEvents = events.flatMap(({ event }) => event.type === "call.tool" ? [event.tool.toLowerCase()] : []);
  const usage = calls.reduce(
    (sum, call) => ({ tokens: sum.tokens + call.input_tokens + call.output_tokens, cost: sum.cost + call.cost_usd_estimate }),
    { tokens: 0, cost: 0 },
  );
  const common = {
    schema_version: 1,
    brief: row.brief,
    clarifications: row.plan.answers,
    mode: row.mode,
    audience: row.audience,
    budget_tier: row.tier,
    claims: included.map(({ claim, id, notes }) => ({
      id,
      text: claim.text,
      confidence: claim.confidence,
      sources: [sourceId.get(sourceKey(claim.url, claim.quote))!],
      verification: {
        status: claim.verification === "verified" ? "verified" : "unverified",
        method: claim.verification === "verified" ? "URL resolved and exact quote matched" : "URL resolved but exact quote was missing",
      },
      sub_question: questionText(claim.sub_question),
      ...(notes?.note ? { note: notes.note } : {}),
    })),
    sources,
    open_questions: row.research.openQuestions.map(questionText),
    assumptions: row.decision?.assumptions ?? [],
    contradictions: row.decision?.contradictions.map((item) => `${item.sub_question}: ${item.resolution}`) ?? [],
    run: {
      tokens: usage.tokens,
      cost_usd: usage.cost,
      searches: toolEvents.filter((tool) => tool.includes("search")).length,
      fetches: toolEvents.filter((tool) => tool.includes("fetch")).length,
      rounds: row.research.rounds.length,
      stopped_because: row.research.stopReason,
    },
  };
  const body = row.decision
    ? DecisionRecordBodySchema.parse({
      schema: "theoria-decision-record",
      ...common,
      decision: decisionExport(row.decision, new Set(included.map(({ id }) => id))),
    })
    : ResearchBundleBodySchema.parse({ schema: "theoria-research-bundle", ...common });
  const bundle = { ...body, integrity: sha256(JSON.stringify(body)) };
  // Claim text, notes and questions are free strings; a newline inside one would break the one-item-per-line companion.
  const oneLine = (value: string) => value.replaceAll(/\s+/g, " ").trim();
  const llms = LlmsCompanionSchema.parse([
    bundle.schema === "theoria-decision-record" ? "# Theoria decision record" : "# Theoria research bundle",
    "",
    ...(bundle.schema === "theoria-decision-record"
      ? [
        "## Decision",
        `- ${oneLine(bundle.decision.context.decision)}`,
        `- Recommendation: ${oneLine(bundle.decision.outcome)} (confidence ${bundle.decision.confidence})`,
        "",
        "## What would change the answer",
        ...bundle.decision.what_would_change.map((item) => `- ${oneLine(item)}`),
        "",
        "## Assumptions",
        ...(bundle.assumptions.length ? bundle.assumptions.map((item) => `- ${oneLine(item)}`) : ["- None"]),
        "",
      ]
      : []),
    "## Claims",
    ...bundle.claims.map((claim) => {
      const source = bundle.sources.find((item) => item.id === claim.sources[0])!;
      return `- [${claim.verification.status}] ${oneLine(claim.text)} — [source](${source.url})${claim.note ? ` — Note: ${oneLine(claim.note)}` : ""}`;
    }),
    "",
    "## Open questions",
    ...(bundle.open_questions.length ? bundle.open_questions.map((question) => `- ${oneLine(question)}`) : ["- None"]),
    "",
  ].join("\n"));
  const droppedClaims = (row.verification.droppedClaims ?? [])
    .map((claim, index) => ({ claim, id: `d${index + 1}`, notes: row.claim_notes[`d${index + 1}`] }))
    .filter(({ notes: item }) => !item?.excluded);
  const notes = [
    ...included.filter(({ notes: item }) => item?.note).map(({ id, notes: item }) => `- ${id}: ${item!.note}`),
    ...droppedClaims.flatMap(({ id, notes: item }) => item?.note ? [`- ${id}: ${item.note}`] : []),
  ];
  const markdown = [
    row.report.trimEnd(),
    verificationAppendix(included.map(({ claim }) => claim), droppedClaims.map(({ claim }) => claim)),
    ...(notes.length ? [["## Notes", ...notes].join("\n")] : []),
    "",
  ].join("\n\n");
  const text = markdown
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1 ($2)")
    .replace(/^[-*]\s+/gm, "• ");
  return { bundle, llms, markdown, text };
}
