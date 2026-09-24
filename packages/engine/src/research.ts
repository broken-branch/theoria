import type { ModelEvent, Research, Scope, StopReason, Tier, Usage } from "@theoria/core";
import type { ModelClient, ToolGate } from "@theoria/providers";
import { lead } from "./lead.ts";
import { Ledger } from "./ledger.ts";
import type { PriorFindings } from "./prior-findings.ts";
import { researcher } from "./researcher.ts";
import { TIERS, perResearcher, type TierKnobs } from "./tiers.ts";

const NOVELTY_FLOOR = 0.15;
const SPEND_FRACTION = 0.8;
const ESCALATE_AFTER_ATTEMPTS = 2;
const ESCALATION_FOCUS =
  "Last attempt at maximum effort: earlier rounds found no usable source, or sources that contradict each other. " +
  "Find a primary source or two independent ones, or return nothing.";

export interface ResearchInput {
  scope: Scope;
  tier: Tier;
  /** Explicit knobs are used by the bottom-up calibration harness; ordinary runs use their tier preset. */
  knobs?: TierKnobs;
  /** The run's usage so far, every role included: the spend the ceiling is measured against. */
  usage: () => Usage;
  /** The prior-findings cache's claims, known to the lead before round 1; a sub-question they make sufficient is not researched. */
  known?: readonly PriorFindings[];
  signal: AbortSignal;
  /** Called at the round boundary, so pause and stop never interrupt a researcher mid-call. */
  beforeRound?: (round: number) => Promise<"continue" | "stop">;
  decide: (fork: BudgetFork) => Promise<"spend" | "write_up" | "unbounded">;
  progress?: (progress: ResearchProgress) => void;
}

export interface BudgetFork {
  stopReason: "spend" | "rounds" | "tool_cap";
  openQuestions: { question: string; claims: number }[];
  estimatedTokens: number;
  break: number;
}

export interface QuestionProgress {
  question: string;
  sufficient: boolean;
  claims?: number;
  known?: { run: string; claims: number };
}

export interface ResearchProgress {
  round: number;
  questions: QuestionProgress[];
  claims: number;
  novelty: { round: number; value: number }[];
}

/** The claims a sub-question already had from an earlier run, for the "known from run" summary a user sees. */
export function knownOf(claims: readonly { priorRun?: string | undefined }[]): QuestionProgress["known"] {
  const known = claims.filter((claim) => claim.priorRun !== undefined);
  const run = known[0]?.priorRun;
  return run ? { run, claims: known.length } : undefined;
}

export function novelty(round: Research["rounds"][number]): number {
  return round.claimsReturned === 0 ? 0 : round.newClaims / round.claimsReturned;
}

function usageSince(before: Usage, after: Usage): Usage {
  return {
    inputTokens: after.inputTokens - before.inputTokens,
    outputTokens: after.outputTokens - before.outputTokens,
    costUsdEstimate: after.costUsdEstimate - before.costUsdEstimate,
  };
}

/**
 * Proposal §3's RESEARCH loop. Every stop rule and cap here is mechanical, computed from the ledger and the
 * client's events; no model output can extend a run.
 */
export async function research(client: ModelClient, input: ResearchInput): Promise<{ ledger: Ledger; research: Research }> {
  const { scope, signal } = input;
  const knobs = input.knobs ?? TIERS[input.tier];
  let toolCap = knobs.searches + knobs.fetches;
  const limits = perResearcher(knobs);
  const ledger = new Ledger();
  for (const prior of input.known ?? []) {
    ledger.add(prior.claims.map((claim) => ({ ...claim, sub_question: prior.index, priorRun: prior.runId })));
  }
  const indices = scope.subQuestions.map((_, i) => i + 1);
  const attempts = new Map<number, number>();
  const escalated = new Set<number>();
  const contradicted = new Set<number>();
  const rounds: Research["rounds"] = [];
  let roundLimit = knobs.rounds;
  let tokenAllowance = knobs.tokenCeiling;
  let unbounded = false;
  let budgetBreaks = 0;

  let toolCalls = 0;
  let spendDenied = false;
  const countTools = (event: ModelEvent) => {
    if (event.type === "call.tool") toolCalls++;
  };
  client.events.on("event", countTools);
  const spent = () => {
    const usage = input.usage();
    return usage.inputTokens + usage.outputTokens;
  };
  const canUseTool: ToolGate = (_tool, inFlightUsage) => {
    if (unbounded) return "allow";
    const inFlightTokens = inFlightUsage.inputTokens + inFlightUsage.outputTokens;
    if (spent() + inFlightTokens >= SPEND_FRACTION * tokenAllowance) {
      spendDenied = true;
      return "spend";
    }
    return toolCalls < toolCap ? "allow" : "tool_cap";
  };
  const budgetStop = (): StopReason | undefined =>
    unbounded ? undefined : spendDenied ? "spend" : toolCalls >= toolCap ? "tool_cap" : spent() >= SPEND_FRACTION * tokenAllowance ? "spend" : undefined;
  const settled = (index: number) => ledger.sufficient(index) || escalated.has(index);
  const record = (stopReason: StopReason): Research => ({
    stopReason,
    rounds,
    openQuestions: indices.filter((index) => !ledger.sufficient(index)),
    contradicted: [...contradicted].sort((a, b) => a - b),
  });
  const snapshot = (round: number): ResearchProgress => ({
    round,
    questions: scope.subQuestions.map((item, index) => {
      const claims = ledger.forSubQuestion(index + 1);
      const known = knownOf(claims);
      return { question: item.question, sufficient: ledger.sufficient(index + 1), claims: claims.length, ...(known ? { known } : {}) };
    }),
    claims: ledger.claims.length,
    novelty: rounds.map((item, index) => ({ round: index + 1, value: novelty(item) })),
  });

  const runResearchers = async (jobs: { subQuestions: number[]; focus: string; effort: "high" | "max" }[]) => {
    let returned = 0;
    let added = 0;
    const results = await Promise.allSettled(
      jobs.map((job) => {
        for (const index of job.subQuestions) attempts.set(index, (attempts.get(index) ?? 0) + 1);
        return researcher(client, { scope, ledger, ...job, limits, signal, canUseTool });
      }),
    );
    for (const [i, result] of results.entries()) {
      if (result.status === "fulfilled") {
        // A claim for a sub-question the researcher was not given is dropped: the writer would never see it.
        const assigned = jobs[i]?.subQuestions ?? [];
        const counts = ledger.add(result.value.output.claims.filter((claim) => assigned.includes(claim.sub_question)));
        returned += counts.returned;
        added += counts.added;
      } else {
        throw result.reason;
      }
    }
    return { returned, added };
  };

  try {
    for (let round = 1; ; round++) {
      if ((await input.beforeRound?.(round)) === "stop") {
        return { ledger, research: record("stopped") };
      }
      input.progress?.(snapshot(round));
      // Only the cache can settle everything before a round: the loop ends there and the lead is never called.
      if (indices.every(settled)) return { ledger, research: record("sufficient") };
      const before = input.usage();
      const toolsBefore = toolCalls;
      const open = indices.filter((index) => !settled(index));
      const { output: plan } = await lead(client, { scope, ledger, open, round, rounds: roundLimit, researchers: knobs.researchers, signal });
      // The lead proposes; the tier decides: at most P researchers, on open sub-questions only.
      const claimed = new Set<number>();
      const jobs = plan.assignments
        .slice(0, knobs.researchers)
        .map((a) => ({
          subQuestions: a.sub_questions.filter((index) => {
            if (!open.includes(index) || claimed.has(index)) return false;
            claimed.add(index);
            return true;
          }),
          focus: a.focus,
          effort: "high" as const,
        }))
        .filter((job) => job.subQuestions.length > 0);
      if (jobs.length === 0) throw new Error(`lead assigned no open sub-question in round ${round}`);
      const counts = await runResearchers(jobs);
      for (const index of plan.contradicted) contradicted.add(index);

      if (budgetStop() === undefined) {
        const stuck = open.filter(
          (index) =>
            (attempts.get(index) ?? 0) >= ESCALATE_AFTER_ATTEMPTS &&
            (ledger.forSubQuestion(index).length === 0 || plan.contradicted.includes(index)),
        );
        for (const index of stuck) escalated.add(index);
        if (stuck.length > 0) {
          const extra = await runResearchers(stuck.map((index) => ({ subQuestions: [index], focus: ESCALATION_FOCUS, effort: "max" })));
          counts.returned += extra.returned;
          counts.added += extra.added;
        }
      }

      // The round's record and its novelty both count the escalation's claims: it ran in the round and spent its budget.
      rounds.push({ usage: usageSince(before, input.usage()), toolCalls: toolCalls - toolsBefore, claimsReturned: counts.returned, newClaims: counts.added });
      const roundNovelty = novelty(rounds.at(-1)!);
      input.progress?.(snapshot(round));
      const stopReason =
        budgetStop() ??
        (indices.every(settled) ? "sufficient" : roundNovelty < NOVELTY_FLOOR ? "novelty" : round >= roundLimit ? "rounds" : undefined);
      if (stopReason !== undefined) {
        const openQuestions = indices
          .filter((index) => !settled(index))
          .map((index) => ({ question: scope.subQuestions[index - 1]?.question ?? `Sub-question ${index}`, claims: ledger.forSubQuestion(index).length }));
        if (input.tier !== "quick" && !unbounded && openQuestions.length > 0 && (stopReason === "spend" || stopReason === "rounds" || stopReason === "tool_cap")) {
          const usedTokens = rounds.reduce((sum, item) => sum + item.usage.inputTokens + item.usage.outputTokens, 0);
          const estimatedTokens = Math.max(1_000, Math.ceil(usedTokens / rounds.length / 1_000) * 1_000);
          const decision = await input.decide({ stopReason, openQuestions, estimatedTokens, break: ++budgetBreaks });
          if (decision === "spend") {
            spendDenied = false;
            roundLimit = round + 1;
            tokenAllowance += estimatedTokens;
            toolCap += Math.ceil((knobs.searches + knobs.fetches) / knobs.rounds);
            continue;
          }
          if (decision === "unbounded") {
            unbounded = true;
            spendDenied = false;
            roundLimit = 12;
            continue;
          }
        }
        return { ledger, research: record(stopReason) };
      }
    }
  } finally {
    client.events.off("event", countTools);
  }
}
