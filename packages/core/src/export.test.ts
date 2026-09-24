import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RunStore } from "./run-store.ts";
import { TheoriaDecisionRecordSchema, TheoriaResearchBundleSchema, buildExport } from "./export.ts";
import type { DecisionRecord } from "./schemas.ts";

let dir: string;
let store: RunStore;

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "theoria-export-"));
  store = new RunStore(path.join(dir, "runs.sqlite"));
});

afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

function completedRun(mode: "research" | "decision" = "research") {
  const run = store.createRun({ brief: "Compare the options", mode, audience: "ai", tier: "quick" });
  store.setPlan(run.id, "quick", {
    answers: [{ question: "For whom?", answer: "A small team", default_taken: true }],
    tree: ["What does the evidence show?"],
  });
  store.setScope(run.id, {
    northStar: "Answer with evidence",
    subQuestions: [{ question: "What does the evidence show?", sufficiency: "One primary source" }],
  });
  store.setResearch(run.id, { stopReason: "rounds", rounds: [], openQuestions: [1], contradicted: [] });
  store.setVerification(run.id, {
    verified: 1,
    flagged: 1,
    dropped: 1,
    elapsedMs: 2,
    claims: [
      { text: "Excluded evidence", url: "https://example.com/excluded", quote: "excluded quote", confidence: 0.4, sub_question: 1, load_bearing: true, primary: true, verification: "quote-missing" },
      { text: "Included evidence", url: "https://example.com/included", quote: "included quote", confidence: 0.9, sub_question: 1, load_bearing: true, primary: true, verification: "verified" },
    ],
    droppedClaims: [{
      text: "Dropped evidence",
      url: "https://example.com/dropped",
      quote: "unreachable quote",
      confidence: 0.3,
      sub_question: 1,
      load_bearing: false,
      primary: true,
      verification: "unreachable",
    }],
  });
  store.recordEvent(run.id, { type: "call.finished", callId: "call-1", role: "writer", usage: { inputTokens: 10, outputTokens: 5, costUsdEstimate: 0.01 }, elapsedMs: 10 });
  store.finishRun(run.id, { status: "done", report: "# Report\n\nEvidence." });
  return run.id;
}

describe("research export", () => {
  it("validates the bundle and binds integrity to its body", () => {
    const id = completedRun();
    const artifacts = buildExport(store.getRun(id)!, store.listCalls(id), store.listEvents(id));
    const { integrity, ...body } = TheoriaResearchBundleSchema.parse(artifacts.bundle);

    expect(integrity).toBe(createHash("sha256").update(JSON.stringify(body)).digest("hex"));
  });

  it("keeps an excluded claim's id gap and rebuilds the Markdown appendix without it", () => {
    const id = completedRun();
    store.setClaimNotes(id, {
      c1: { excluded: true, note: "do not export" },
      c2: { excluded: false, note: "Keep punctuation — exactly!" },
    });
    const artifacts = buildExport(store.getRun(id)!, store.listCalls(id), store.listEvents(id));

    expect(artifacts.bundle.claims.map((claim) => claim.id)).toEqual(["c2"]);
    expect(artifacts.markdown).toContain("1 verified; 0 flagged; 1 dropped.");
    expect(artifacts.markdown).not.toContain("https://example.com/excluded");
    expect(artifacts.markdown).toContain("## Notes\n- c2: Keep punctuation — exactly!");
  });

  it("creates a distinct source for each quote when claims share a URL", () => {
    const id = completedRun();
    const row = store.getRun(id)!;
    const claim = row.verification?.claims?.[1];
    if (!claim) throw new Error("completed run is missing its included claim");
    store.setVerification(id, {
      ...row.verification!,
      claims: [
        claim,
        { ...claim, text: "Second claim", quote: "a different verified quote" },
      ],
    });

    const { bundle } = buildExport(store.getRun(id)!, store.listCalls(id), store.listEvents(id));

    expect(bundle.sources).toHaveLength(2);
    expect(bundle.claims.map((claim) => claim.sources[0])).toEqual(["s1", "s2"]);
    expect(bundle.sources.map((source) => source.quote)).toEqual(["included quote", "a different verified quote"]);
  });

  it("includes a dropped claim's note in the human export", () => {
    const id = completedRun();
    store.setClaimNotes(id, { d1: { excluded: false, note: "Checked manually; the site is down." } });

    const artifacts = buildExport(store.getRun(id)!, store.listCalls(id), store.listEvents(id));

    expect(artifacts.markdown).toContain("## Notes");
    expect(artifacts.markdown).toContain("- d1: Checked manually; the site is down.");
    expect(artifacts.bundle.claims).toHaveLength(2);
  });

  it("keeps llms.md one item per line when a claim or note carries a newline", () => {
    const id = completedRun();
    store.setClaimNotes(id, { c2: { excluded: false, note: "First line\nsecond line" } });

    const artifacts = buildExport(store.getRun(id)!, store.listCalls(id), store.listEvents(id));

    expect(artifacts.llms).toContain("— Note: First line second line");
    expect(artifacts.bundle.claims.find((claim) => claim.id === "c2")?.note).toBe("First line\nsecond line");
  });
});

const DECISION: DecisionRecord = {
  frame: { decision: "Whether to switch.", reversibility: "Cheap to undo.", constraints: ["Ship this quarter"] },
  options: [
    { name: "Switch", summary: "Move now.", scores: [{ criterion: "Cost", score: 0.8, claims: ["c1", "c2"] }] },
    { name: "Do nothing", summary: "Stay.", scores: [{ criterion: "Cost", score: 0.4, claims: [] }] },
  ],
  criteria: [{ name: "Cost", weight: 1 }],
  recommendation: "Switch",
  confidence: 0.7,
  rationale: "One. Two. Three.",
  what_would_change: ["A cheaper alternative\nappearing."],
  assumptions: ["The migration can be completed this quarter."],
  risks: [{ risk: "Overrun", mitigation: "Time-box it" }],
  open_questions: ["Licensing?"],
  objections: [{ target: { option: "Switch", criterion: "Cost" }, objection: "c2 prices last year.", evidence_to_settle: "This year's quote.", answer: "Conceded.", claims: [] }],
  confidence_lowered_by: 0,
  contradictions: [{ sub_question: "What does the evidence show?", resolution: "The user trusted https://example.com/a; c2 was set aside." }],
  recommended_by: "user",
  writer_recommendation: "Do nothing",
};

describe("decision export", () => {
  it("carries the record's assumptions in the bundle; changing the common assumptions mapping to [] turns it red", () => {
    const id = completedRun("decision");
    store.setDecision(id, DECISION);

    const { bundle } = buildExport(store.getRun(id)!, store.listCalls(id), store.listEvents(id));

    expect(bundle.assumptions).toEqual(["The migration can be completed this quarter."]);
  });

  it("lists decision assumptions in llms.md; removing its assumptions block turns it red", () => {
    const id = completedRun("decision");
    store.setDecision(id, DECISION);

    const withAssumptions = buildExport(store.getRun(id)!, store.listCalls(id), store.listEvents(id));
    expect(withAssumptions.llms).toContain("## Assumptions\n- The migration can be completed this quarter.");

    store.setDecision(id, { ...DECISION, assumptions: [] });
    const withoutAssumptions = buildExport(store.getRun(id)!, store.listCalls(id), store.listEvents(id));
    expect(withoutAssumptions.llms).toContain("## Assumptions\n- None");
  });

  it("exports a decision run as theoria-decision-record with the record's MADR fields and an excluded claim out of its cells", () => {
    const id = completedRun("decision");
    store.setDecision(id, DECISION);
    store.setClaimNotes(id, { c1: { excluded: true, note: "" } });

    const artifacts = buildExport(store.getRun(id)!, store.listCalls(id), store.listEvents(id));
    const bundle = TheoriaDecisionRecordSchema.parse(artifacts.bundle);

    expect(bundle.decision).toMatchObject({
      context: { decision: "Whether to switch.", reversibility: "Cheap to undo." },
      drivers: ["Ship this quarter"],
      criteria: [{ name: "Cost", weight: 1 }],
      outcome: "Switch",
      confidence: 0.7,
      what_would_change: ["A cheaper alternative\nappearing."],
      consequences: [{ risk: "Overrun", mitigation: "Time-box it" }],
      objections: [{ target: { option: "Switch", criterion: "Cost" }, answer: "Conceded." }],
      recommended_by: "user",
      writer_recommendation: "Do nothing",
    });
    expect(bundle.contradictions).toEqual(["What does the evidence show?: The user trusted https://example.com/a; c2 was set aside."]);
    expect(bundle.decision.options[0]?.scores[0]?.claims).toEqual(["c2"]);
    expect(TheoriaResearchBundleSchema.safeParse(artifacts.bundle).success).toBe(false);
    expect(artifacts.llms).toContain("## Decision\n- Whether to switch.\n- Recommendation: Switch (confidence 0.7)\n\n## What would change the answer\n- A cheaper alternative appearing.");
  });

  it("refuses to export a decision run that has no record", () => {
    const id = completedRun("decision");
    expect(() => buildExport(store.getRun(id)!, store.listCalls(id), store.listEvents(id))).toThrow("run is not ready to export");
  });
});
