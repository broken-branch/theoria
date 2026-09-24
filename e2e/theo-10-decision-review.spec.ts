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

test("a Quick replay writes up without a fork and reaches Review with a flagged badge", async ({ page }) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "theoria-e2e-"));
  const store = new RunStore(path.join(dir, "runs.sqlite"));
  // Hand-derived from fixtures/m1-research: Quick uses its first lead and researcher, leaving three questions open.
  const round = recorded("m1-research/quick-round");
  const client = new ReplayModelClient([
    ...recorded("m1-intake", "m1-scope"),
    ...round,
    ...recorded("m1-write"),
  ]);
  const gui = await serve({
    port: 0,
    store,
    client,
    fetch: () => Promise.resolve(new Response("reachable page, but its cited quote is absent")),
  });

  try {
    await open(page, gui);
    await page.getByLabel("Brief").fill("Should a small team adopt pnpm workspaces?");
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("button", { name: "Use defaults" }).click();
    await page.getByRole("button", { name: "Run", exact: true }).click();

    await expect(page.getByRole("heading", { name: "Research complete" })).toBeVisible();
    await expect(page.locator("#report-body")).toContainText("Research report");
    await expect(page.locator("#review-claims .badge", { hasText: "quote-missing" })).toHaveCount(3);
    await expect(page.locator("#review-run")).toContainText("rounds");
  } finally {
    await gui.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
