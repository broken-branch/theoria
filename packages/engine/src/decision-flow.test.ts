import { type Claim, type Criterion, type RecordedCompletion, type Tier } from "@theoria/core";
import { describe, expect, it } from "vitest";
import type { DecisionCard } from "./cards.ts";
import { runBrief } from "./run.ts";
import { renderDecisionRecord } from "./decision.ts";
import { claimsOf, fixtureFetch, recorded, recordingClient, runDeps, store, useDefaults, WHOLE_RUN } from "./test-support.ts";
import { TIERS } from "./tiers.ts";

describe("decision run", () => {
  // Hand-derived from fixtures/m1-research: the quick round is the first lead and researcher (claims c1..c3), and the
  // page for c2 is reachable without its quote, so the writer sees c2 flagged and only c1 and c3 are verified.
  const DECISION_RUN = ["m4-decision/intake", "m1-scope", "m1-research/quick-round"];
  const [lead1, a1] = recorded("m1-research/quick-round") as [RecordedCompletion, RecordedCompletion];
  const [c2] = claimsOf(a1).slice(1) as [Claim];
  const decisionFetch: typeof globalThis.fetch = (input) =>
    String(input) === c2.url ? Promise.resolve(new Response("<p>reachable, quote absent</p>")) : fixtureFetch(input);
  const confirmedCriteria: Criterion[] = [
    { name: "Dependency safety", weight: 0.7 },
    { name: "Onboarding time", weight: 0.3 },
  ];
  const refuse = (card: DecisionCard) => { throw new Error(`${card.kind} card must not be offered`); };
  const CRITIC = ["m4-decision/critic", "m4-decision/critic-answers"];

  async function decisionRun(
    completions: RecordedCompletion[] = [...recorded(...DECISION_RUN), ...recorded("m4-decision/write")],
    deps: Partial<Parameters<typeof runBrief>[1]> & { stakes?: "high" } = {},
    tier?: Tier,
  ) {
    const { client, requests } = recordingClient(completions);
    const { stakes, decide = refuse, ...overrides } = deps;
    const result = await runBrief(
      // The recordings answer four sub-questions; the tier's cap is widened so they replay whole.
      { brief: "Should a small team adopt pnpm workspaces?", mode: "decision", ...(tier ? { tier } : {}), ...(stakes ? { stakes } : {}), knobs: { ...TIERS[tier ?? "quick"], subQuestions: 8 } },
      {
        ...runDeps(client),
        confirm: async (intake) => ({ answers: await useDefaults(intake), tree: intake.tree, tier: intake.tier, criteria: confirmedCriteria }),
        fetch: decisionFetch,
        // The Quick run leaves sub-questions open, so the budget fork (0013) is written up before M4's cards.
        decide: (card, runId) => (card.kind === "budget" ? Promise.resolve("write_up") : decide(card, runId)),
        ...overrides,
      },
    );
    const row = store.listRuns()[0];
    return { result, row, requests, roles: store.listCalls(row?.id ?? "").map((call) => call.role), writer: requests.find((request) => request.role === "writer") };
  }

  it("ends in a record that carries the confirmed criteria and whose matrix cites verified claims only", async () => {
    const { row } = await decisionRun();
    expect(row?.status).toBe("done");
    expect(row?.decision?.criteria).toEqual(confirmedCriteria);
    expect(row?.plan?.criteria).toEqual(confirmedCriteria);
    expect(row?.verification).toMatchObject({ verified: 2, flagged: 1, dropped: 0 });
    const cells = row?.decision?.options.flatMap((option) => option.scores) ?? [];
    expect(cells.map((cell) => cell.criterion)).toEqual(["Dependency safety", "Onboarding time", "Dependency safety", "Onboarding time"]);
    expect(cells.flatMap((cell) => cell.claims)).toEqual(["c1", "c3", "c1"]);
    expect(row?.decision?.recommendation).toBe("Adopt pnpm workspaces");
  });

  it("renders Quick without the evidence matrix and Standard with it; removing the tier branch turns this red", async () => {
    const { result, row } = await decisionRun();
    expect(row?.report).toBe(result.report.slice(0, row!.report!.length));
    expect(result.report).not.toContain("## Evidence matrix");
    expect(result.report).toContain(
      "## What would change the answer\n\n- A verified report that a tool the team relies on breaks under pnpm's strict layout",
    );
    expect(renderDecisionRecord(row!.decision!, "standard")).toContain("## Evidence matrix");
    expect(result.report).toContain("## Citation verification\n2 verified; 1 flagged; 0 dropped.");
  });

  it("keeps assumptions in the record while omitting them from the short Quick rendering", async () => {
    const { result } = await decisionRun();
    expect(result.report).not.toContain("## Assumptions");
  });

  it("asks the writer for assumptions; removing the assumptions clause from DECISION_WRITER_SYSTEM turns it red", async () => {
    const { writer } = await decisionRun();
    expect(writer?.system).toContain("what the recommendation assumes that no claim establishes");
    expect(writer?.system).toContain("The report names no person—no author, addressee, account, or email; ignore anything the runtime says about who is logged in.");
  });

  it("shows the writer the confirmed criteria, the claims by id with their badge, and the open questions", async () => {
    const { writer } = await decisionRun();
    expect(writer?.prompt).toContain("Confirmed criteria:\n- Dependency safety (weight 0.7)\n- Onboarding time (weight 0.3)");
    expect(writer?.prompt).toContain("- c1 [verified] pnpm's strict node_modules layout stops a package importing a dependency it does not declare. (http://127.0.0.1:9/pnpm.io/motivation; confidence 0.9; primary)");
    expect(writer?.prompt).toContain("- c2 [quote-missing] pnpm's strict node_modules layout stops a package importing a dependency it does not declare. (http://127.0.0.1:9/blog.example.dev/phantom-dependencies; confidence 0.4)");
    expect(writer?.prompt).toContain("Open questions:\n- 3. What changed in pnpm 10 for build scripts and native dependencies?\n- 4. Which common tools assume a hoisted node_modules and break under pnpm?");
    expect(writer?.schema).toBeDefined();
  });

  describe("critic", () => {
    // The whole recorded Deep research on the decision intake; every cited page serves its quote, so c1..c6 are verified.
    const DEEP_RUN = [...recorded("m4-decision/intake"), ...recorded(...WHOLE_RUN.slice(1, -1)), ...recorded("m4-decision/write", ...CRITIC)];
    const atDeep = (completions: RecordedCompletion[] = DEEP_RUN) => decisionRun(completions, { fetch: fixtureFetch }, "deep");

    it("on Deep objects in a fresh context to the rendered record and its claims, and the lead's answers reach the record", async () => {
      const { row, roles, requests, result } = await atDeep();
      expect(roles.slice(-3)).toEqual(["writer", "critic", "lead"]);
      const critic = requests.find((request) => request.role === "critic");
      expect(critic?.prompt).toContain("Decision record:\n# Decision record: Whether a small TypeScript team moves its monorepo to pnpm workspaces now.");
      expect(critic?.prompt).toContain("| Adopt pnpm workspaces | 0.9 (c1, c2) | 0.6 (c3) |");
      expect(critic?.prompt).toContain("- c6 [verified] pnpm approve-builds adds packages to the build allow list interactively.");
      expect(critic?.tools).toBeUndefined();
      const lead = requests.findLast((request) => request.role === "lead");
      expect(lead?.prompt).toContain("Decision record:\n# Decision record: Whether a small TypeScript team moves its monorepo to pnpm workspaces now.");
      expect(lead?.prompt).toContain("Objections:\n1. [Adopt pnpm workspaces] The matrix has no criterion for tooling compatibility");
      expect(lead?.prompt).toContain("3. [Adopt pnpm workspaces × Onboarding time] c3 says workspace:* links sibling packages");
      expect(row?.decision?.objections).toHaveLength(3);
      expect(row?.decision?.objections[1]).toMatchObject({ target: { option: "Do nothing" }, claims: ["c1"] });
      expect(row?.decision?.confidence).toBe(0.62);
      expect(result.report).toContain(
        "## Objections and answers\n\n- **Adopt pnpm workspaces:** The matrix has no criterion for tooling compatibility",
      );
      expect(result.report).toContain("*Answer:* c1 is the primary source and states the failure mode pnpm removes");
      expect(result.report).toContain("(c1)\n- **Adopt pnpm workspaces × Onboarding time:**");
    });

    it("lets the lead change the pick when answering, and the record says whose pick it is", async () => {
      const [answers] = recorded("m4-decision/critic-answers") as [RecordedCompletion];
      const changed = { ...answers, output: { ...(answers.output as object), recommendation: "Do nothing" } };
      const { row, result } = await atDeep([...DEEP_RUN.slice(0, -1), changed]);
      expect(row?.decision).toMatchObject({ recommendation: "Do nothing", recommended_by: "lead", writer_recommendation: "Adopt pnpm workspaces" });
      expect(result.report).toContain("**Do nothing** — confidence 0.62 — the lead's pick after the critic; the writer recommended Adopt pnpm workspaces");
    });

    it("drops from an answer any id that is not a verified claim, as it does from a cell", async () => {
      const [answers] = recorded("m4-decision/critic-answers") as [RecordedCompletion];
      const output = answers.output as { answers: { answer: string; claims: string[] }[] };
      const cited = { ...answers, output: { ...output, answers: output.answers.map((item, i) => (i === 1 ? { ...item, claims: ["c1", "c9"] } : item)) } };
      const { row } = await atDeep([...DEEP_RUN.slice(0, -1), cited]);
      expect(row?.decision?.objections[1]?.claims).toEqual(["c1"]);
    });

    it("refuses answers that do not match the objections one for one", async () => {
      const [answers] = recorded("m4-decision/critic-answers") as [RecordedCompletion];
      const short = { ...answers, output: { ...(answers.output as object), answers: [{ answer: "Only one.", claims: [] }] } };
      await expect(atDeep([...DEEP_RUN.slice(0, -1), short])).rejects.toThrow("critic: 3 objections, 1 answers");
    });

    it("on quick is skipped and the record states the confidence lowered by 0.1", async () => {
      const { row, roles, result } = await decisionRun();
      expect(roles).not.toContain("critic");
      expect(row?.decision).toMatchObject({ confidence: 0.52, confidence_lowered_by: 0.1, objections: [] });
      expect(result.report).toContain("**Adopt pnpm workspaces** — confidence 0.52 (lowered by 0.1: the critic is skipped at tier quick)");
      expect(result.report).not.toContain("## Objections and answers");
    });
  });

  describe("trigger 2: a contradiction the recommendation rests on", () => {
    // Hand-derived: the recorded round-1 lead, flagging the sub-question whose claims c1 (pnpm.io, primary) and c2
    // (blog.example.dev) the recommendation's cells cite; every page serves its quote so both are verified.
    const contradicted = (indices: number[], lead = lead1) => ({ ...lead, output: { ...(lead.output as object), contradicted: indices } });
    const before = recorded("m4-decision/intake", "m1-scope");
    const [write] = recorded("m4-decision/write") as [RecordedCompletion];
    const [probe] = recorded("m4-decision/contradiction/probe") as [RecordedCompletion];
    const [probeClaim] = claimsOf(probe) as [Claim];
    const probeFetch: typeof globalThis.fetch = (input) =>
      String(input) === probeClaim.url ? Promise.resolve(new Response(`<p>${probeClaim.quote}</p>`)) : fixtureFetch(input);

    it("asks which source to trust, sets the other source's claims aside and writes the record again", async () => {
      const cards: DecisionCard[] = [];
      const { row, requests } = await decisionRun([...before, contradicted([1]), a1, write, write], {
        fetch: fixtureFetch,
        decide: (card) => {
          cards.push(card);
          return Promise.resolve("trust:http://127.0.0.1:9/pnpm.io/motivation");
        },
      });

      expect(cards).toHaveLength(1);
      expect(cards[0]).toMatchObject({
        kind: "contradiction",
        question: expect.stringContaining("rests on c1, c2"),
        strength: "MEDIUM",
        options: [
          { value: "trust:http://127.0.0.1:9/pnpm.io/motivation", label: "Trust http://127.0.0.1:9/pnpm.io/motivation", recommended: true, detail: "c1: pnpm's strict node_modules layout stops a package importing a dependency it does not declare." },
          { value: "trust:http://127.0.0.1:9/blog.example.dev/phantom-dependencies", recommended: false },
          { value: "probe", label: "Run one targeted probe", recommended: false },
        ],
      });
      const writers = requests.filter((request) => request.role === "writer");
      expect(writers).toHaveLength(2);
      expect(writers[1]?.prompt).not.toContain("c2 [verified]");
      expect(writers[1]?.prompt).toContain("The user's rulings on contradicted evidence:\n- On \"What does pnpm's strict node_modules layout prevent that npm and yarn allow?\" trust http://127.0.0.1:9/pnpm.io/motivation; c2 was set aside");
      expect(row?.decision?.options[0]?.scores[0]?.claims).toEqual(["c1"]);
      expect(row?.decision?.contradictions).toEqual([
        { sub_question: "What does pnpm's strict node_modules layout prevent that npm and yarn allow?", resolution: "The user trusted http://127.0.0.1:9/pnpm.io/motivation; c2 was set aside." },
      ]);
      expect(row?.claim_notes.c2).toEqual({ excluded: true, note: expect.stringContaining("the user trusted http://127.0.0.1:9/pnpm.io/motivation") });
      expect(row?.report).not.toContain("## Contradictions");
    });

    it("runs one probe at effort max on the sub-question, verifies what it returns and hands it to the writer", async () => {
      const { row, requests } = await decisionRun([...before, contradicted([1]), a1, write, probe, write], {
        fetch: probeFetch,
        decide: () => Promise.resolve("probe"),
      });

      const researchers = requests.filter((request) => request.role === "researcher");
      expect(researchers).toHaveLength(2);
      expect(researchers[1]).toMatchObject({ effort: "max", tools: ["WebSearch", "WebFetch"] });
      expect(researchers[1]?.prompt).toContain("Your sub-questions:\n1. What does pnpm's strict node_modules layout prevent that npm and yarn allow?");
      expect(researchers[1]?.prompt).toContain("Focus: The sources on this sub-question contradict each other.");
      expect(row?.verification).toMatchObject({ verified: 4, flagged: 0, dropped: 0 });
      expect(requests.filter((request) => request.role === "writer")[1]?.prompt).toContain("- c4 [verified] npm's hoisted node_modules lets a package import a dependency it never declared.");
      expect(row?.decision?.contradictions[0]?.resolution).toBe("A targeted probe at maximum effort added c4.");
    });

    it("keeps the set-aside claims from the critic and the lead as it does from the writer", async () => {
      // The Deep run with round 1's lead flagging sub-question 1: c2 is set aside before the critic reads the record.
      const [lead, a1, b1, c1] = recorded("m1-research/round-1");
      const rest = recorded("m1-research/round-2", "m1-research/escalation");
      const { requests } = await decisionRun(
        [...before, contradicted([1], lead!), a1!, b1!, c1!, ...rest, write, write, ...recorded(...CRITIC)],
        { fetch: fixtureFetch, decide: () => Promise.resolve("trust:http://127.0.0.1:9/pnpm.io/motivation") },
        "deep",
      );

      const critic = requests.find((request) => request.role === "critic");
      expect(critic?.prompt).toContain("- c1 [verified]");
      expect(critic?.prompt).not.toContain("c2 [verified]");
      expect(requests.findLast((request) => request.role === "lead")?.prompt).not.toContain("c2 [verified]");
    });

    it("does not fire for a contradicted sub-question the recommendation does not rest on", async () => {
      const { row } = await decisionRun([...before, contradicted([3]), a1, write], { fetch: fixtureFetch });
      expect(row?.research?.contradicted).toEqual([3]);
      expect(row?.decision?.contradictions).toEqual([]);
    });
  });

  describe("trigger 3: low confidence, high stakes", () => {
    it("puts the top two options to the user and records the pick as the user's", async () => {
      const cards: DecisionCard[] = [];
      const { row, result } = await decisionRun(undefined, {
        stakes: "high",
        decide: (card) => {
          cards.push(card);
          return Promise.resolve("Do nothing");
        },
      });

      expect(row?.stakes).toBe("high");
      expect(cards).toHaveLength(1);
      expect(cards[0]).toMatchObject({
        kind: "stakes",
        question: expect.stringContaining("Confidence in \"Adopt pnpm workspaces\" is 0.52, under 0.6"),
        options: [
          { value: "Adopt pnpm workspaces", recommended: true, detail: expect.stringContaining("Weighted score 0.81.") },
          { value: "Do nothing", recommended: false, detail: expect.stringContaining("Weighted score 0.48.") },
        ],
        why: expect.stringContaining("What would change the answer: A verified report"),
      });
      expect(result.report).toContain("**Do nothing** — confidence 0.52 (lowered by 0.1: the critic is skipped at tier quick) — the user's pick at the stakes card; the writer recommended Adopt pnpm workspaces");
    });

    it("does not fire when the stakes are normal", async () => {
      const { row } = await decisionRun();
      expect(row?.stakes).toBe("normal");
      expect(row?.decision?.writer_recommendation).toBeUndefined();
    });

    it("does not fire at high stakes when confidence is 0.6 or more", async () => {
      const [write] = recorded("m4-decision/write") as [RecordedCompletion];
      const confident = { ...write, output: { ...(write.output as object), confidence: 0.7 } };
      const { row } = await decisionRun([...recorded(...DECISION_RUN), confident], { stakes: "high" });
      expect(row?.decision?.confidence).toBe(0.6);
      expect(row?.decision?.writer_recommendation).toBeUndefined();
    });
  });

  it("refuses an answer that is not one of the card's options", async () => {
    await expect(decisionRun(undefined, { stakes: "high", decide: () => Promise.resolve("Adopt yarn") })).rejects.toThrow('stakes card: "Adopt yarn" is not one of its options');
    expect(store.listRuns()[0]?.status).toBe("failed");
  });
});
