import type { DecisionRecord } from "@theoria/core";
import { weightedScore } from "./decision.ts";
import type { BudgetFork } from "./research.ts";
import type { VerifiedClaim } from "./verify/index.ts";

export interface DecisionCardOption {
  value: string;
  label: string;
  detail: string;
  recommended: boolean;
  confirmation?: string;
}

/** §3.3's three forks, all in v1's card shape (0013): a plain question, 2–4 options, the recommendation first. */
export interface DecisionCard {
  kind: "budget" | "contradiction" | "stakes";
  question: string;
  options: DecisionCardOption[];
  strength: "LOW" | "MEDIUM" | "HIGH";
  why: string;
}

/** §3.3 trigger 3 fires under this confidence when the stakes are high. */
export const LOW_CONFIDENCE = 0.6;
export const PROBE = "probe";
export const TRUST_PREFIX = "trust:";

export function budgetCard(fork: BudgetFork): DecisionCard {
  const uncovered = fork.openQuestions.filter((question) => question.claims === 0);
  const recommendation = uncovered.length > 0 ? "spend" : "write_up";
  const spend: DecisionCardOption = {
    value: "spend",
    label: `Spend one more round (~${fork.estimatedTokens.toLocaleString("en-US")} tokens)`,
    detail: `Probe ${fork.openQuestions.length} open sub-question${fork.openQuestions.length === 1 ? "" : "s"} once more.`,
    recommended: recommendation === "spend",
  };
  const writeUp: DecisionCardOption = {
    value: "write_up",
    label: "Write up with gaps",
    detail: "Finish now and list the unresolved questions in the report.",
    recommended: recommendation === "write_up",
  };
  const estimate = `~${fork.estimatedTokens.toLocaleString("en-US")} tokens`;
  const unbounded: DecisionCardOption = {
    value: "unbounded",
    label: "Run until finished",
    detail: `No token or tool-call limit; still stops at 12 rounds, when the questions are answered, when a round finds almost nothing new, or when you press Stop. Each round is about ${estimate}.`,
    recommended: false,
    confirmation: `Are you sure? This removes the token and tool-call limits, but the run still stops at 12 rounds, when the questions are answered, when a round finds almost nothing new, or when you press Stop. Each round is about ${estimate}.`,
  };
  const reached = fork.stopReason === "rounds" ? "The round limit" : fork.stopReason === "tool_cap" ? "The tool-call limit" : "The token budget";
  return {
    kind: "budget",
    question: `${reached} was reached${fork.break > 1 ? ` again (break ${fork.break})` : ""} with ${fork.openQuestions.length} sub-question${fork.openQuestions.length === 1 ? "" : "s"} still open. What should Theoria do?`,
    options: [...(recommendation === "spend" ? [spend, writeUp] : [writeUp, spend]), unbounded],
    strength: uncovered.length > 0 ? "HIGH" : "LOW",
    why: uncovered.length > 0
      ? `${uncovered.map((question) => question.question).join("; ")} ${uncovered.length === 1 ? "has" : "have"} no supporting claim yet.`
      : `${fork.openQuestions.reduce((sum, question) => sum + question.claims, 0)} claims cover the open questions, so the remaining gaps can be stated honestly.`,
  };
}

/** Trigger 2: the sources (pages, as Review lists them) behind a contradicted sub-question the recommendation rests on, or one probe at effort max. */
export function contradictionCard(input: { question: string; claims: { id: string; claim: VerifiedClaim }[]; cited: string[] }): DecisionCard {
  const byUrl = new Map<string, { id: string; claim: VerifiedClaim }[]>();
  for (const item of input.claims) byUrl.set(item.claim.url, [...(byUrl.get(item.claim.url) ?? []), item]);
  const hasPrimary = (items: { claim: VerifiedClaim }[]) => items.some(({ claim }) => claim.primary);
  // Primary-first before the cut, so the primary source is always one of the three offered.
  const entries = [...byUrl.entries()].sort(([, a], [, b]) => Number(hasPrimary(b)) - Number(hasPrimary(a))).slice(0, 3);
  const primary = entries.find(([, items]) => hasPrimary(items))?.[0];
  const sources: DecisionCardOption[] = entries.map(([url, items]) => ({
    value: `${TRUST_PREFIX}${url}`,
    label: `Trust ${url}`,
    detail: items.map(({ id, claim }) => `${id}: ${claim.text}`).join(" "),
    recommended: url === primary,
  }));
  const probe: DecisionCardOption = {
    value: PROBE,
    label: "Run one targeted probe",
    detail: "One researcher call at maximum effort on this sub-question; what it finds is verified and added to the evidence.",
    recommended: primary === undefined,
  };
  const options = [...sources, probe].sort((a, b) => Number(b.recommended) - Number(a.recommended));
  return {
    kind: "contradiction",
    question: `The sources on "${input.question}" contradict each other, and the recommendation rests on ${input.cited.join(", ")}. Which source should Theoria trust?`,
    options,
    strength: primary === undefined ? "LOW" : "MEDIUM",
    why: primary === undefined
      ? `None of the ${byUrl.size} sources is primary, so none can settle it without more evidence.`
      : `${primary} is the primary source on this sub-question.`,
  };
}

/** Trigger 3: the recommendation and its closest rival by weighted score, with what would change the answer. */
export function stakesCard(record: DecisionRecord): DecisionCard {
  const recommended = record.options.find((option) => option.name === record.recommendation) ?? record.options[0]!;
  const rival = record.options
    .filter((option) => option !== recommended)
    .sort((a, b) => weightedScore(record, b) - weightedScore(record, a))[0]!;
  return {
    kind: "stakes",
    question: `Confidence in "${record.recommendation}" is ${record.confidence}, under ${LOW_CONFIDENCE}, and the stakes are high. Which option should the record recommend?`,
    options: [recommended, rival].map((option) => ({
      value: option.name,
      label: option.name,
      detail: `${option.summary} Weighted score ${weightedScore(record, option).toFixed(2)}.`,
      recommended: option === recommended,
    })),
    strength: "LOW",
    why: `What would change the answer: ${record.what_would_change.join(" ")}`,
  };
}

/**
 * What a caller with no user answers (0013): write up at the budget fork, the first listed source at a contradiction
 * (never the probe: it spends past the tier's cap, which no one unattended may approve), the recommendation elsewhere.
 */
export function headlessAnswer(card: DecisionCard): string {
  if (card.kind === "budget") return "write_up";
  if (card.kind === "contradiction") return card.options.find((option) => option.value !== PROBE)!.value;
  return card.options.find((option) => option.recommended)!.value;
}
