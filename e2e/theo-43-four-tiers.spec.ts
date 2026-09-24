import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { RunStore } from "../packages/core/src/index.ts";
import { serve } from "../packages/gui/src/serve.ts";
import { open } from "./open.ts";
import { ReplayModelClient, readRecordedCompletions } from "../packages/providers/src/index.ts";

const FIXTURES = path.resolve(import.meta.dirname, "../fixtures");

test("Plan lists four tiers in order with their estimates; removing any tier from TIERS makes this fail", async ({ page }) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "theoria-four-tiers-e2e-"));
  const store = new RunStore(path.join(dir, "runs.sqlite"));
  const client = new ReplayModelClient(readRecordedCompletions(path.join(FIXTURES, "m1-intake.json")));
  const gui = await serve({ port: 0, store, client });

  try {
    await open(page, gui);
    await page.getByLabel("Brief").fill("Answer a bounded research question.");
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("button", { name: "Use defaults" }).click();

    const tiers = page.locator("#tiers label");
    await expect(tiers).toHaveCount(4);
    await expect(tiers).toHaveText([
      " Quick5 model calls · about 4 minutes · up to 3 sub-questions",
      " Standard7 model calls · about 6 minutes · up to 8 sub-questions",
      " Deep13 model calls · about 8 minutes · up to 8 sub-questions",
      " Exhaustive18 model calls · about 11 minutes · up to 8 sub-questions",
    ]);
  } finally {
    await gui.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
