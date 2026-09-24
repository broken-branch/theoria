import type { Research, Scope } from "@theoria/core";
import { scopedBrief } from "./scope.ts";
import type { VerificationResult } from "./verify/index.ts";

const STOP_REASON_TEXT: Record<Research["stopReason"], string> = {
  sufficient: "every sub-question was sufficient or given up as an open question",
  novelty: "the last round returned almost nothing new",
  spend: "the token ceiling was reached",
  rounds: "the tier's round limit was reached",
  tool_cap: "the tier's tool-call cap was reached",
  stopped: "the user asked to write up the evidence gathered so far",
};

/** The Open-questions and Research-stopped blocks both writers' prompts end with. */
export function researchContext(scope: Scope, research: Research): string[] {
  const openQuestions = research.openQuestions.map((index) => `- ${index}. ${scope.subQuestions[index - 1]?.question}`);
  return [
    `Open questions:\n${openQuestions.length > 0 ? openQuestions.join("\n") : "- none"}`,
    `Research stopped: ${research.stopReason} — ${STOP_REASON_TEXT[research.stopReason]} after ${research.rounds.length} round(s).`,
  ];
}

export function writerPrompt(input: { brief: string; scope: Scope; verification: VerificationResult; research: Research }): string {
  const { scope, verification, research } = input;
  const claims = scope.subQuestions.map((sub, i) => {
    const lines = verification.claims
      .filter((claim) => claim.sub_question === i + 1)
      .map((c) =>
        `- [${c.verification}] ${c.text} (${c.url}; confidence ${c.confidence}` +
        `${c.verification === "quote-missing" ? `; original confidence ${c.originalConfidence}` : ""}` +
        `${c.primary ? "; primary" : ""}) "${c.quote}"`,
      );
    return `${i + 1}. ${sub.question}\n${lines.length > 0 ? lines.join("\n") : "- no claims"}`;
  });
  return [
    scopedBrief(input.brief, scope),
    `Claims (verified or flagged; unreachable claims were removed):\n${claims.join("\n")}`,
    ...researchContext(scope, research),
  ].join("\n\n");
}

