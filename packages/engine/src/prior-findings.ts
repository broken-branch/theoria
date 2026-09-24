import type { Claim, RunStore, Scope } from "@theoria/core";
import { normalise } from "./ledger.ts";

/** What a done run verified for one of this run's sub-questions, keyed to this run's index. */
export interface PriorFindings {
  index: number;
  runId: string;
  claims: Claim[];
}

/**
 * The prior-findings cache: for each sub-question whose fingerprint matches one a done run in the store verified
 * claims for, that run's verified claims. When several done runs match, the latest wins; nothing fuzzier than the
 * normalised text matches.
 */
export function priorFindings(store: RunStore, scope: Scope): PriorFindings[] {
  const byFingerprint = new Map<string, { runId: string; claims: Claim[] }>();
  for (const row of store.listVerifiedClaims()) {
    const key = normalise(row.question);
    const entry = byFingerprint.get(key);
    if (entry?.runId === row.run_id) entry.claims.push(row.claim);
    else byFingerprint.set(key, { runId: row.run_id, claims: [row.claim] });
  }
  return scope.subQuestions.flatMap(({ question }, i) => {
    const entry = byFingerprint.get(normalise(question));
    return entry ? [{ index: i + 1, runId: entry.runId, claims: entry.claims }] : [];
  });
}
