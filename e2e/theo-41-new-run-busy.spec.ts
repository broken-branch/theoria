import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { RunStore } from "../packages/core/src/index.ts";
import { serve } from "../packages/gui/src/serve.ts";
import { open } from "./open.ts";
import { ReplayModelClient } from "../packages/providers/src/index.ts";

test("Continue stays busy while intake is running, then Clarify appears", async ({ page }) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "theoria-busy-e2e-"));
  const store = new RunStore(path.join(dir, "runs.sqlite"));
  const gui = await serve({ port: 0, store, client: new ReplayModelClient([]) });
  let releaseIntake!: () => void;
  const intakeHeld = new Promise<void>((resolve) => { releaseIntake = resolve; });

  try {
    await page.route("**/api/runs", async (route) => {
      await intakeHeld;
      await route.fulfill({
        status: 201,
        contentType: "application/json",
        body: JSON.stringify({
          id: "held-intake",
          proposal: {
            questions: [{ question: "What matters most?", choices: ["Speed", "Depth"], default: "Speed" }],
            tree: ["Which approach best fits?"],
            tier: "quick",
          },
          tiers: { quick: { calls: 7, time: "about 6 minutes" } },
        }),
      });
    });
    await open(page, gui);
    await page.getByLabel("Brief").fill("Compare two approaches.");
    const form = page.locator("#new-form");
    const button = form.getByRole("button", { name: "Continue" });
    await button.click();

    await expect(form).toHaveAttribute("aria-busy", "true");
    await expect(form.getByRole("button", { name: "Working…" })).toBeDisabled();
    await expect(form.getByText("Reading your brief and working out the questions worth asking — usually under a minute.")).toBeVisible();

    releaseIntake();
    await expect(page.locator("#clarify-screen")).toBeVisible();
    await expect(form.locator('button[type="submit"]')).toBeEnabled();
    await expect(form).not.toHaveAttribute("aria-busy", "true");
  } finally {
    await gui.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
