import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { RunStore } from "../packages/core/src/index.ts";
import { serve } from "../packages/gui/src/serve.ts";
import { open } from "./open.ts";
import { ReplayModelClient, readRecordedCompletions } from "../packages/providers/src/index.ts";

const FIXTURES = path.resolve(import.meta.dirname, "../fixtures");

test("brief through confirmed plan starts the replay run and streams its first event", async ({ page }) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "theoria-e2e-"));
  const store = new RunStore(path.join(dir, "runs.sqlite"));
  const round = readRecordedCompletions(path.join(FIXTURES, "m1-research/quick-round.json"));
  const client = new ReplayModelClient([
    ...readRecordedCompletions(path.join(FIXTURES, "m1-intake.json")),
    ...readRecordedCompletions(path.join(FIXTURES, "m1-scope.json")),
    ...round,
    ...readRecordedCompletions(path.join(FIXTURES, "m1-write.json")),
  ]);
  const fixturePage = JSON.stringify(round.map((completion) => completion.output));
  const gui = await serve({
    port: 0,
    store,
    client,
    fetch: () => Promise.resolve(new Response(fixturePage)),
  });

  try {
    await open(page, gui);
    await page.getByLabel("Brief").fill("Should a small team adopt pnpm workspaces?");
    await page.locator("#new-form").getByLabel("AI", { exact: true }).check();
    await page.getByRole("button", { name: "Continue" }).click();

    await expect(page.getByText("A few details before planning")).toBeVisible();
    await expect(page.getByText("two to five (default)", { exact: false })).toBeVisible();
    await page.getByRole("button", { name: "Use defaults" }).click();

    await expect(page.getByText("Confirm the research plan")).toBeVisible();
    const firstQuestion = page.locator("#tree input").first();
    await firstQuestion.fill("Which dependency mistakes does pnpm prevent?");
    await page.locator('input[name="tier"][value="standard"]').check();
    await page.getByRole("button", { name: "Run", exact: true }).click();

    await expect(page.locator("#events-screen")).toBeVisible();
    await page.reload();
    await expect(page.locator("#events-screen")).toBeVisible();
    await expect(page.locator("#events")).toContainText('"type":"call.started"');
    await expect.poll(() => store.listRuns()[0]?.plan?.tree[0]).toBe("Which dependency mistakes does pnpm prevent?");
    expect(store.listRuns()[0]).toMatchObject({ audience: "ai", tier: "standard" });
  } finally {
    await gui.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
