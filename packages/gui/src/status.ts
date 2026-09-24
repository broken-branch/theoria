import type { RunStore } from "@theoria/core";
import type { RunProgress } from "@theoria/engine";

export type StatusWaiting = "clarify" | "plan" | "card" | null;

export function statusWaiting(card: boolean, pendingQuestions: number | undefined): StatusWaiting {
  if (card) return "card";
  if (pendingQuestions === undefined) return null;
  return pendingQuestions > 0 ? "clarify" : "plan";
}

export function serverStatus(store: RunStore, activeRunId: string | undefined, progress: RunProgress | undefined, waiting: StatusWaiting) {
  const recent = store.listRuns().slice(-5).reverse().map((row) => ({
    id: row.id,
    brief: (row.brief.split("\n", 1)[0] ?? "").slice(0, 80),
    mode: row.mode,
    tier: row.tier,
    status: row.status,
    startedAt: row.created_at,
    ...(row.finished_at === null ? {} : { finishedAt: row.finished_at }),
  }));
  const row = activeRunId === undefined ? undefined : store.getRun(activeRunId);
  return {
    run: row && progress
      ? {
          id: row.id,
          brief: (row.brief.split("\n", 1)[0] ?? "").slice(0, 80),
          mode: row.mode,
          tier: row.tier,
          stage: progress.stage,
          ...(progress.round === undefined ? {} : { round: progress.round }),
          waiting,
          spend: {
            tokens: progress.spend.tokens,
            tokenCeiling: progress.spend.tokenCeiling,
            costUsdEstimate: progress.spend.costUsdEstimate,
            elapsedMs: progress.spend.elapsedMs,
          },
          startedAt: row.created_at,
        }
      : null,
    recent,
  };
}
