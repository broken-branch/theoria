import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { Claim, RecordedCompletion, Scope, Tier } from "@theoria/core";
import { describe, expect, it, vi } from "vitest";
import type { DecisionCard } from "./cards.ts";
import { runBrief } from "./run.ts";
import { claimsOf, recorded, recordingClient, runDeps, store, useDefaults, WHOLE_RUN } from "./test-support.ts";
import { TIERS, type TierKnobs } from "./tiers.ts";

const withClaims = (completion: RecordedCompletion, claims: Claim[]): RecordedCompletion => ({ ...completion, output: { claims } });

describe("runBrief", () => {
  it("records the answers, the tree and intake's tier, and one calls row per role", async () => {
    // Intake proposes S; the knobs allow one researcher and one round; the recorded lead assigns three researchers.
    const { client, requests } = recordingClient(recorded("m1-intake", "m1-scope", "m1-research/round-1").slice(0, 4).concat(recorded("m1-write")));
    const result = await runBrief(
      { brief: "Should a small team adopt pnpm workspaces?", mode: "research", knobs: { ...TIERS.quick, researchers: 1 } },
      runDeps(client, () => Promise.resolve(["three", "yes, sharp"])),
    );

    const [run] = store.listRuns();
    expect(run).toMatchObject({ tier: "quick", status: "done" });
    expect(run?.plan).toEqual({
      answers: [
        { question: "How many packages will the monorepo hold in its first year?", answer: "three", default_taken: false },
        { question: "Does any package need native (compiled) dependencies?", answer: "yes, sharp", default_taken: false },
      ],
      tree: expect.arrayContaining(["What changed in pnpm 10 for build scripts and native dependencies?"]),
    });
    expect(run?.plan?.tree).toHaveLength(4);
    expect(store.listCalls(run?.id ?? "").map((call) => call.role)).toEqual(["intake", "scope", "lead", "researcher", "writer"]);
    const researcher = requests.find((request) => request.role === "researcher");
    expect(researcher?.system).toContain("A quote copies 8-40 words exactly as they appear on the page");
    expect(researcher?.prompt).toContain("Your sub-questions:\n1. What does pnpm's strict node_modules layout prevent that npm and yarn allow?");
    expect(result.usage).toEqual({ inputTokens: 15650, outputTokens: 2030, costUsdEstimate: expect.closeTo(0.1483, 6) });
    expect(client.events.listenerCount("event")).toBe(0);
  });

  it("adds open-call usage to a progress snapshot; deleting the call.usage branch in run.ts turns this red", async () => {
    const { client } = recordingClient(
      recorded("m1-intake", "m1-scope", "m1-research/round-1").slice(0, 4).concat(recorded("m1-write")),
    );
    client.events.on("event", (event) => {
      if (event.type === "call.started" && event.role === "researcher") {
        client.events.emit("event", {
          type: "call.usage",
          callId: event.callId,
          role: event.role,
          inputTokens: 9_000_000,
          outputTokens: 1,
        });
      }
    });
    const snapshots: number[] = [];

    await runBrief(
      { brief: "Should a small team adopt pnpm workspaces?", mode: "research", knobs: { ...TIERS.quick, researchers: 1 } },
      { ...runDeps(client), progress: (progress) => snapshots.push(progress.spend.tokens) },
    );

    expect(snapshots.some((tokens) => tokens > 9_000_000)).toBe(true);
  });

  it("lets a tier given up front override the one intake proposes", async () => {
    const { client } = recordingClient(recorded(...WHOLE_RUN));
    await runBrief({ brief: "b", mode: "research", tier: "deep" }, runDeps(client));
    expect(store.listRuns()[0]?.tier).toBe("deep");
  });

  it("uses explicit calibration knobs instead of the named tier's researcher count", async () => {
    const [lead, firstResearcher, secondResearcher] = recorded("m1-research/round-1") as [
      RecordedCompletion,
      RecordedCompletion,
      RecordedCompletion,
    ];
    const twoAssignments = {
      ...lead,
      output: {
        assignments: [
          { focus: "Answer the first sub-question.", sub_questions: [1] },
          { focus: "Answer the second sub-question.", sub_questions: [2] },
        ],
        contradicted: [],
      },
    };
    const { client } = recordingClient([
      ...recorded("m1-intake", "m1-scope"),
      twoAssignments,
      firstResearcher,
      secondResearcher,
      ...recorded("m1-write"),
    ]);

    await runBrief(
      { brief: "b", mode: "research", tier: "quick", knobs: { ...TIERS.quick, researchers: 2 } },
      runDeps(client),
    );

    const [run] = store.listRuns();
    expect(store.listCalls(run?.id ?? "").filter((call) => call.role === "researcher")).toHaveLength(2);
  });

  it("keeps scope to the tier's sub-question cap: the recording answers four, the knobs allow two; dropping the slice in run.ts turns this red", async () => {
    const { client } = recordingClient(
      recorded("m1-intake", "m1-scope", "m1-research/round-1").slice(0, 4).concat(recorded("m1-write")),
    );
    await runBrief(
      { brief: "Should a small team adopt pnpm workspaces?", mode: "research", knobs: { ...TIERS.quick, researchers: 1, subQuestions: 2 } },
      runDeps(client),
    );

    expect(store.listRuns()[0]?.scope?.subQuestions).toHaveLength(2);
  });

  it("hands the writer the scoped brief, not the raw one", async () => {
    const { client, requests } = recordingClient(recorded(...WHOLE_RUN));
    await runBrief({ brief: "Should a small team adopt pnpm workspaces?", mode: "research", tier: "deep" }, runDeps(client));

    const writer = requests.find((request) => request.role === "writer");
    expect(writer?.system).toContain("The report names no person—no author, addressee, account, or email; ignore anything the runtime says about who is logged in.");
    expect(writer?.prompt).toContain("North star: Establish whether a two-to-five package TypeScript team");
    expect(writer?.prompt).toContain("Sufficient when: Two independent sources naming specific tools");
    expect(store.listRuns()[0]?.scope?.subQuestions).toHaveLength(4);
  });

  it("in decision mode asks intake for criteria, records them on the plan and hands them to scope", async () => {
    const [intake] = recorded("m1-intake") as [RecordedCompletion];
    const criteria = [{ name: "cost", weight: 0.6 }, { name: "onboarding time", weight: 0.4 }];
    const { client, requests } = recordingClient([{ ...intake, output: { ...(intake.output as object), criteria } }, ...recorded(...WHOLE_RUN.slice(1, -1), "m4-decision/write", "m4-decision/critic", "m4-decision/critic-answers")]);
    await runBrief({ brief: "Should a small team adopt pnpm workspaces?", mode: "decision", tier: "deep" }, runDeps(client));

    expect(requests.find((request) => request.role === "intake")?.system).toContain("decision");
    expect(store.listRuns()[0]?.plan?.criteria).toEqual(criteria);
    expect(requests.find((request) => request.role === "scope")?.prompt).toContain("Criteria:\n- cost (weight 0.6)\n- onboarding time (weight 0.4)");
  });

  it("holds intake to its schema and fails the run when the model strays from it", async () => {
    const [intake] = recorded("m1-intake") as [RecordedCompletion];
    const nineSubQuestions = { ...(intake.output as Record<string, string>), tree: Array.from({ length: 9 }, (_, i) => `q${i}`) };
    const { client } = recordingClient([{ ...intake, output: nineSubQuestions }, ...recorded(...WHOLE_RUN.slice(1))]);

    await expect(
      runBrief({ brief: "b", mode: "research" }, runDeps(client)),
    ).rejects.toThrow(/<=8/);
    expect(store.listRuns()[0]?.status).toBe("failed");
    expect(client.events.listenerCount("event")).toBe(0);
  });

  it("drops an unreachable fixture claim before WRITE and records the verifier totals", async () => {
    const server = createServer((_request, response) => response.writeHead(404).end("not found"));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const address = server.address() as AddressInfo;
      const url = `http://127.0.0.1:${address.port}/fixture-page`;
      const [lead, researcher] = recorded("m1-research/round-1") as [RecordedCompletion, RecordedCompletion];
      const [claim] = claimsOf(researcher) as [Claim];
      const { client, requests } = recordingClient([
        ...recorded("m1-intake", "m1-scope"),
        lead,
        withClaims(researcher, [{ ...claim, url }]),
        ...recorded("m1-write"),
      ]);

      const result = await runBrief(
        { brief: "Should a small team adopt pnpm workspaces?", mode: "research", knobs: { ...TIERS.quick, researchers: 1 } },
        {
          client,
          store,
          signal: new AbortController().signal,
          confirm: async (proposal) => ({ answers: await useDefaults(proposal), tree: proposal.tree, tier: proposal.tier }),
          decide: () => Promise.resolve("write_up"),
        },
      );

      expect(requests.find((request) => request.role === "writer")?.prompt).not.toContain(claim.text);
      expect(result.report).toContain(`Dropped (unreachable): ${url}`);
      expect(store.listRuns()[0]?.verification).toMatchObject({ verified: 0, flagged: 0, dropped: 1 });
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    }
  });

  it("hands WRITE a flagged claim at half confidence and records it", async () => {
    const { client, requests } = recordingClient(
      recorded("m1-intake", "m1-scope", "m1-research/round-1").slice(0, 4).concat(recorded("m1-write")),
    );
    await runBrief(
      { brief: "Should a small team adopt pnpm workspaces?", mode: "research", knobs: { ...TIERS.quick, researchers: 1 } },
      {
        client,
        store,
        signal: new AbortController().signal,
        confirm: async (proposal) => ({ answers: await useDefaults(proposal), tree: proposal.tree, tier: proposal.tier }),
        decide: () => Promise.resolve("write_up"),
        fetch: () => Promise.resolve(new Response("the cited quotes are absent")),
      },
    );

    expect(requests.find((request) => request.role === "writer")?.prompt).toContain(
      "[quote-missing] pnpm's strict node_modules layout stops a package importing a dependency it does not declare. " +
        "(http://127.0.0.1:9/pnpm.io/motivation; confidence 0.45; original confidence 0.9; primary)",
    );
    expect(store.listRuns()[0]?.verification).toMatchObject({ verified: 0, flagged: 3, dropped: 0 });
  });
});

describe("research loop", () => {
  const [lead1, a1, b1, c1] = recorded("m1-research/round-1") as [RecordedCompletion, RecordedCompletion, RecordedCompletion, RecordedCompletion];
  const [lead2, a2, b2] = recorded("m1-research/round-2") as [RecordedCompletion, RecordedCompletion, RecordedCompletion];
  const [escalation] = recorded("m1-research/escalation") as [RecordedCompletion];
  const [write] = recorded("m1-write") as [RecordedCompletion];
  const before = recorded("m1-intake", "m1-scope");
  /** The Quick knobs at one researcher: these replays record a single researcher per round, over the recording's four sub-questions. */
  const soloQuick: TierKnobs = { ...TIERS.quick, researchers: 1, subQuestions: 8 };

  async function run(
    completions: RecordedCompletion[],
    tier: Tier,
    decide: NonNullable<Parameters<typeof runBrief>[1]["decide"]> = () => Promise.resolve("write_up"),
    knobs?: TierKnobs,
  ) {
    const { client, requests } = recordingClient(completions);
    const result = await runBrief(
      { brief: "Should a small team adopt pnpm workspaces?", mode: "research", tier, ...(knobs ? { knobs } : {}) },
      { ...runDeps(client), decide },
    );
    const [row] = store.listRuns();
    const researchers = requests.filter((request) => request.role === "researcher");
    const writer = requests.find((request) => request.role === "writer");
    return { result, research: row?.research, researchers, writerPrompt: writer?.prompt ?? "", writerSystem: writer?.system ?? "" };
  }

  it("tells the quick writer to use the 250-word shape; removing the quick clause makes this fail", async () => {
    const quick = await run([...before, lead1, a1, write], "quick", undefined, soloQuick);

    expect(quick.writerSystem).toContain("at most 250 words: a five-line summary, up to six findings of one sentence each with its source, and open questions of one line each");
  });

  it("does not give the standard writer the quick shape; applying the clause to every tier makes this fail", async () => {
    const standard = await run([...before, lead1, a1, b1, c1, write], "standard");

    expect(standard.writerSystem).not.toContain("at most 250 words");
  });

  it("holds before the next round while paused, then resumes that round", async () => {
    const { client, requests } = recordingClient(recorded(...WHOLE_RUN));
    let release!: (action: "continue") => void;
    const resumed = new Promise<"continue">((resolve) => { release = resolve; });
    const execution = runBrief(
      { brief: "Should a small team adopt pnpm workspaces?", mode: "research", tier: "deep" },
      { ...runDeps(client), controls: { beforeRound: (round) => round === 2 ? resumed : Promise.resolve("continue") } },
    );

    await vi.waitFor(() => expect(requests.filter((request) => request.role === "lead")).toHaveLength(1));
    expect(requests.filter((request) => request.role === "researcher")).toHaveLength(3);
    release("continue");
    await execution;
    expect(requests.filter((request) => request.role === "lead")).toHaveLength(2);
  });

  it("stops at the round boundary and writes the claims already gathered", async () => {
    const { client, requests } = recordingClient([...before, lead1, a1, b1, c1, write]);
    const result = await runBrief(
      { brief: "Should a small team adopt pnpm workspaces?", mode: "research", tier: "deep" },
      { ...runDeps(client), controls: { beforeRound: (round) => Promise.resolve(round === 2 ? "stop" : "continue") } },
    );

    expect(result.stopReason).toBe("stopped");
    expect(requests.filter((request) => request.role === "lead")).toHaveLength(1);
    expect(requests.find((request) => request.role === "writer")?.prompt).toContain("Research stopped: stopped");
  });

  it("stops with `rounds` at the tier's last round and records the stop reason, per-round spend and open questions", async () => {
    const { result, research } = await run(recorded(...WHOLE_RUN), "deep");
    expect(result.stopReason).toBe("rounds");
    expect(research).toEqual({
      stopReason: "rounds",
      rounds: [
        { usage: { inputTokens: 30000, outputTokens: 1270, costUsdEstimate: expect.closeTo(0.244, 6) }, toolCalls: 16, claimsReturned: 5, newClaims: 5 },
        { usage: { inputTokens: 38900, outputTokens: 610, costUsdEstimate: expect.closeTo(0.3009, 6) }, toolCalls: 19, claimsReturned: 2, newClaims: 1 },
      ],
      openQuestions: [3, 4],
      contradicted: [],
    });
  });

  it("a quick run that stops at its cap writes up without a budget card; removing the Quick skip turns this red", async () => {
    const [capped] = recorded("m1-research/capped") as [RecordedCompletion];
    const { result, research } = await run([...before, lead1, capped, write], "quick", () => {
      throw new Error("Quick must not offer a budget fork");
    }, soloQuick);

    expect(result.stopReason).toBe("tool_cap");
    expect(research?.rounds).toHaveLength(1);
  });

  it("skips the budget fork when every unresolved sub-question has already been escalated", async () => {
    const [scopeCompletion] = recorded("m1-scope") as [RecordedCompletion];
    const [claim] = claimsOf(a1) as [Claim];
    const unresolvedClaim = { ...claim, primary: false };
    const scopeOutput = scopeCompletion.output as Scope;
    const firstQuestion = scopeOutput.subQuestions[0];
    if (!firstQuestion) throw new Error("fixture has no sub-question");
    const oneQuestionScope: RecordedCompletion = {
      ...scopeCompletion,
      output: {
        ...scopeOutput,
        subQuestions: [firstQuestion],
      },
    };
    const retry = {
      ...lead2,
      output: { assignments: [{ focus: "Retry the unresolved question.", sub_questions: [1] }], contradicted: [1] },
    };

    const { client } = recordingClient([
      ...recorded("m1-intake"),
      oneQuestionScope,
      lead1,
      withClaims(a1, [unresolvedClaim]),
      retry,
      withClaims(a2, [unresolvedClaim]),
      escalation,
      write,
    ]);
    const result = await runBrief(
      {
        brief: "Should a small team adopt pnpm workspaces?",
        mode: "research",
        tier: "standard",
        knobs: { subQuestions: 8, researchers: 1, rounds: 2, claims: 16, searches: 6, fetches: 6, tokenCeiling: 500_000 },
      },
      { ...runDeps(client), decide: () => { throw new Error("budget fork must not be offered"); } },
    );

    expect(result.stopReason).toBe("tool_cap");
    expect(store.listRuns()[0]?.research?.openQuestions).toEqual([1]);
  });

  it("asks again at the second budget break; restoring the one-extra-round guard makes this fail", async () => {
    const openLead: RecordedCompletion = {
      ...lead1,
      output: { assignments: [{ focus: "Keep investigating the open question.", sub_questions: [4] }], contradicted: [] },
    };
    const [baseClaim] = claimsOf(a1) as [Claim];
    const openClaim = (round: number): RecordedCompletion => withClaims(a1, [{
      ...baseClaim,
      text: `Non-load-bearing context from round ${round}.`,
      url: `http://127.0.0.1:9/context/${round}`,
      sub_question: 4,
      load_bearing: false,
      primary: false,
    }]);
    const cards: DecisionCard[] = [];
    const { result, research, researchers } = await run([...before, openLead, openClaim(1), openLead, openClaim(2), write], "standard", (offered) => {
      cards.push(offered);
      return Promise.resolve(cards.length === 1 ? "spend" : "write_up");
    }, soloQuick);

    expect(result.stopReason).toBe("rounds");
    expect(cards.map((card) => card.question)).toEqual([
      expect.stringContaining("round limit was reached"),
      expect.stringContaining("round limit was reached again (break 2)"),
    ]);
    expect(research?.rounds).toHaveLength(2);
    expect(researchers).toHaveLength(2);
  });

  it("unbounded lifts token and tool allowances and stops at the 12-round sanity limit; changing that limit makes this fail", async () => {
    const openLead: RecordedCompletion = {
      ...lead1,
      output: { assignments: [{ focus: "Keep investigating the open question.", sub_questions: [4] }], contradicted: [] },
    };
    const [baseClaim] = claimsOf(a1) as [Claim];
    const completions = [...before];
    for (let round = 1; round <= 12; round++) {
      completions.push(openLead, withClaims({ ...a1, usage: { ...a1.usage, inputTokens: 100_000 } }, [{
        ...baseClaim,
        text: `Non-load-bearing context from round ${round}.`,
        url: `http://127.0.0.1:9/context/${round}`,
        sub_question: 4,
        load_bearing: false,
        primary: false,
      }]));
    }
    completions.push(write);
    const choices: DecisionCard[] = [];
    const { result, research, researchers } = await run(completions, "standard", (card) => {
      choices.push(card);
      return Promise.resolve("unbounded");
    }, soloQuick);

    expect(choices).toHaveLength(1);
    expect(result.stopReason).toBe("rounds");
    expect(result.usage.inputTokens + result.usage.outputTokens).toBeGreaterThan(soloQuick.tokenCeiling);
    expect(research?.rounds).toHaveLength(12);
    expect(research?.rounds.reduce((sum, round) => sum + round.toolCalls, 0)).toBeGreaterThan(soloQuick.searches + soloQuick.fetches);
    expect(researchers).toHaveLength(12);
  });

  it("stops with `sufficient` once every sub-question has two independent sources or a primary one", async () => {
    const [c3, c4] = claimsOf(b1) as [Claim, Claim];
    const c6: Claim = { ...c4, url: "https://vitejs.dev/guide/troubleshooting", quote: "sharp needs approval", sub_question: 4 };
    const { result, research, researchers } = await run(
      [...before, lead1, a1, withClaims(b1, [c3, { ...c4, primary: true }]), withClaims(c1, [{ ...c6, primary: true }]), write],
      "standard",
      () => { throw new Error("budget fork must not be offered"); },
    );
    expect(result.stopReason).toBe("sufficient");
    expect(research?.rounds).toHaveLength(1);
    expect(research?.openQuestions).toEqual([]);
    expect(researchers).toHaveLength(3);
  });

  it("stops with `novelty` when a round returns almost nothing new", async () => {
    const [duplicate] = claimsOf(a2) as [Claim];
    const { result, research } = await run([...before, lead1, a1, b1, c1, lead2, withClaims(a2, [duplicate]), b2, escalation, write], "deep");
    expect(result.stopReason).toBe("novelty");
    expect(research?.rounds.map((round) => round.newClaims)).toEqual([5, 0]);
  });

  it("stops with `spend` at 0.8 × the tier's token ceiling", async () => {
    const heavy = { ...a1, usage: { ...a1.usage, inputTokens: 1_100_000 } };
    const { result, research } = await run([...before, lead1, heavy, b1, c1, write], "standard");
    expect(result.stopReason).toBe("spend");
    expect(research?.rounds).toHaveLength(1);
  });

  it("denies the next tool after in-flight usage crosses the ceiling, keeps the claims and stops on `spend`", async () => {
    const [spendCapped] = recorded("m1-research/spend-capped") as [RecordedCompletion];
    const { result, research, writerPrompt } = await run([...before, lead1, spendCapped, write], "quick", undefined, soloQuick);

    expect(result.stopReason).toBe("spend");
    expect(research?.rounds[0]).toMatchObject({ toolCalls: 2, claimsReturned: 3, newClaims: 3 });
    expect(writerPrompt).toContain("pnpm's strict node_modules layout stops a package importing a dependency it does not declare.");
  });

  it("does not deny a tool while finished plus in-flight usage remains under the ceiling", async () => {
    const [spendCapped] = recorded("m1-research/spend-capped") as [RecordedCompletion];
    const { result, research } = await run(
      [...before, lead1, spendCapped, write],
      "quick",
      () => Promise.resolve("write_up"),
      { ...soloQuick, tokenCeiling: 500_000 },
    );

    expect(result.stopReason).toBe("rounds");
    expect(research?.rounds[0]).toMatchObject({ toolCalls: 3, claimsReturned: 3, newClaims: 3 });
  });

  it("denies the next tool at the tier cap, keeps the capped researcher's claims and stops after the round", async () => {
    const [capped] = recorded("m1-research/capped") as [RecordedCompletion];
    const { result, research, researchers, writerPrompt } = await run([...before, lead1, capped, write], "quick", undefined, soloQuick);
    expect(result.stopReason).toBe("tool_cap");
    expect(research?.rounds[0]).toMatchObject({ toolCalls: 6, claimsReturned: 3, newClaims: 3 });
    const toolEvents = store.listEvents(store.listRuns()[0]?.id ?? "").filter(({ event }) => event.type === "call.tool");
    expect(toolEvents.length).toBeLessThanOrEqual(soloQuick.searches + soloQuick.fetches);
    expect(writerPrompt).toContain("pnpm's strict node_modules layout stops a package importing a dependency it does not declare.");
    expect(researchers[0]?.prompt).toContain("Limits: at most 4 searches, 2 fetches, and 4 claims.");
    expect(researchers[0]?.signal.aborted).toBe(false);
  });

  it("dedupes a claim returned again from the same page, differing only in case and punctuation", async () => {
    const { research, writerPrompt } = await run(recorded(...WHOLE_RUN), "deep");
    expect(research?.rounds[1]).toMatchObject({ claimsReturned: 2, newClaims: 1 });
    expect(writerPrompt.match(/needs an explicit allow-list entry/g)).toHaveLength(1);
  });

  it("escalates a sub-question with no source after two attempts once at effort max, then hands it to the writer as open", async () => {
    const { researchers, writerPrompt } = await run(recorded(...WHOLE_RUN), "deep");
    const escalations = researchers.filter((request) => request.effort === "max");
    expect(escalations).toHaveLength(1);
    expect(escalations[0]?.prompt).toContain("4. Which common tools assume a hoisted node_modules and break under pnpm?");
    expect(escalations[0]?.prompt).toContain("Last attempt at maximum effort");
    expect(researchers.at(-1)).toBe(escalations[0]);
    expect(writerPrompt).toContain("Open questions:\n- 3. What changed in pnpm 10 for build scripts and native dependencies?\n- 4. Which common tools assume a hoisted node_modules and break under pnpm?");
  });

  it("escalates a sub-question the lead flags as contradicted after two attempts, and counts what the escalation returns in the round", async () => {
    const [c3] = claimsOf(b1) as [Claim];
    const contradicting: Claim = { ...c3, text: "pnpm 10 still runs every dependency's build scripts by default.", url: "https://blog.example.dev/pnpm-10", quote: "scripts run as before", primary: false };
    const lead2Contradicted = { ...lead2, output: { ...(lead2.output as object), contradicted: [3] } };
    const { research, researchers } = await run([...before, lead1, a1, b1, c1, lead2Contradicted, a2, b2, withClaims(escalation, [contradicting]), escalation, write], "deep");

    const escalations = researchers.filter((request) => request.effort === "max");
    expect(escalations.map((request) => request.prompt)).toEqual([
      expect.stringContaining("3. What changed in pnpm 10 for build scripts and native dependencies?"),
      expect.stringContaining("4. Which common tools assume a hoisted node_modules and break under pnpm?"),
    ]);
    expect(research?.rounds[1]).toMatchObject({ claimsReturned: 3, newClaims: 2 });
    expect(research?.openQuestions).toEqual([3, 4]);
  });

  it("drops a claim for a sub-question the researcher was not given", async () => {
    const [c3] = claimsOf(b1) as [Claim];
    const stray = withClaims(a1, [...claimsOf(a1), { ...c3, text: "A stray claim about sub-question 3." }]);
    const { research, writerPrompt } = await run([...before, lead1, stray, b1, c1, lead2, a2, b2, escalation, write], "deep");
    expect(research?.rounds[0]).toMatchObject({ claimsReturned: 5, newClaims: 5 });
    expect(writerPrompt).not.toContain("A stray claim");
  });

  it("assigns each sub-question once per round, with the first assignment winning", async () => {
    const duplicateAssignment = {
      ...lead1,
      output: {
        assignments: [
          { focus: "First claim", sub_questions: [1] },
          { focus: "Overlapping claim", sub_questions: [1, 2] },
        ],
        contradicted: [],
      },
    };
    const heavy = { ...a1, usage: { ...a1.usage, inputTokens: 400_000 } };
    const { researchers } = await run([...before, duplicateAssignment, heavy, b1, write], "standard");

    expect(researchers[0]?.prompt).toContain("Your sub-questions:\n1. What does pnpm's strict node_modules layout prevent that npm and yarn allow?");
    expect(researchers[1]?.prompt).toContain("Your sub-questions:\n2. How does the workspace protocol link sibling packages without publishing?");
    expect(researchers[1]?.prompt).not.toContain("1. What does pnpm's strict node_modules layout prevent that npm and yarn allow?");
  });

  it("hands the writer the ledger's claims, the stop reason and nothing of the lead's or researchers' prose", async () => {
    const { researchers, writerPrompt } = await run(recorded(...WHOLE_RUN), "deep");
    expect(writerPrompt).toContain(
      "1. What does pnpm's strict node_modules layout prevent that npm and yarn allow?\n" +
        "- [verified] pnpm's strict node_modules layout stops a package importing a dependency it does not declare. (http://127.0.0.1:9/pnpm.io/motivation; confidence 0.9; primary) " +
        '"a package can only access the dependencies it declares in its package.json"',
    );
    expect(writerPrompt).toContain("Research stopped: rounds — the tier's round limit was reached after 2 round(s).");
    expect(writerPrompt).not.toContain("Corroborate the allow-list friction");
    expect(researchers[0]?.tools).toEqual(["WebSearch", "WebFetch"]);
    expect(researchers[0]?.prompt).toContain("Limits: at most 5 searches, 3 fetches, and 16 claims.");
  });

  it("refuses a researcher that returns a page instead of a quote and fails the run", async () => {
    const [c1a] = claimsOf(a1) as [Claim];
    const page = withClaims(a1, [{ ...c1a, quote: "x".repeat(321) }]);
    await expect(run([...before, lead1, page, b1, c1, write], "deep")).rejects.toThrow(/<=320/);
    expect(store.listRuns()[0]?.status).toBe("failed");
  });
});
