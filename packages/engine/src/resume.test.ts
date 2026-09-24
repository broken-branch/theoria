import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { RunStore, type RunRow } from "@theoria/core";
import { describe, expect, it } from "vitest";
import { resumeRun, runBrief } from "./run.ts";
import { recorded, recordingClient, runDeps, store, WHOLE_RUN } from "./test-support.ts";

const BRIEF = "Should a small team adopt pnpm workspaces?";

/**
 * A done deep-tier run, read back from a scratch store: the source of the plan, scope, research and
 * verification a seeded row holds. It is not left in the test's store, where its claims would feed the
 * prior-findings cache and shorten the resumed research.
 */
async function completedRow(): Promise<RunRow> {
  const dir = mkdtempSync(path.join(os.tmpdir(), "theoria-seed-"));
  const scratch = new RunStore(path.join(dir, "runs.sqlite"));
  try {
    const { client } = recordingClient(recorded(...WHOLE_RUN));
    await runBrief({ brief: BRIEF, mode: "research", tier: "deep" }, { ...runDeps(client), store: scratch });
    const [row] = scratch.listRuns();
    if (!row) throw new Error("no run");
    return row;
  } finally {
    scratch.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A `running` row that holds the stages listed and nothing after them, as a process that died there would leave it. */
async function orphaned(through: "plan" | "scope" | "verification" | "nothing"): Promise<string> {
  const done = await completedRow();
  const row = store.createRun({ brief: BRIEF, mode: "research", tier: "deep" });
  if (through === "nothing") return row.id;
  store.setPlan(row.id, done.tier, done.plan ?? { answers: [], tree: [] });
  if (through === "plan") return row.id;
  if (done.scope) store.setScope(row.id, done.scope);
  if (through === "scope") return row.id;
  if (done.research) store.setResearch(row.id, done.research);
  if (done.verification) store.setVerification(row.id, done.verification);
  return row.id;
}

const roles = (runId: string) => store.listCalls(runId).map((call) => call.role);

describe("resumeRun", () => {
  it("with verification stored makes only the writer call and reaches done with the same report", async () => {
    const runId = await orphaned("verification");
    const { client, requests } = recordingClient(recorded("m1-write"));

    const result = await resumeRun(runId, runDeps(client));

    const row = store.getRun(runId);
    expect(row?.status).toBe("done");
    expect(roles(runId)).toEqual(["writer"]);
    expect(result.report).toContain("# Research report: should a small team adopt pnpm workspaces?");
    expect(requests[0]?.prompt).toContain("[verified] pnpm's strict node_modules layout stops a package importing a dependency it does not declare.");
    expect(result.verification).toEqual({ verified: row?.verification?.verified, flagged: row?.verification?.flagged, dropped: row?.verification?.dropped });
    expect(client.events.listenerCount("event")).toBe(0);
  });

  it("with scope stored researches again from the scope, verifies and writes", async () => {
    const runId = await orphaned("scope");
    const { client, requests } = recordingClient(recorded("m1-research/round-1", "m1-research/round-2", "m1-research/escalation", "m1-write"));

    await resumeRun(runId, runDeps(client));

    expect(store.getRun(runId)?.status).toBe("done");
    expect(roles(runId)[0]).toBe("lead");
    expect(roles(runId)).not.toContain("scope");
    expect(requests.find((request) => request.role === "lead")?.prompt).toContain("What does pnpm's strict node_modules layout prevent that npm and yarn allow?");
    expect(store.getRun(runId)?.verification?.claims?.length).toBeGreaterThan(0);
  });

  it("with only a plan stored scopes from it and runs the rest; usage counts the calls already on the row", async () => {
    const runId = await orphaned("plan");
    // A call from before the crash sits on the row: the resumed run's usage includes it.
    store.recordEvent(runId, { type: "call.finished", callId: "before-crash", role: "intake", usage: { inputTokens: 1000, outputTokens: 10, costUsdEstimate: 0.01 }, elapsedMs: 5000 });
    const remaining = recorded(...WHOLE_RUN.slice(1));
    const { client, requests } = recordingClient(remaining);

    const result = await resumeRun(runId, runDeps(client));

    expect(store.getRun(runId)?.status).toBe("done");
    expect(roles(runId).slice(0, 2)).toEqual(["intake", "scope"]);
    expect(requests.find((request) => request.role === "scope")?.prompt).toContain("What changed in pnpm 10 for build scripts and native dependencies?");
    expect(result.usage.inputTokens).toBe(1000 + remaining.reduce((sum, completion) => sum + completion.usage.inputTokens, 0));
    expect(result.elapsedMs).toBeGreaterThan(5000);
  });

  it("marks a run with no plan failed and says it was parked at Clarify", async () => {
    const runId = await orphaned("nothing");
    const { client } = recordingClient([]);

    await expect(resumeRun(runId, runDeps(client))).rejects.toThrow(/parked at Clarify|before its plan was confirmed/);
    expect(store.getRun(runId)?.status).toBe("failed");
    expect(roles(runId)).toEqual([]);
  });

  it("refuses a run that is not interrupted", async () => {
    const { client } = recordingClient(recorded(...WHOLE_RUN));
    await runBrief({ brief: BRIEF, mode: "research", tier: "deep" }, runDeps(client));
    const done = store.listRuns()[0]?.id ?? "";
    await expect(resumeRun(done, runDeps(client))).rejects.toThrow(/is done, not interrupted/);
    await expect(resumeRun("missing", runDeps(client))).rejects.toThrow(/not found/);
  });
});
