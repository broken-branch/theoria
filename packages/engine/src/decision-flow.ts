import type { Criterion, DecisionRecord, Research, RunStore, Scope, Stakes, Tier } from "@theoria/core";
import type { ModelClient } from "@theoria/providers";
import { contradictionCard, LOW_CONFIDENCE, PROBE, stakesCard, TRUST_PREFIX, type DecisionCard } from "./cards.ts";
import { critique } from "./critic.ts";
import { claimId, DECISION_WRITER_SYSTEM, DecisionWriterSchema, decisionRecord, decisionWriterPrompt } from "./decision.ts";
import { Ledger } from "./ledger.ts";
import { researcher } from "./researcher.ts";
import { perResearcher, TIERS } from "./tiers.ts";
import { verificationRecord, verifyClaims, type VerificationResult } from "./verify/index.ts";

/** §3.4: on quick the critic is skipped and the writer's confidence is lowered by this much. */
const QUICK_CONFIDENCE_PENALTY = 0.1;
const PROBE_FOCUS =
  "The sources on this sub-question contradict each other. Find the primary source, or two independent ones, that " +
  "settle which is right; return nothing if none exists.";

interface DecisionFlowInput {
  runId: string;
  brief: string;
  scope: Scope;
  criteria: readonly Criterion[];
  research: Research;
  /** A probe appends what it verifies here, so the ids Review and the export address stay positional. */
  verification: VerificationResult;
  tier: Tier;
  stakes: Stakes;
  signal: AbortSignal;
  fetch?: typeof globalThis.fetch | undefined;
  store: RunStore;
  ask: (card: DecisionCard) => Promise<string>;
  stage: (stage: "write" | "decision" | "critic") => void;
}

const list = (ids: readonly string[]) => (ids.length ? ids.join(", ") : "nothing");

/**
 * Decision mode after VERIFY: the record is written, each contradiction the recommendation rests on is put to the
 * user (trigger 2), the critic objects and the lead answers above Quick, and a low-confidence pick with high stakes
 * goes to the user (trigger 3). Every card goes through the one `decide` seam (0013).
 */
export async function decisionFlow(client: ModelClient, input: DecisionFlowInput): Promise<DecisionRecord> {
  const { runId, scope, criteria, verification, signal, store } = input;
  const omit = new Set<string>();
  const rulings: string[] = [];
  const contradictions: DecisionRecord["contradictions"] = [];

  const write = async (): Promise<DecisionRecord> => {
    input.stage("write");
    const { output } = await client.complete({
      role: "writer",
      system: DECISION_WRITER_SYSTEM,
      prompt: decisionWriterPrompt({ brief: input.brief, scope, criteria, verification, research: input.research, omit, rulings }),
      schema: DecisionWriterSchema,
      effort: "high",
      signal,
    });
    return { ...decisionRecord(output, criteria, verification, omit), contradictions };
  };

  const probe = async (index: number): Promise<string[]> => {
    const ledger = new Ledger();
    ledger.add(verification.claims);
    const limits = perResearcher(TIERS[input.tier]);
    let tools = 0;
    const { output } = await researcher(client, {
      scope,
      ledger,
      subQuestions: [index],
      focus: PROBE_FOCUS,
      limits,
      effort: "max",
      signal,
      canUseTool: () => (tools++ < limits.searches + limits.fetches ? "allow" : "tool_cap"),
    });
    const known = ledger.claims.length;
    ledger.add(output.claims.filter((claim) => claim.sub_question === index));
    const result = await verifyClaims(ledger.claims.slice(known), { signal, ...(input.fetch ? { fetch: input.fetch } : {}) });
    const first = verification.claims.length;
    verification.claims.push(...result.claims);
    verification.dropped.push(...result.dropped);
    verification.counts.verified += result.counts.verified;
    verification.counts.flagged += result.counts.flagged;
    verification.counts.dropped += result.counts.dropped;
    verification.elapsedMs += result.elapsedMs;
    store.setVerification(runId, verificationRecord(verification));
    return result.claims.map((_, offset) => claimId(first + offset));
  };

  let record = await write();

  const settled = new Set<number>();
  for (;;) {
    const cited = [...new Set(record.options.find((option) => option.name === record.recommendation)?.scores.flatMap((cell) => cell.claims) ?? [])];
    const subQuestionOf = (id: string) => verification.claims[Number(id.slice(1)) - 1]?.sub_question;
    const disputed = input.research.contradicted.find((index) => !settled.has(index) && cited.some((id) => subQuestionOf(id) === index));
    if (disputed === undefined) break;
    settled.add(disputed);
    const question = scope.subQuestions[disputed - 1]?.question ?? `Sub-question ${disputed}`;
    const claims = verification.claims.flatMap((claim, i) =>
      claim.sub_question === disputed && claim.verification === "verified" && !omit.has(claimId(i)) ? [{ id: claimId(i), claim }] : [],
    );
    input.stage("decision");
    const answer = await input.ask(contradictionCard({ question, claims, cited: cited.filter((id) => subQuestionOf(id) === disputed) }));
    if (answer === PROBE) {
      const added = await probe(disputed);
      contradictions.push({ sub_question: question, resolution: `A targeted probe at maximum effort added ${list(added)}.` });
      rulings.push(`On "${question}" the sources contradicted each other; a targeted probe added ${list(added)}.`);
    } else {
      const trusted = answer.slice(TRUST_PREFIX.length);
      const setAside = claims.filter(({ claim }) => claim.url !== trusted).map(({ id }) => id);
      for (const id of setAside) omit.add(id);
      const note = `Set aside at the contradiction card: the user trusted ${trusted} on "${question}".`;
      store.setClaimNotes(runId, { ...store.getRun(runId)?.claim_notes, ...Object.fromEntries(setAside.map((id) => [id, { excluded: true, note }])) });
      contradictions.push({ sub_question: question, resolution: `The user trusted ${trusted}; ${list(setAside)} was set aside.` });
      rulings.push(`On "${question}" trust ${trusted}; ${list(setAside)} was set aside and must inform no cell and no prose.`);
    }
    record = await write();
  }

  if (input.tier === "quick") {
    record = {
      ...record,
      confidence: Math.max(0, Math.round((record.confidence - QUICK_CONFIDENCE_PENALTY) * 100) / 100),
      confidence_lowered_by: QUICK_CONFIDENCE_PENALTY,
    };
  } else {
    input.stage("critic");
    record = { ...record, ...(await critique(client, { record, scope, verification, omit, signal })) };
  }

  if (input.stakes === "high" && record.confidence < LOW_CONFIDENCE) {
    input.stage("decision");
    const pick = await input.ask(stakesCard(record));
    record = { ...record, writer_recommendation: record.writer_recommendation ?? record.recommendation, recommendation: pick, recommended_by: "user" };
  }
  return record;
}
