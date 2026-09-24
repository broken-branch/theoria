import type { Tier } from "@theoria/core";

export interface TierKnobs {
  /** Question tree entries at most. */
  subQuestions: number;
  /** P: researchers per round. */
  researchers: number;
  /** R: rounds at most. */
  rounds: number;
  /** Claims returned by each researcher at most. */
  claims: number;
  /** Searches and fetches per run; their sum is the hard tool-call cap. */
  searches: number;
  fetches: number;
  /** Tokens (in + out, every role) at which research stops at 0.8 × this. */
  tokenCeiling: number;
}

/** Calibrated ceilings from runs 0027 and 0029; the gate catches unusual runs rather than ordinary ones. */
export const TIERS: Record<Tier, TierKnobs> = {
  quick: { subQuestions: 3, researchers: 1, rounds: 1, claims: 4, searches: 4, fetches: 2, tokenCeiling: 300_000 },
  standard: { subQuestions: 8, researchers: 3, rounds: 1, claims: 16, searches: 15, fetches: 10, tokenCeiling: 1_200_000 },
  deep: { subQuestions: 8, researchers: 4, rounds: 2, claims: 16, searches: 40, fetches: 30, tokenCeiling: 2_500_000 },
  exhaustive: { subQuestions: 8, researchers: 4, rounds: 3, claims: 16, searches: 100, fetches: 70, tokenCeiling: 5_000_000 },
};

/** A researcher's limits: its claims cap and the run's searches and fetches spread over P × R calls, at least one each. */
export function perResearcher(knobs: TierKnobs): { searches: number; fetches: number; claims: number } {
  const calls = knobs.researchers * knobs.rounds;
  return { searches: Math.max(1, Math.floor(knobs.searches / calls)), fetches: Math.max(1, Math.floor(knobs.fetches / calls)), claims: knobs.claims };
}
