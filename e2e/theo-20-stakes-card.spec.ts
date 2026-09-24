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

test("a high-stakes Quick decision replay puts the top two options to the user and the record carries the pick as the user's", async ({ page }) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "theoria-stakes-e2e-"));
  const store = new RunStore(path.join(dir, "runs.sqlite"));
  // Hand-derived from fixtures/m1-research: the quick round is the first lead and researcher; every cited page serves its quote.
  // The writer's 0.62 drops to 0.52 without a critic on Quick, which is what lets the stakes card fire.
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
    await expect(page.getByLabel(/High stakes/)).toBeHidden();
    await page.getByRole("radio", { name: "Decision" }).check();
    await page.getByLabel(/High stakes/).check();
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("button", { name: "Use defaults" }).click();
    await page.getByRole("button", { name: "Run", exact: true }).click();

    await expect(page.getByRole("heading", { name: /Confidence in "Adopt pnpm workspaces" is 0.52, under 0.6, and the stakes are high/ })).toBeVisible();
    await expect(page.getByRole("dialog")).toContainText("What would change the answer: A verified report that a tool the team relies on breaks");
    await page.getByRole("button", { name: /^Do nothing/ }).click();

    await expect(page.getByRole("heading", { name: "Decision complete" })).toBeVisible();
    const report = page.locator("#report-body");
    await expect(report.getByRole("heading", { name: "Recommendation" })).toBeVisible();
    await expect(report).toContainText("Do nothing — confidence 0.52 (lowered by 0.1: the critic is skipped at tier quick) — the user's pick at the stakes card; the writer recommended Adopt pnpm workspaces");
    expect(store.listRuns()[0]).toMatchObject({ stakes: "high", decision: { recommendation: "Do nothing", writer_recommendation: "Adopt pnpm workspaces" } });
  } finally {
    await gui.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
