import { reportWithAppendix, type RunStore } from "@theoria/core";
import { knownOf, novelty, reviewOf, TIERS, type RunProgress } from "@theoria/engine";

/** The Running and Review screens' state for a run this server did not execute, rebuilt from its row (0005). */
export function reconstructedProgress(store: RunStore, runId: string): RunProgress | undefined {
  const row = store.getRun(runId);
  if (!row) return undefined;
  const calls = store.listCalls(runId);
  const usage = calls.reduce(
    (sum, call) => ({ inputTokens: sum.inputTokens + call.input_tokens, outputTokens: sum.outputTokens + call.output_tokens, costUsdEstimate: sum.costUsdEstimate + call.cost_usd_estimate, elapsedMs: sum.elapsedMs + call.elapsed_ms }),
    { inputTokens: 0, outputTokens: 0, costUsdEstimate: 0, elapsedMs: 0 },
  );
  const rounds = row.research?.rounds ?? [];
  const open = new Set(row.research?.openQuestions ?? row.scope?.subQuestions.map((_, index) => index + 1) ?? []);
  const verifiedClaims = [...(row.verification?.claims ?? []), ...(row.verification?.droppedClaims ?? [])];
  const review = row.status === "done" && row.verification && row.research && row.scope
    ? reviewOf(row.verification, row.research, row.scope)
    : undefined;
  if (review) {
    review.claims = review.claims.map((claim) => ({ ...claim, ...row.claim_notes[claim.id] }));
  }
  return {
    stage: row.verification ? "write" : row.research ? "verify" : row.scope ? "research" : row.plan ? "scope" : "intake",
    ...(rounds.length ? { round: rounds.length } : {}),
    questions: row.scope?.subQuestions.map((item, index) => {
      const claims = verifiedClaims.filter((claim) => claim.sub_question === index + 1);
      const known = knownOf(claims);
      return {
        question: item.question,
        sufficient: !open.has(index + 1),
        ...(row.verification ? { claims: claims.length } : {}),
        ...(known ? { known } : {}),
      };
    }) ?? [],
    claims: rounds.reduce((sum, round) => sum + round.newClaims, 0),
    novelty: rounds.map((round, index) => ({ round: index + 1, value: novelty(round) })),
    spend: { ...usage, tokens: usage.inputTokens + usage.outputTokens, tokenCeiling: TIERS[row.tier].tokenCeiling },
    mode: row.mode,
    audience: row.audience,
    ...(row.status === "done" && row.report
      ? { done: true, report: reportWithAppendix(row.report, row.verification?.claims ?? [], row.verification?.droppedClaims ?? []) }
      : {}),
    ...(review ? { review } : {}),
  };
}
