import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { RunStore } from "../packages/core/src/index.ts";
import { serve } from "../packages/gui/src/serve.ts";
import { open } from "./open.ts";
import { ReplayModelClient, readRecordedCompletions } from "../packages/providers/src/index.ts";

const FIXTURES = path.resolve(import.meta.dirname, "../fixtures");

// Restoring the dark main::before rule moves this card below 60px and turns the test red.
test("Night desk starts the first card within 60px of the viewport top", async ({ page }) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "theoria-dark-top-e2e-"));
  const store = new RunStore(path.join(dir, "runs.sqlite"));
  const client = new ReplayModelClient(readRecordedCompletions(path.join(FIXTURES, "m1-intake.json")));
  const gui = await serve({ port: 0, store, client });

  try {
    await page.addInitScript(() => localStorage.setItem("theme", "dark"));
    await open(page, gui);
    await page.getByLabel("Brief").fill("Should a small team adopt pnpm workspaces?");
    await page.getByRole("button", { name: "Continue" }).click();

    await expect(page.locator("#clarify-screen")).toBeVisible();
    const card = await page.locator("#clarify-screen").boundingBox();
    expect(card?.y).toBeLessThanOrEqual(60);
  } finally {
    await gui.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// Changing the light header height from 80px turns these unchanged-layout measurements red.
test("Clearspace keeps its 80px topbar and existing card offset", async ({ page }) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "theoria-light-top-e2e-"));
  const store = new RunStore(path.join(dir, "runs.sqlite"));
  const client = new ReplayModelClient(readRecordedCompletions(path.join(FIXTURES, "m1-intake.json")));
  const gui = await serve({ port: 0, store, client });

  try {
    await page.addInitScript(() => localStorage.setItem("theme", "light"));
    await open(page, gui);
    await page.getByLabel("Brief").fill("Should a small team adopt pnpm workspaces?");
    await page.getByRole("button", { name: "Continue" }).click();

    await expect(page.locator("#clarify-screen")).toBeVisible();
    const header = await page.locator("header").boundingBox();
    const card = await page.locator("#clarify-screen").boundingBox();
    expect(header).toMatchObject({ y: 0, height: 80 });
    expect(card).toMatchObject({ y: 158 });
  } finally {
    await gui.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
