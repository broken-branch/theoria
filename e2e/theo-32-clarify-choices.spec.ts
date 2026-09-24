import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { RunStore } from "../packages/core/src/index.ts";
import { serve } from "../packages/gui/src/serve.ts";
import { open } from "./open.ts";
import { ReplayModelClient, readRecordedCompletions } from "../packages/providers/src/index.ts";

const FIXTURES = path.resolve(import.meta.dirname, "../fixtures");

test("a clicked choice and an 'Other' answer become the plan's answers", async ({ page }) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "theoria-e2e-"));
  const store = new RunStore(path.join(dir, "runs.sqlite"));
  const round = readRecordedCompletions(path.join(FIXTURES, "m1-research/quick-round.json"));
  const client = new ReplayModelClient([
    ...readRecordedCompletions(path.join(FIXTURES, "m1-intake.json")),
    ...readRecordedCompletions(path.join(FIXTURES, "m1-scope.json")),
    ...round,
    ...readRecordedCompletions(path.join(FIXTURES, "m1-write.json")),
  ]);
  const gui = await serve({ port: 0, store, client, fetch: () => Promise.resolve(new Response("[]")) });

  try {
    await open(page, gui);
    await page.getByLabel("Brief").fill("Should a small team adopt pnpm workspaces?");
    await page.getByRole("button", { name: "Continue" }).click();

    const questions = page.locator("#questions .question");
    await expect(questions.first().getByLabel("two to five (default)")).toBeChecked();
    await expect(questions.nth(1).locator(".other-answer")).toBeHidden();
    await questions.first().getByLabel("six or more").check();
    await questions.nth(1).getByLabel("Other").check();
    await questions.nth(1).locator(".other-answer").fill("only sharp, in one package");
    await page.getByRole("button", { name: "Review plan" }).click();
    await page.locator('input[name="tier"][value="quick"]').check();
    await page.getByRole("button", { name: "Run", exact: true }).click();

    await expect.poll(() => store.listRuns()[0]?.plan?.answers).toEqual([
      { question: "How many packages will the monorepo hold in its first year?", answer: "six or more", default_taken: false },
      { question: "Does any package need native (compiled) dependencies?", answer: "only sharp, in one package", default_taken: false },
    ]);
  } finally {
    await gui.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
