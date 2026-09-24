#!/usr/bin/env node
// The pre-registered evaluation (proposal §6): every replay fixture set fixtures/eval.json names through
// runBrief, one line each, so an engine change can be compared before and after. Run by hand for a before/after
// comparison: `node scripts/eval.ts`. CI runs it once through eval-script.test.ts to keep it working, never the app;
// no model call is made.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { EvalRegistrySchema, RunStore, type Claim, type Mode, type RecordedCompletion, type Tier } from "../packages/core/src/index.ts";
import { headlessAnswer, runBrief } from "../packages/engine/src/index.ts";
import { ReplayModelClient, readRecordedCompletions } from "../packages/providers/src/index.ts";

const FIXTURES = path.resolve(import.meta.dirname, "../fixtures");
/** The fixture sets: each names its mode, its tier and its recordings in call order, relative to fixtures/. */
const REGISTRY = path.join(FIXTURES, "eval.json");

interface FixtureSet {
  name: string;
  mode: Mode;
  tier: Tier;
  completions: RecordedCompletion[];
}

function readSets(): FixtureSet[] {
  return Object.entries(EvalRegistrySchema.parse(JSON.parse(readFileSync(REGISTRY, "utf8")))).map(([name, { mode, tier, completions }]) => ({
    name,
    mode,
    tier,
    completions: completions.flatMap((file) => readRecordedCompletions(path.join(FIXTURES, file))),
  }));
}

/** Serves each recorded claim's quote at its URL, so the verifier runs without the web. */
function fixtureFetch(completions: readonly RecordedCompletion[]): typeof globalThis.fetch {
  const quotes = new Map<string, string>();
  for (const { output } of completions) {
    if (typeof output !== "object" || output === null || !("claims" in output) || !Array.isArray(output.claims)) continue;
    for (const claim of output.claims as Claim[]) quotes.set(claim.url, claim.quote);
  }
  return (input) => {
    const quote = quotes.get(String(input));
    return Promise.resolve(quote === undefined ? new Response("not found", { status: 404 }) : new Response(`<p>${quote}</p>`));
  };
}

async function evaluate(set: FixtureSet): Promise<Record<string, string | number>> {
  // A store per set: the prior-findings cache must not carry one set's claims into the next.
  const temporary = mkdtempSync(path.join(os.tmpdir(), "theoria-eval-"));
  const store = new RunStore(path.join(temporary, "runs.sqlite"));
  try {
    const client = new ReplayModelClient(set.completions);
    const result = await runBrief(
      { brief: `eval: ${set.name}`, mode: set.mode, tier: set.tier },
      {
        client,
        store,
        signal: new AbortController().signal,
        confirm: (intake) => Promise.resolve({ answers: intake.questions.map((q) => q.default), tree: intake.tree, tier: set.tier, criteria: intake.criteria }),
        decide: (card) => Promise.resolve(headlessAnswer(card)),
        fetch: fixtureFetch(set.completions),
      },
    );
    const [run] = store.listRuns();
    const research = run?.research;
    return {
      fixture: set.name,
      claims: research?.rounds.reduce((sum, round) => sum + round.claimsReturned, 0) ?? 0,
      verified: result.verification.verified,
      flagged: result.verification.flagged,
      dropped: result.verification.dropped,
      rounds: research?.rounds.length ?? 0,
      stop: result.stopReason,
      tools: store.listEvents(run?.id ?? "").filter(({ event }) => event.type === "call.tool").length,
      tokens: result.usage.inputTokens + result.usage.outputTokens,
    };
  } finally {
    store.close();
    rmSync(temporary, { recursive: true, force: true });
  }
}

const COLUMNS: [string, number][] = [["fixture", 24], ["claims", 6], ["verified", 8], ["flagged", 7], ["dropped", 7], ["rounds", 6], ["stop", 10], ["tools", 5], ["tokens", 7]];
const line = (row: Record<string, string | number>) =>
  COLUMNS.map(([column, width], i) => (i === 0 ? String(row[column]).padEnd(width) : String(row[column]).padStart(width))).join("  ");

const sets = readSets();
process.stdout.write(`${line(Object.fromEntries(COLUMNS.map(([column]) => [column, column])))}\n`);
for (const set of sets) process.stdout.write(`${line(await evaluate(set))}\n`);
