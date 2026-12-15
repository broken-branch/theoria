import { chmodSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { RunStore } from "./run-store.ts";

let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "theoria-store-"));
  file = path.join(dir, "runs.sqlite");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("RunStore", () => {
  it("restricts new and existing data directories and the database file", () => {
    const data = path.join(dir, "data");
    let store = new RunStore(path.join(data, "runs.sqlite"));
    expect(statSync(data).mode & 0o777).toBe(0o700);
    expect(statSync(path.join(data, "runs.sqlite")).mode & 0o777).toBe(0o600);
    store.close();
    chmodSync(data, 0o755);
    chmodSync(path.join(data, "runs.sqlite"), 0o644);
    store = new RunStore(path.join(data, "runs.sqlite"));
    expect(statSync(data).mode & 0o777).toBe(0o700);
    expect(statSync(path.join(data, "runs.sqlite")).mode & 0o777).toBe(0o600);
    store.close();
  });
  it("opens an in-memory store that migrates, keeps rows until close, and creates no file", () => {
    const cwd = process.cwd();
    process.chdir(dir);
    try {
      const store = new RunStore(RunStore.MEMORY);
      const run = store.createRun({ brief: "b", mode: "research", tier: "quick" });
      expect(store.getRun(run.id)).toMatchObject({ id: run.id, status: "running" });
      expect(store.listRuns()).toHaveLength(1);
      store.close();
      expect(readdirSync(dir)).toEqual([]);
      const fresh = new RunStore(RunStore.MEMORY);
      expect(fresh.listRuns()).toEqual([]);
      fresh.close();
    } finally {
      process.chdir(cwd);
    }
  });
  it("writes one calls row per finished call with role, tokens, cost and wall-clock", () => {
    const store = new RunStore(file);
    const run = store.createRun({ brief: "b", mode: "research", tier: "quick" });
    store.recordEvent(run.id, { type: "call.started", callId: "c1", role: "writer", at: 1 });
    store.recordEvent(run.id, {
      type: "call.finished",
      callId: "c1",
      role: "writer",
      usage: { inputTokens: 100, outputTokens: 20, costUsdEstimate: 0.005 },
      elapsedMs: 1234,
    });

    expect(store.listCalls(run.id)).toMatchObject([
      { id: "c1", role: "writer", input_tokens: 100, output_tokens: 20, cost_usd_estimate: 0.005, elapsed_ms: 1234 },
    ]);
    store.close();
  });

  it("persists every event of a run in order", () => {
    const store = new RunStore(file);
    const run = store.createRun({ brief: "b", mode: "decision", tier: "standard" });
    store.recordEvent(run.id, { type: "call.started", callId: "c1", role: "writer", at: 1 });
    store.recordEvent(run.id, { type: "call.text", callId: "c1", text: "hello" });
    store.recordEvent(run.id, { type: "call.failed", callId: "c1", role: "writer", error: "boom", elapsedMs: 5 });

    expect(store.listEvents(run.id).map(({ event }) => event)).toEqual([
      { type: "call.started", callId: "c1", role: "writer", at: 1 },
      { type: "call.text", callId: "c1", text: "hello" },
      { type: "call.failed", callId: "c1", role: "writer", error: "boom", elapsedMs: 5 },
    ]);
    expect(store.listCalls(run.id)).toEqual([]);
    store.close();
  });

  it("keeps a finished run across reopening the same file", () => {
    const first = new RunStore(file);
    const run = first.createRun({ brief: "b", mode: "research", tier: "deep" });
    first.finishRun(run.id, { status: "done", report: "# Report" });
    first.close();

    const second = new RunStore(file);
    expect(second.getRun(run.id)).toMatchObject({ id: run.id, tier: "deep", status: "done", report: "# Report" });
    second.close();
  });

  it("persists the exhaustive tier; removing it from migration 010's CHECK makes this fail", () => {
    const store = new RunStore(file);
    const run = store.createRun({ brief: "b", mode: "research", tier: "exhaustive" });

    expect(store.getRun(run.id)?.tier).toBe("exhaustive");
    store.close();
  });

  it("renames the tier letters of runs stored before migration 009 and keeps their events", () => {
    const before = new DatabaseSync(file);
    before.exec(`
      CREATE TABLE schema_migrations (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL) STRICT;
      INSERT INTO schema_migrations VALUES ('001_runs_events_calls', 0), ('002_runs_plan_scope', 0), ('003_runs_research', 0),
        ('004_runs_verification', 0), ('005_runs_audience', 0), ('006_runs_claim_notes', 0), ('007_runs_decision', 0), ('008_runs_stakes', 0);
      CREATE TABLE runs (
        id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, brief TEXT NOT NULL,
        mode TEXT NOT NULL CHECK (mode IN ('research', 'decision')),
        tier TEXT NOT NULL CHECK (tier IN ('S', 'M', 'L')),
        status TEXT NOT NULL CHECK (status IN ('running', 'done', 'failed')),
        finished_at INTEGER, report TEXT, plan TEXT, scope TEXT, research TEXT, verification TEXT,
        audience TEXT NOT NULL DEFAULT 'human' CHECK (audience IN ('human', 'ai', 'both')),
        claim_notes TEXT NOT NULL DEFAULT '{}', decision TEXT,
        stakes TEXT NOT NULL DEFAULT 'normal' CHECK (stakes IN ('normal', 'high'))
      ) STRICT;
      CREATE TABLE events (id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL REFERENCES runs(id), at INTEGER NOT NULL, type TEXT NOT NULL, payload TEXT NOT NULL) STRICT;
      CREATE TABLE calls (id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id), role TEXT NOT NULL, input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL, cost_usd_estimate REAL NOT NULL, elapsed_ms INTEGER NOT NULL, recorded_at INTEGER NOT NULL) STRICT;
      INSERT INTO runs (id, created_at, brief, mode, tier, status) VALUES ('s', 1, 'b', 'research', 'S', 'done'), ('m', 2, 'b', 'research', 'M', 'done'), ('l', 3, 'b', 'decision', 'L', 'failed');
      INSERT INTO events (run_id, at, type, payload) VALUES ('l', 4, 'call.text', '{"type":"call.text","callId":"c1","text":"kept"}');
    `);
    before.close();

    const store = new RunStore(file);
    expect(store.listRuns().map((run) => [run.id, run.tier])).toEqual([["s", "quick"], ["m", "standard"], ["l", "deep"]]);
    expect(store.listEvents("l").map(({ event }) => event)).toEqual([{ type: "call.text", callId: "c1", text: "kept" }]);
    store.close();
  });

  it("stores per-claim export exclusions and notes on the run row", () => {
    const store = new RunStore(file);
    const run = store.createRun({ brief: "b", mode: "research", tier: "quick" });
    store.setClaimNotes(run.id, { c1: { excluded: true, note: "verbatim note" } });

    expect(store.getRun(run.id)?.claim_notes).toEqual({ c1: { excluded: true, note: "verbatim note" } });
    store.close();
  });
});
