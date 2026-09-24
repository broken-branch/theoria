import type { Intake, Mode, Tier } from "@theoria/core";
import { TIERS } from "@theoria/engine";

// Runs 0027, 0029 and cbf3545e's measured timings.
const TIER_TIMES: Record<Tier, string> = {
  quick: "about 4 minutes",
  standard: "about 6 minutes",
  deep: "about 8 minutes",
  exhaustive: "about 11 minutes",
};

export interface IntakeResponse {
  id: string;
  proposal: Intake;
  tiers: Record<Tier, { calls: number; time: string; subQuestions: number }>;
}

export function intakeResponse(id: string, proposal: Intake, mode: Mode): IntakeResponse {
  const criticCalls = mode === "decision" ? 2 : 0; // every non-Quick decision run adds the critic and the lead
  const tiers = Object.fromEntries(
    (Object.entries(TIERS) as [Tier, (typeof TIERS)[Tier]][]).map(([tier, knobs]) => [
      tier,
      { calls: knobs.rounds * (knobs.researchers + 1) + 3 + (tier === "quick" ? 0 : criticCalls), time: TIER_TIMES[tier], subQuestions: knobs.subQuestions },
    ]),
  ) as IntakeResponse["tiers"];
  const proposedCap = TIERS[proposal.tier].subQuestions;
  return { id, proposal: { ...proposal, tree: proposal.tree.slice(0, proposedCap) }, tiers };
}
