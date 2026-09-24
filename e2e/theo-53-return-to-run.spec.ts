import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { RunStore } from "../packages/core/src/index.ts";
import { serve } from "../packages/gui/src/serve.ts";
import { open } from "./open.ts";
import { ReplayModelClient, readRecordedCompletions } from "../packages/providers/src/index.ts";

const FIXTURES = path.resolve(import.meta.dirname, "../fixtures");
const recorded = (...names: string[]) => names.flatMap((name) => readRecordedCompletions(path.join(FIXTURES, `${name}.json`)));

test("a run reloaded at Plan shows the plan and confirms it", async ({ page }) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "theoria-return-e2e-"));
  const store = new RunStore(path.join(dir, "runs.sqlite"));
  const round = recorded("m1-research/quick-round");
  const client = new ReplayModelClient([...recorded("m1-intake", "m1-scope"), ...round, ...recorded("m1-write")]);
  const gui = await serve({ port: 0, store, client, fetch: () => Promise.resolve(new Response(JSON.stringify(round.map((completion) => completion.output)))) });

  try {
    await open(page, gui);
    await page.getByLabel("Brief").fill("Should a small team adopt pnpm workspaces?");
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("button", { name: "Use defaults" }).click();
    await expect(page.getByText("Confirm the research plan")).toBeVisible();

    const runId = new URL(page.url()).searchParams.get("run");
    expect(runId).toBeTruthy();
    await page.reload();

    await expect(page.getByText("Confirm the research plan")).toBeVisible();
    await page.getByRole("button", { name: "Run", exact: true }).click();
    await expect.poll(() => store.getRun(runId!)?.plan?.tree.length).toBe(3);
    await expect(page.locator("#plan-screen")).toBeHidden();
  } finally {
    await gui.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("brief query text prefills the New run box without submitting", async ({ page }) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "theoria-prefill-e2e-"));
  const store = new RunStore(path.join(dir, "runs.sqlite"));
  const gui = await serve({ port: 0, store, client: new ReplayModelClient([]) });
  const brief = "Compare local-first research tools & their tradeoffs";

  try {
    await open(page, gui, { brief });

    await expect(page.getByLabel("Brief")).toHaveValue(brief);
    await expect(page.locator("#new-screen")).toBeVisible();
    expect(store.listRuns()).toHaveLength(0);
  } finally {
    await gui.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
