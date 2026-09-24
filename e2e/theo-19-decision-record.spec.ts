import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { RunStore, type Claim } from "../packages/core/src/index.ts";
import { serve } from "../packages/gui/src/serve.ts";
import { open } from "./open.ts";
import { ReplayModelClient, readRecordedCompletions } from "../packages/providers/src/index.ts";

const FIXTURES = path.resolve(import.meta.dirname, "../fixtures");
const recorded = (...names: string[]) => names.flatMap((name) => readRecordedCompletions(path.join(FIXTURES, `${name}.json`)));

test("a Quick decision keeps reweighted criteria in its record but omits the matrix from its short report", async ({ page }) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "theoria-decision-e2e-"));
  const store = new RunStore(path.join(dir, "runs.sqlite"));
  // Hand-derived from fixtures/m1-research: the quick round is the first lead and researcher; every cited page serves its quote.
  const round = recorded("m1-research/quick-round");
  const quotes = new Map((round[1]!.output as { claims: Claim[] }).claims.map((claim) => [claim.url, claim.quote]));
  const client = new ReplayModelClient([...recorded("m4-decision/intake", "m1-scope"), ...round, ...recorded("m4-decision/write")]);
  const gui = await serve({
    port: 0,
    store,
    client,
    fetch: (input) => Promise.resolve(new Response(`<p>${quotes.get(String(input)) ?? "no such page"}</p>`, { status: quotes.has(String(input)) ? 200 : 404 })),
  });

  try {
    await open(page, gui);
    await page.getByLabel("Brief").fill("Should a small team adopt pnpm workspaces?");
    await page.getByRole("radio", { name: "Decision" }).check();
    await page.getByRole("button", { name: "Continue" }).click();

    await expect(page.getByRole("heading", { name: "Decision criteria" })).toBeVisible();
    await page.getByLabel("Dependency safety weight").fill("0.8");
    await page.getByRole("button", { name: "Use defaults" }).click();
    await page.getByRole("button", { name: "Run", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Decision complete" })).toBeVisible();
    const report = page.locator("#report-body");
    await expect(report.getByRole("heading", { name: "What would change the answer" })).toBeVisible();
    await expect(report.getByRole("heading", { name: "Recommendation" })).toBeVisible();
    await expect(report.locator("table")).toHaveCount(0);
    await expect(page.locator("#review-claims .badge", { hasText: "verified" })).toHaveCount(3);
    expect(store.listRuns()[0]?.decision?.criteria).toEqual([
      { name: "Dependency safety", weight: 0.8 },
      { name: "Onboarding time", weight: 0.3 },
      { name: "Tooling compatibility", weight: 0.2 },
    ]);
  } finally {
    await gui.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
