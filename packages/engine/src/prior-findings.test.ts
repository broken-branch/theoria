import type { Claim, RecordedCompletion, Scope } from "@theoria/core";
import { describe, expect, it } from "vitest";
import { runBrief, type RunProgress } from "./run.ts";
import { claimsOf, fixtureFetch, recorded, recordingClient, runDeps, store, WHOLE_RUN } from "./test-support.ts";

const BRIEF = "Should a small team adopt pnpm workspaces?";
const [lead1, a1, b1, c1] = recorded("m1-research/round-1") as [RecordedCompletion, RecordedCompletion, RecordedCompletion, RecordedCompletion];
const [, a2, b2] = recorded("m1-research/round-2") as [RecordedCompletion, RecordedCompletion, RecordedCompletion];
const [scopeCompletion] = recorded("m1-scope") as [RecordedCompletion];
const scopeOutput = scopeCompletion.output as Scope;
const withClaims = (completion: RecordedCompletion, claims: Claim[]): RecordedCompletion => ({ ...completion, output: { claims } });

/** SQ 1 and 2 sufficient, SQ 3 verified but short of 0007's rule, SQ 4 without a source. */
async function doneRun() {
  const { client } = recordingClient(recorded(...WHOLE_RUN));
  await runBrief({ brief: BRIEF, mode: "research", tier: "deep" }, runDeps(client));
  const [row] = store.listRuns();
  if (!row || row.status !== "done") throw new Error("the first run did not finish");
  return row;
}

/** The same scope with SQ 1 restated: case, spacing and punctuation differ, nothing else. */
const restatedScope: RecordedCompletion = {
  ...scopeCompletion,
  output: {
    ...scopeOutput,
    subQuestions: scopeOutput.subQuestions.map((sub, i) =>
      i === 0 ? { ...sub, question: "  What does PNPM's strict node_modules layout prevent, that npm and yarn allow " } : sub,
    ),
  },
};

describe("prior-findings cache", () => {
  it("starts a repeated sub-question with the done run's verified claims known to the lead and researches only what stays open", async () => {
    const prior = await doneRun();
    const { client, requests } = recordingClient([...recorded("m1-intake"), restatedScope, lead1, a2, b2, ...recorded("m1-write")]);
    const snapshots: RunProgress[] = [];

    const result = await runBrief({ brief: BRIEF, mode: "research", tier: "deep" }, { ...runDeps(client), progress: (p) => snapshots.push(p) });

    const [firstClaim] = claimsOf(a1) as [Claim];
    const lead = requests.find((request) => request.role === "lead");
    expect(lead?.prompt).toContain("Open sub-questions to assign: 3, 4");
    expect(lead?.prompt).toContain(`   - ${firstClaim.text} — ${firstClaim.url} (verified in run ${prior.id})`);
    const researchers = requests.filter((request) => request.role === "researcher");
    expect(researchers.map((request) => request.prompt)).toEqual([
      expect.stringContaining("Your sub-questions:\n3. What changed in pnpm 10"),
      expect.stringContaining("Your sub-questions:\n4. Which common tools"),
    ]);
    expect(researchers[0]?.prompt).toContain(`(verified in run ${prior.id})`);
    expect(result.stopReason).toBe("novelty");
    expect(snapshots.find((p) => p.stage === "research")?.questions.map((q) => q.known)).toEqual([
      { run: prior.id, claims: 2 },
      { run: prior.id, claims: 1 },
      { run: prior.id, claims: 3 },
      undefined,
    ]);
    const second = store.listRuns()[1];
    expect(second?.research).toMatchObject({ stopReason: "novelty", rounds: [expect.objectContaining({ claimsReturned: 2, newClaims: 0 })], openQuestions: [3, 4] });
    expect(second?.verification?.claims?.map((claim) => claim.priorRun)).toEqual(Array<string>(6).fill(prior.id));
    expect(snapshots.at(-1)?.review?.claims[0]).toMatchObject({ id: "c1", priorRun: prior.id, verification: "verified" });
  });

  it("re-verifies a cached claim and drops it when its page is gone", async () => {
    const prior = await doneRun();
    const [firstClaim] = claimsOf(a1) as [Claim];
    const { client, requests } = recordingClient([...recorded("m1-intake", "m1-scope"), lead1, a2, b2, ...recorded("m1-write")]);

    await runBrief(
      { brief: BRIEF, mode: "research", tier: "deep" },
      { ...runDeps(client), fetch: (input, init) => (String(input) === firstClaim.url ? Promise.resolve(new Response("gone", { status: 404 })) : fixtureFetch(input, init)) },
    );

    const second = store.listRuns()[1];
    expect(second?.verification?.droppedClaims).toEqual([{ ...firstClaim, verification: "unreachable", priorRun: prior.id }]);
    expect(requests.find((request) => request.role === "writer")?.prompt).not.toContain(firstClaim.url);
  });

  it("writes up without a research round when the cache makes every sub-question sufficient", async () => {
    const [c3] = claimsOf(b1) as [Claim];
    const settlesFour: Claim = { ...c3, text: "Jest and Storybook assume a hoisted node_modules.", url: "http://127.0.0.1:9/pnpm.io/npmrc#shamefully-hoist", sub_question: 4 };
    const fetchWithFour: typeof globalThis.fetch = (input, init) => (String(input) === settlesFour.url ? Promise.resolve(new Response(`<p>${settlesFour.quote}</p>`)) : fixtureFetch(input, init));
    const primaryEverywhere = claimsOf(b1).map((claim) => ({ ...claim, primary: true }));
    const first = recordingClient([...recorded("m1-intake", "m1-scope"), lead1, a1, withClaims(b1, primaryEverywhere), withClaims(c1, [settlesFour]), ...recorded("m1-write")]);
    await runBrief({ brief: BRIEF, mode: "research", tier: "deep" }, { ...runDeps(first.client), fetch: fetchWithFour });
    expect(store.listRuns()[0]?.research?.stopReason).toBe("sufficient");

    const second = recordingClient(recorded("m1-intake", "m1-scope", "m1-write"));
    const result = await runBrief({ brief: BRIEF, mode: "research", tier: "deep" }, { ...runDeps(second.client), fetch: fetchWithFour });

    expect(result.stopReason).toBe("sufficient");
    expect(second.requests.map((request) => request.role)).toEqual(["intake", "scope", "writer"]);
    expect(store.listRuns()[1]?.research).toEqual({ stopReason: "sufficient", rounds: [], openQuestions: [], contradicted: [] });
  });
});
