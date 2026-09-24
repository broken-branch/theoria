import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { RunStore } from "../packages/core/src/index.ts";
import { serve } from "../packages/gui/src/serve.ts";
import { open } from "./open.ts";
import { ReplayModelClient, readRecordedCompletions } from "../packages/providers/src/index.ts";

test("Quick disables Add at three sub-questions; raising its cap turns this red", async ({ page }) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "theoria-quick-cap-"));
  const store = new RunStore(path.join(dir, "runs.sqlite"));
  const client = new ReplayModelClient(readRecordedCompletions(path.resolve(import.meta.dirname, "../fixtures/m1-intake.json")));
  const gui = await serve({ port: 0, store, client });
  try {
    await open(page, gui);
    await page.getByLabel("Brief").fill("Should a small team adopt pnpm workspaces?");
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("button", { name: "Use defaults" }).click();
    await expect(page.getByText("up to 3 sub-questions")).toBeVisible();
    await expect(page.getByRole("button", { name: "+ Add sub-question" })).toBeDisabled();
  } finally {
    await gui.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
