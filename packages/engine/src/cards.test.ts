import { describe, expect, it } from "vitest";
import { budgetCard, contradictionCard, headlessAnswer, PROBE } from "./cards.ts";
import type { VerifiedClaim } from "./verify/index.ts";

const claim = (url: string, primary: boolean): VerifiedClaim => ({
  text: `What ${url} says.`,
  url,
  quote: "says",
  confidence: 0.8,
  sub_question: 1,
  load_bearing: true,
  primary,
  verification: "verified",
  originalConfidence: 0.8,
});

describe("budget card", () => {
  it("offers an unrecommended run-until-finished option and says when the budget was reached again; removing either changes this result", () => {
    const card = budgetCard({
      stopReason: "spend",
      openQuestions: [{ question: "What remains?", claims: 1 }],
      estimatedTokens: 12_000,
      break: 2,
    });

    expect(card.question).toContain("token budget was reached again (break 2)");
    expect(card.options.at(-1)).toEqual({
      value: "unbounded",
      label: "Run until finished",
      detail: "No token or tool-call limit; still stops at 12 rounds, when the questions are answered, when a round finds almost nothing new, or when you press Stop. Each round is about ~12,000 tokens.",
      recommended: false,
      confirmation: "Are you sure? This removes the token and tool-call limits, but the run still stops at 12 rounds, when the questions are answered, when a round finds almost nothing new, or when you press Stop. Each round is about ~12,000 tokens.",
    });
    expect(headlessAnswer(card)).toBe("write_up");
  });
});

describe("contradiction card", () => {
  const fourSources = {
    question: "Which is right?",
    claims: ["https://a.example/1", "https://b.example/2", "https://c.example/3", "https://d.example/4"].map((url, i) => ({ id: `c${i + 1}`, claim: claim(url, i === 3) })),
    cited: ["c1"],
  };

  it("offers the primary source among its three even when it is the fourth found, and a headless caller trusts it", () => {
    const card = contradictionCard(fourSources);
    expect(card.options.map((option) => [option.value, option.recommended])).toEqual([
      ["trust:https://d.example/4", true],
      ["trust:https://a.example/1", false],
      ["trust:https://b.example/2", false],
      [PROBE, false],
    ]);
    expect(card.strength).toBe("MEDIUM");
    expect(headlessAnswer(card)).toBe("trust:https://d.example/4");
  });

  it("recommends the probe when no source is primary, but a headless caller trusts the first source instead", () => {
    const card = contradictionCard({ ...fourSources, claims: fourSources.claims.map((item) => ({ ...item, claim: { ...item.claim, primary: false } })) });
    expect(card.options[0]).toMatchObject({ value: PROBE, recommended: true });
    expect(card.strength).toBe("LOW");
    expect(headlessAnswer(card)).toBe("trust:https://a.example/1");
  });
});
