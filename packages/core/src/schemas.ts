import { z } from "zod";

export const ModeSchema = z.enum(["research", "decision"]);
export type Mode = z.infer<typeof ModeSchema>;

export const AudienceSchema = z.enum(["human", "ai", "both"]);
export type Audience = z.infer<typeof AudienceSchema>;

export const TierSchema = z.enum(["quick", "standard", "deep", "exhaustive"]);
export type Tier = z.infer<typeof TierSchema>;

/** Decision mode: high stakes lets §3.3's third card fire on a low-confidence recommendation. */
export const StakesSchema = z.enum(["normal", "high"]);
export type Stakes = z.infer<typeof StakesSchema>;

export const EffortSchema = z.enum(["low", "medium", "high", "xhigh", "max"]);
export type Effort = z.infer<typeof EffortSchema>;

/** The engine's model roles (proposal §3); every `ModelRequest` and `calls` row names one. */
export const RoleSchema = z.enum(["intake", "scope", "lead", "researcher", "writer", "critic"]);
export type Role = z.infer<typeof RoleSchema>;

export const UsageSchema = z.object({
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  costUsdEstimate: z.number().nonnegative(),
});
export type Usage = z.infer<typeof UsageSchema>;

/** One recorded provider response: what a fixture under `fixtures/` holds and what the replay client returns. */
export const RecordedCompletionSchema = z.object({
  output: z.json(),
  usage: UsageSchema,
  elapsedMs: z.number().int().nonnegative(),
  /** Tool calls the model made during the call, by tool name: replayed as `call.tool` events. */
  toolCalls: z.record(z.string(), z.number().int().nonnegative()).optional(),
  /** Ordered tool turns and their provider-reported usage, for replaying an in-flight spend gate. */
  toolTurns: z.array(z.object({ tool: z.string(), usage: UsageSchema })).optional(),
});
export type RecordedCompletion = z.infer<typeof RecordedCompletionSchema>;

/** `fixtures/eval.json`: each replay set's mode, tier and recordings in call order, for `scripts/eval.ts`. */
export const EvalRegistrySchema = z.record(z.string(), z.object({ mode: ModeSchema, tier: TierSchema, completions: z.array(z.string()) }));

export const CriterionSchema = z.object({
  name: z.string().min(1),
  weight: z.number().min(0).max(1),
});
export type Criterion = z.infer<typeof CriterionSchema>;

/** INTAKE's structured output: the JSON schema handed to the model and the validator for what comes back. */
const ClarifyingQuestionSchema = z
  .object({
    question: z.string().min(1),
    choices: z
      .array(z.string().min(1))
      .min(2)
      .max(4)
      .describe("Short, distinct answers the user picks from by clicking; the user can also type another."),
    default: z.string().min(1).describe("One of the choices, verbatim."),
  })
  // JSON schema cannot say "one of the choices"; the description tells the model, this check holds it to it.
  .refine((q) => q.choices.includes(q.default), { message: "default must be one of the choices", path: ["default"] });

export const IntakeSchema = z.object({
  questions: z.array(ClarifyingQuestionSchema).max(4),
  tree: z.array(z.string().min(1)).min(1).max(8),
  tier: TierSchema,
  /** Decision mode only: the proposed criteria the user confirms. */
  criteria: z.array(CriterionSchema).max(8).optional(),
});
export type Intake = z.infer<typeof IntakeSchema>;

/** What the user settled after intake: stored on the run as `plan`. The final tier is the run's `tier` column. */
export const PlanSchema = z.object({
  answers: z.array(z.object({
    question: z.string(),
    answer: z.string(),
    /** Older run rows predate export and parse as an explicitly non-default answer. */
    default_taken: z.boolean().default(false),
  })),
  tree: z.array(z.string()),
  criteria: z.array(CriterionSchema).optional(),
});
export type Plan = z.infer<typeof PlanSchema>;

/** SCOPE's structured output and the run's `scope`: the research brief the writer (and later the lead) works from. */
export const ScopeSchema = z.object({
  northStar: z.string().min(1),
  subQuestions: z.array(z.object({ question: z.string().min(1), sufficiency: z.string().min(1) })).min(1).max(8),
});
export type Scope = z.infer<typeof ScopeSchema>;

/** One researcher finding: a compressed claim with the page that supports it, never the page itself. */
export const ClaimSchema = z.object({
  text: z.string().min(1).max(240).describe("One sentence stating the claim."),
  url: z.url().describe("The page that supports the claim."),
  quote: z
    .string()
    .min(1)
    .max(320)
    .describe(
      "Copy 8-40 words exactly as they appear on the page, from one sentence or two adjacent ones; never rephrase, " +
        "never summarise. A claim without such a span is not a claim.",
    ),
  confidence: z.number().min(0).max(1),
  sub_question: z.number().int().min(1).describe("1-based index of the sub-question the claim answers."),
  load_bearing: z.boolean().describe("The sub-question's answer depends on this claim."),
  primary: z
    .boolean()
    .describe("The page is the primary source: the documentation, specification, release note, paper or dataset itself, not a report of it."),
});
export type Claim = z.infer<typeof ClaimSchema>;

/** RESEARCHER's structured output: claims only, bounded by the run's tier. */
export const researcherOutputSchema = (maxClaims: number) => z.object({ claims: z.array(ClaimSchema).max(maxClaims) });
export type ResearcherOutput = z.infer<ReturnType<typeof researcherOutputSchema>>;

/** LEAD's structured output each round: which open sub-questions each researcher takes, and what to look for. */
export const LeadSchema = z.object({
  assignments: z
    .array(z.object({ focus: z.string().min(1), sub_questions: z.array(z.number().int().min(1)).min(1) }))
    .min(1)
    .max(4),
  contradicted: z.array(z.number().int().min(1)).describe("Sub-questions whose claims so far contradict each other."),
});
export type Lead = z.infer<typeof LeadSchema>;

export const StopReasonSchema = z.enum(["sufficient", "novelty", "spend", "rounds", "tool_cap", "stopped"]);
export type StopReason = z.infer<typeof StopReasonSchema>;

/** What RESEARCH leaves on the run: why it stopped, what each round cost, which sub-questions stayed open. */
export const ResearchSchema = z.object({
  stopReason: StopReasonSchema,
  rounds: z.array(
    z.object({
      usage: UsageSchema,
      toolCalls: z.number().int().nonnegative(),
      claimsReturned: z.number().int().nonnegative(),
      newClaims: z.number().int().nonnegative(),
    }),
  ),
  openQuestions: z.array(z.number().int().min(1)),
  /** Sub-questions the lead flagged as contradicted in any round; older rows predate the field. */
  contradicted: z.array(z.number().int().min(1)).default([]),
});
export type Research = z.infer<typeof ResearchSchema>;

/**
 * Mechanical citation verification totals and wall-clock, recorded separately from model-call usage. A claim the
 * prior-findings cache supplied names the done run it was verified in as `priorRun`.
 */
export const VerificationSchema = z.object({
  verified: z.number().int().nonnegative(),
  flagged: z.number().int().nonnegative(),
  dropped: z.number().int().nonnegative(),
  elapsedMs: z.number().int().nonnegative(),
  claims: z.array(ClaimSchema.extend({ verification: z.enum(["verified", "quote-missing"]), priorRun: z.string().optional() })).optional(),
  droppedClaims: z.array(ClaimSchema.extend({ verification: z.literal("unreachable"), priorRun: z.string().optional() })).optional(),
});
export type Verification = z.infer<typeof VerificationSchema>;

/** CRITIC's structured output: a premortem's objections, each aimed at an option or at one cell of the matrix. */
export const CriticObjectionSchema = z.object({
  target: z.object({
    option: z.string().min(1).describe("The option objected to, by its exact name."),
    criterion: z.string().min(1).optional().describe("Given, the objection is to that option's cell for this criterion."),
  }),
  objection: z.string().min(1).describe("One or two sentences: why the recommendation could fail here."),
  evidence_to_settle: z.string().min(1).describe("The finding that would settle the objection either way."),
});
export const CriticSchema = z.object({ objections: z.array(CriticObjectionSchema).min(1).max(6) });
export type Critic = z.infer<typeof CriticSchema>;

/** The lead's structured answer to the critic: one answer per objection, from the ledger, or a changed pick. */
export const CriticAnswersSchema = z.object({
  answers: z.array(
    z.object({
      answer: z.string().min(1).describe("How the objection is met, or conceded."),
      claims: z.array(z.string()).describe("Ids of the verified claims the answer rests on; empty when conceding."),
    }),
  ),
  recommendation: z.string().min(1).describe("The recommended option after the answers, by its exact name: the same, or a changed pick."),
});
export type CriticAnswers = z.infer<typeof CriticAnswersSchema>;

export const ClaimNotesSchema = z.record(
  z.string(),
  z.object({ excluded: z.boolean(), note: z.string() }),
);
export type ClaimNotes = z.infer<typeof ClaimNotesSchema>;

/**
 * The decision record (proposal §3.4): the decision writer returns it as JSON and the report is rendered from it.
 * `criteria` is filled from the confirmed plan and the fields after `open_questions` by the engine after the
 * critic and the cards, so the writer is handed the schema without them.
 */
export const DecisionRecordSchema = z.object({
  frame: z.object({
    decision: z.string().min(1).describe("One sentence naming the decision to make."),
    reversibility: z.string().min(1).describe("How costly it is to undo the decision once taken."),
    constraints: z.array(z.string().min(1)).describe("The constraints any option must satisfy."),
  }),
  options: z
    .array(
      z.object({
        name: z.string().min(1),
        summary: z.string().min(1).describe("One sentence saying what taking this option means."),
        scores: z
          .array(
            z.object({
              criterion: z.string().min(1).describe("A confirmed criterion, by its exact name."),
              score: z.number().min(0).max(1).describe("How well the option meets the criterion, 0 to 1."),
              claims: z.array(z.string().min(1)).describe("Ids of the verified claims the score rests on; empty when none supports it."),
            }),
          )
          .describe("One entry per confirmed criterion: the option's row of the evidence matrix."),
      }),
    )
    .min(2)
    .max(6)
    .describe("The options considered, always including doing nothing."),
  criteria: z.array(CriterionSchema),
  recommendation: z.string().min(1).describe("The recommended option, by its exact name."),
  confidence: z.number().min(0).max(1),
  rationale: z.string().min(1).describe("Exactly three sentences: why this option, on the evidence given."),
  what_would_change: z.array(z.string().min(1)).min(1).describe("Findings that would change the recommendation."),
  assumptions: z
    .array(z.string().min(1))
    .default([])
    .describe("What the recommendation takes as given that no claim establishes; empty when nothing."),
  risks: z.array(z.object({ risk: z.string().min(1), mitigation: z.string().min(1) })),
  open_questions: z.array(z.string().min(1)),
  /** The critic's objections with the lead's answers (standard and deep); empty on quick, where `confidence_lowered_by` applies. */
  objections: z.array(CriticObjectionSchema.extend({ answer: z.string().min(1), claims: z.array(z.string()) })).default([]),
  confidence_lowered_by: z.number().min(0).max(1).default(0),
  /** §3.3 trigger 2: each contradicted sub-question the recommendation rested on, and how the user settled it. */
  contradictions: z.array(z.object({ sub_question: z.string().min(1), resolution: z.string().min(1) })).default([]),
  /** Who made the pick: the writer, the lead answering the critic (§3.4), or the user at the stakes card (§3.3). */
  recommended_by: z.enum(["writer", "lead", "user"]).default("writer"),
  /** The writer's pick, kept when the lead or the user replaced it. */
  writer_recommendation: z.string().min(1).optional(),
});
export type DecisionRecord = z.infer<typeof DecisionRecordSchema>;
