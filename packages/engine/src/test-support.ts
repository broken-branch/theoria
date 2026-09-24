import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { RunStore, type Claim, type Intake, type RecordedCompletion } from "@theoria/core";
import { ReplayModelClient, readRecordedCompletions, type CompleteRequest, type ModelClient } from "@theoria/providers";
import { afterEach, beforeEach } from "vitest";

export const FIXTURES = path.resolve(import.meta.dirname, "../../../fixtures");
export const recorded = (...names: string[]) => names.flatMap((name) => readRecordedCompletions(path.join(FIXTURES, `${name}.json`)));
/** The whole recorded deep-tier run: intake, scope, two research rounds, one escalation, the writer. */
export const WHOLE_RUN = ["m1-intake", "m1-scope", "m1-research/round-1", "m1-research/round-2", "m1-research/escalation", "m1-write"];
export const claimsOf = (completion: RecordedCompletion) => (completion.output as { claims: Claim[] }).claims;
const fixtureQuotes = new Map<string, string>(
  recorded("m1-research/round-1", "m1-research/round-2", "m1-research/escalation")
    .flatMap((completion) => (completion.output as { claims?: Claim[] }).claims ?? [])
    .map((claim) => [claim.url, claim.quote] as const),
);
export const fixtureFetch: typeof globalThis.fetch = (input) => {
  const quote = fixtureQuotes.get(String(input));
  return Promise.resolve(quote === undefined ? new Response("not found", { status: 404 }) : new Response(`<p>${quote}</p>`));
};

/** The replay client, plus a log of the prompts it was asked, so a test can read what each role received. */
export function recordingClient(completions: RecordedCompletion[]) {
  const replay = new ReplayModelClient(completions);
  const requests: CompleteRequest<unknown>[] = [];
  const client = {
    events: replay.events,
    complete(request: CompleteRequest<unknown>) {
      requests.push(request);
      return replay.complete(request as CompleteRequest<never> & { schema?: undefined });
    },
  } as ModelClient;
  return { client, requests };
}

let dir: string;
/** A run store in a temporary directory, fresh for every test of the file that imports this module. */
export let store: RunStore;
export const useDefaults = (intake: Intake) => Promise.resolve(intake.questions.map((q) => q.default));
export const runDeps = (client: ModelClient, clarify: (intake: Intake) => Promise<string[]> = useDefaults) => ({
  client,
  store,
  signal: new AbortController().signal,
  confirm: async (intake: Intake) => ({ answers: await clarify(intake), tree: intake.tree, tier: intake.tier }),
  decide: () => Promise.resolve("write_up" as const),
  fetch: fixtureFetch,
});

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "theoria-engine-"));
  store = new RunStore(path.join(dir, "runs.sqlite"));
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});
