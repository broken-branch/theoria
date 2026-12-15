import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { RunStore, type Claim, type RecordedCompletion } from "../packages/core/src/index.ts";
import { serve } from "../packages/gui/src/serve.ts";
import { open } from "./open.ts";
import { ReplayModelClient, readRecordedCompletions, type ModelClient } from "../packages/providers/src/index.ts";

const FIXTURES = path.resolve(import.meta.dirname, "../fixtures");
const recorded = (...names: string[]) => names.flatMap((name) => readRecordedCompletions(path.join(FIXTURES, `${name}.json`)));

test("Run until finished confirms, Back restores, and Yes shows no limit; answering on the first click makes this fail", async ({ page }) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "theoria-unbounded-e2e-"));
  const store = new RunStore(path.join(dir, "runs.sqlite"));
  const [lead, researcher] = recorded("m1-research/quick-round") as [RecordedCompletion, RecordedCompletion];
  const openLead = { ...lead, output: { assignments: [{ focus: "Keep investigating.", sub_questions: [4] }], contradicted: [] } };
  const [baseClaim] = (researcher.output as { claims: Claim[] }).claims;
  if (!baseClaim) throw new Error("fixture has no claim");
  const openResearcher = (round: number): RecordedCompletion => ({
    ...researcher,
    output: { claims: [{
      ...baseClaim,
      text: `Non-load-bearing context from round ${round}.`,
      url: `http://127.0.0.1:9/context/${round}`,
      sub_question: 4,
      load_bearing: false,
      primary: false,
    }] },
  });
  const replay = new ReplayModelClient([
    ...recorded("m1-intake", "m1-scope"),
    openLead,
    openResearcher(1),
    openLead,
    openResearcher(2),
    ...recorded("m1-write"),
  ]);
  let releaseSecondLead = () => {};
  const secondLeadHeld = new Promise<void>((resolve) => { releaseSecondLead = resolve; });
  let leadCalls = 0;
  const client = {
    events: replay.events,
    complete: async (request: Parameters<ModelClient["complete"]>[0]) => {
      if (request.role === "lead" && ++leadCalls === 2) await secondLeadHeld;
      return replay.complete(request as never);
    },
  } as ModelClient;
  const gui = await serve({ port: 0, store, client, fetch: () => Promise.resolve(new Response("not found", { status: 404 })) });

  try {
    await open(page, gui);
    await page.getByLabel("Brief").fill("Should a small team adopt pnpm workspaces?");
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("button", { name: "Use defaults" }).click();
    await page.locator('input[name="tier"][value="standard"]').check();
    await page.getByRole("button", { name: "Run", exact: true }).click();

    await expect(page.getByRole("heading", { name: /round limit was reached/ })).toBeVisible();
    await page.getByRole("button", { name: /Run until finished/ }).click();
    await expect(page.getByRole("heading", { name: "Are you sure? This removes the token and tool-call limits, but the run still stops at 12 rounds, when the questions are answered, when a round finds almost nothing new, or when you press Stop. Each round is about ~12,000 tokens." })).toBeVisible();
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(page.getByRole("button", { name: /Write up with gaps/ })).toBeVisible();
    await page.getByRole("button", { name: /Run until finished/ }).click();
    await page.getByRole("button", { name: "Yes, run until finished", exact: true }).click();

    await expect(page.locator("#events-screen")).toBeVisible();
    await expect(page.locator("#tokens")).toHaveText("no limit");
    await expect(page.locator("#spend-bar")).toBeHidden();
    await page.getByRole("button", { name: "Stop and write up what we have" }).click();
    // The click returns before the server has the stop: release the lead only once the page shows it was taken.
    await expect(page.getByRole("button", { name: "Writing up after this round…" })).toBeDisabled();
    releaseSecondLead();
    await expect(page.getByRole("heading", { name: "Research complete" })).toBeVisible();
    expect(store.listRuns()[0]?.research).toMatchObject({ stopReason: "stopped", rounds: expect.any(Array) });
  } finally {
    releaseSecondLead();
    await gui.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
