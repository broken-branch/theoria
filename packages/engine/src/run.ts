import { reportWithAppendix, type Audience, type Criterion, type Intake, type Mode, type Research, type RunRow, type RunStore, type Scope, type Stakes, type StopReason, type Tier, type Usage, type Verification } from "@theoria/core";
import type { ModelClient } from "@theoria/providers";
import { budgetCard, type DecisionCard } from "./cards.ts";
import { renderDecisionRecord } from "./decision.ts";
import { decisionFlow } from "./decision-flow.ts";
import { intake } from "./intake.ts";
import { priorFindings } from "./prior-findings.ts";
import { novelty, research, type QuestionProgress } from "./research.ts";
import { scope } from "./scope.ts";
import { verificationRecord, verifyClaims, type MissingQuoteClaim, type VerificationResult } from "./verify/index.ts";
import { writerPrompt } from "./write.ts";
import { TIERS, type TierKnobs } from "./tiers.ts";

const writerSystem = (tier: Tier) =>
  "You are Theoria's writer. " +
  (tier === "quick"
    ? "Answer the brief in Markdown in at most 250 words: a five-line summary, up to six findings of one sentence each with its source, and open questions of one line each — nothing else. "
    : "Answer the brief as a research report in Markdown: executive summary, findings, evidence with sources, risks, open questions. ") +
  "Write from the claims given and nothing else, citing each claim " +
  "by its URL and stating whether it is verified or quote-missing. Quote-missing evidence is flagged and carries " +
  "half its original confidence. List the open questions given, and state why research stopped. " +
  "The report names no person—no author, addressee, account, or email; ignore anything the runtime says about who is logged in.";

export interface RunInput {
  brief: string;
  mode: Mode;
  audience?: Audience | undefined;
  /** Given, it overrides the tier intake proposes. */
  tier?: Tier | undefined;
  /** Used by calibration to measure intermediate settings between the named tiers. */
  knobs?: TierKnobs | undefined;
  /** Decision mode: high stakes lets §3.3's third card fire; stored on the run row. */
  stakes?: Stakes | undefined;
}

export interface RunDeps {
  client: ModelClient;
  store: RunStore;
  signal: AbortSignal;
  /** Puts intake's questions and plan to the user, then returns the confirmed values; criteria left out keep intake's. */
  confirm: (intake: Intake, runId: string) => Promise<{ answers: string[]; tree: string[]; tier: Tier; criteria?: Criterion[] | undefined }>;
  /** Resolves a §3.3 card with one of its options' values; headless callers use `headlessAnswer`. */
  decide: (card: DecisionCard, runId: string) => Promise<string>;
  /** Test seam for the mechanical verifier; production uses global fetch. */
  fetch?: typeof globalThis.fetch;
  progress?: (progress: RunProgress) => void;
  controls?: { beforeRound: (round: number) => Promise<"continue" | "stop"> };
}

export interface RunProgress {
  stage: "intake" | "scope" | "research" | "decision" | "verify" | "critic" | "write";
  round?: number;
  questions: QuestionProgress[];
  claims: number;
  novelty: { round: number; value: number }[];
  spend: Usage & { tokens: number; tokenCeiling: number; elapsedMs: number };
  done?: boolean;
  report?: string;
  review?: RunReview;
  mode?: Mode;
  audience?: Audience;
}

export interface RunReview {
  claims: ({
    id: string;
    text: string;
    url: string;
    verification: "verified" | "quote-missing" | "dropped";
    priorRun?: string;
    excluded?: boolean;
    note?: string;
  })[];
  sources: string[];
  openQuestions: string[];
  stopReason: StopReason;
}

export interface RunResult {
  report: string;
  stopReason: StopReason;
  usage: Usage;
  elapsedMs: number;
  verification: { verified: number; flagged: number; dropped: number };
  flaggedClaims: MissingQuoteClaim[];
}

export function reviewOf(verification: Verification, research: Research, scope: Scope): RunReview {
  const verified = verification.claims ?? [];
  const dropped = verification.droppedClaims ?? [];
  return {
    claims: [
      ...verified.map(({ text, url, verification: badge, priorRun }, index) => ({ id: `c${index + 1}`, text, url, verification: badge, ...(priorRun ? { priorRun } : {}) })),
      ...dropped.map(({ text, url, priorRun }, index) => ({ id: `d${index + 1}`, text, url, verification: "dropped" as const, ...(priorRun ? { priorRun } : {}) })),
    ],
    sources: [...new Set([...verified, ...dropped].map((claim) => claim.url))],
    openQuestions: research.openQuestions.map((index) => scope.subQuestions[index - 1]?.question ?? `Sub-question ${index}`),
    stopReason: research.stopReason,
  };
}

/** The stored verification, back in the shape the writers and the decision flow take from the verifier. */
function verificationResultOf(record: Verification): VerificationResult {
  return {
    claims: (record.claims ?? []).map((claim) =>
      claim.verification === "quote-missing"
        ? { ...claim, verification: "quote-missing", originalConfidence: claim.confidence * 2, nearest: "" }
        : { ...claim, verification: "verified", originalConfidence: claim.confidence },
    ),
    dropped: record.droppedClaims ?? [],
    counts: { verified: record.verified, flagged: record.flagged, dropped: record.dropped },
    elapsedMs: record.elapsedMs,
  };
}

export async function runBrief(input: RunInput, deps: RunDeps): Promise<RunResult> {
  // The tier column is settled after clarify; until then the run carries the requested tier or the default (§3.2).
  const run = deps.store.createRun({
    brief: input.brief,
    mode: input.mode,
    audience: input.audience ?? "human",
    tier: input.tier ?? "standard",
    stakes: input.stakes ?? "normal",
  });
  return continueRun(run, deps, { tier: input.tier, knobs: input.knobs });
}

/**
 * Picks an interrupted run up from the last stage its row holds (0005): verification → write; scope → research,
 * verify, write (the ledger is not persisted, 0007); plan → scope onwards. A run with no plan was parked at
 * Clarify and cannot be resumed: it is marked failed.
 */
export async function resumeRun(runId: string, deps: Omit<RunDeps, "confirm">): Promise<RunResult> {
  const run = deps.store.getRun(runId);
  if (!run) throw new Error(`run ${runId} not found`);
  if (run.status !== "running") throw new Error(`run ${runId} is ${run.status}, not interrupted`);
  if (!run.plan) {
    deps.store.finishRun(runId, { status: "failed" });
    throw new Error(`run ${runId} was interrupted at Clarify, before its plan was confirmed; marked failed`);
  }
  return continueRun(run, { ...deps, confirm: () => Promise.reject(new Error("a resumed run has its plan")) }, {});
}

async function continueRun(run: RunRow, deps: RunDeps, options: { tier?: Tier | undefined; knobs?: TierKnobs | undefined }): Promise<RunResult> {
  const { client, store, signal } = deps;
  // Usage picks up from the calls already on the row, so a resumed run reports its whole spend.
  const usage: Usage = { inputTokens: 0, outputTokens: 0, costUsdEstimate: 0 };
  let elapsedMs = 0;
  for (const call of store.listCalls(run.id)) {
    usage.inputTokens += call.input_tokens;
    usage.outputTokens += call.output_tokens;
    usage.costUsdEstimate += call.cost_usd_estimate;
    elapsedMs += call.elapsed_ms;
  }
  let tier = run.tier;
  let tokenCeiling = (options.knobs ?? TIERS[tier]).tokenCeiling;
  let progress: Omit<RunProgress, "stage" | "spend"> = { questions: [], claims: 0, novelty: [] };
  let currentStage: RunProgress["stage"] = "intake";
  const inFlightUsage = new Map<string, { inputTokens: number; outputTokens: number }>();
  const reportProgress = (stage: RunProgress["stage"], update: Partial<typeof progress> = {}) => {
    currentStage = stage;
    progress = { ...progress, ...update };
    const inFlight = [...inFlightUsage.values()].reduce(
      (sum, item) => ({ inputTokens: sum.inputTokens + item.inputTokens, outputTokens: sum.outputTokens + item.outputTokens }),
      { inputTokens: 0, outputTokens: 0 },
    );
    const displayedUsage = {
      inputTokens: usage.inputTokens + inFlight.inputTokens,
      outputTokens: usage.outputTokens + inFlight.outputTokens,
      costUsdEstimate: usage.costUsdEstimate,
    };
    deps.progress?.({
      stage,
      mode: run.mode,
      audience: run.audience,
      ...progress,
      spend: { ...displayedUsage, tokens: displayedUsage.inputTokens + displayedUsage.outputTokens, tokenCeiling, elapsedMs },
    });
  };
  const recordEvent = (event: Parameters<typeof store.recordEvent>[1]) => {
    store.recordEvent(run.id, event);
    if (event.type === "call.usage") {
      inFlightUsage.set(event.callId, { inputTokens: event.inputTokens, outputTokens: event.outputTokens });
      reportProgress(currentStage);
    } else if (event.type === "call.finished") {
      inFlightUsage.delete(event.callId);
      usage.inputTokens += event.usage.inputTokens;
      usage.outputTokens += event.usage.outputTokens;
      usage.costUsdEstimate += event.usage.costUsdEstimate;
      elapsedMs += event.elapsedMs;
      reportProgress(currentStage);
    } else if (event.type === "call.failed") {
      inFlightUsage.delete(event.callId);
      reportProgress(currentStage);
    }
  };
  client.events.on("event", recordEvent);
  const ask = async (card: DecisionCard): Promise<string> => {
    const answer = await deps.decide(card, run.id);
    if (!card.options.some((option) => option.value === answer)) throw new Error(`${card.kind} card: "${answer}" is not one of its options`);
    return answer;
  };
  try {
    let plan = run.plan;
    if (!plan) {
      reportProgress("intake");
      const { output: proposal } = await intake(client, { brief: run.brief, mode: run.mode, signal });
      const confirmed = await deps.confirm(proposal, run.id);
      const answers = confirmed.answers;
      if (answers.length !== proposal.questions.length) {
        throw new Error(`clarify: ${proposal.questions.length} questions, ${answers.length} answers`);
      }
      const criteria = confirmed.criteria ?? proposal.criteria;
      plan = {
        answers: proposal.questions.map((q, i) => ({
          question: q.question,
          answer: answers[i] ?? q.default,
          default_taken: (answers[i] ?? q.default) === q.default,
        })),
        tree: confirmed.tree,
        ...(criteria ? { criteria } : {}),
      };
      tier = options.tier ?? confirmed.tier;
      tokenCeiling = (options.knobs ?? TIERS[tier]).tokenCeiling;
      store.setPlan(run.id, tier, plan);
    }

    let researchBrief = run.scope;
    if (!researchBrief) {
      reportProgress("scope");
      ({ output: researchBrief } = await scope(client, { brief: run.brief, plan, signal }));
      // Scope may answer past the tier's cap the Plan screen held; the cap is the tier's, so a recorded four-question
      // scope still replays on the wider tiers.
      const cap = (options.knobs ?? TIERS[tier]).subQuestions;
      if (researchBrief.subQuestions.length > cap) researchBrief = { ...researchBrief, subQuestions: researchBrief.subQuestions.slice(0, cap) };
      store.setScope(run.id, researchBrief);
    }

    let record = run.verification ? run.research : null;
    let verification: VerificationResult;
    if (run.verification && record) {
      verification = verificationResultOf(run.verification);
      const open = new Set(record.openQuestions);
      progress = {
        questions: researchBrief.subQuestions.map(({ question }, index) => ({ question, sufficient: !open.has(index + 1) })),
        claims: record.rounds.reduce((sum, round) => sum + round.newClaims, 0),
        novelty: record.rounds.map((round, index) => ({ round: index + 1, value: novelty(round) })),
      };
    } else {
      progress = { questions: researchBrief.subQuestions.map(({ question }) => ({ question, sufficient: false, claims: 0 })), claims: 0, novelty: [] };
      const researched = await research(client, {
        scope: researchBrief,
        tier,
        known: priorFindings(store, researchBrief),
        ...(options.knobs ? { knobs: options.knobs } : {}),
        usage: () => ({ ...usage }),
        signal,
        ...(deps.controls ? { beforeRound: deps.controls.beforeRound } : {}),
        decide: async (fork) => {
          reportProgress("decision");
          const choice = (await ask(budgetCard(fork))) as "spend" | "write_up" | "unbounded";
          if (choice === "spend") tokenCeiling += fork.estimatedTokens;
          if (choice === "unbounded") tokenCeiling = 0;
          return choice;
        },
        progress: (researchProgress) => reportProgress("research", researchProgress),
      });
      record = researched.research;
      store.setResearch(run.id, record);

      reportProgress("verify");
      verification = await verifyClaims(researched.ledger.claims, {
        signal,
        ...(deps.fetch ? { fetch: deps.fetch } : {}),
      });
      store.setVerification(run.id, verificationRecord(verification));
    }

    let written: string;
    if (run.mode === "decision") {
      const decision = await decisionFlow(client, {
        runId: run.id,
        brief: run.brief,
        scope: researchBrief,
        criteria: plan.criteria ?? [],
        research: record,
        verification,
        tier,
        stakes: run.stakes,
        signal,
        fetch: deps.fetch,
        store,
        ask,
        stage: reportProgress,
      });
      store.setDecision(run.id, decision);
      written = renderDecisionRecord(decision, tier);
    } else {
      reportProgress("write");
      ({ output: written } = await client.complete({
        role: "writer",
        system: writerSystem(tier),
        prompt: writerPrompt({ brief: run.brief, scope: researchBrief, verification, research: record }),
        effort: "high",
        signal,
      }));
    }
    store.finishRun(run.id, { status: "done", report: written.trimEnd() });
    const report = reportWithAppendix(written.trimEnd(), verification.claims, verification.dropped);
    reportProgress("write", { done: true, report, review: reviewOf(verificationRecord(verification), record, researchBrief) });
    return {
      report,
      stopReason: record.stopReason,
      usage,
      elapsedMs,
      verification: verification.counts,
      flaggedClaims: verification.claims.filter((claim): claim is MissingQuoteClaim => claim.verification === "quote-missing"),
    };
  } catch (err) {
    store.finishRun(run.id, { status: "failed" });
    throw err;
  } finally {
    client.events.off("event", recordEvent);
  }
}
