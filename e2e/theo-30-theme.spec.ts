import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { RunStore } from "../packages/core/src/index.ts";
import { serve } from "../packages/gui/src/serve.ts";
import { open } from "./open.ts";
import { ReplayModelClient, readRecordedCompletions } from "../packages/providers/src/index.ts";

const FIXTURES = path.resolve(import.meta.dirname, "../fixtures");
const recorded = (...names: string[]) => names.flatMap((name) => readRecordedCompletions(path.join(FIXTURES, `${name}.json`)));
const theme = (page: Page) => page.locator("html").getAttribute("data-theme");
// Clearspace paper and Night desk charcoal, from the tokens in packages/gui/src/style.css.
const LIGHT_BG = "rgb(247, 249, 252)";
const DARK_BG = "rgb(18, 23, 25)";

test.describe("theme toggle", () => {
  test.use({ colorScheme: "light" });

  test("the header toggle switches data-theme and the page background, and the choice survives a reload", async ({ page }) => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "theoria-theme-e2e-"));
    const store = new RunStore(path.join(dir, "runs.sqlite"));
    const gui = await serve({ port: 0, store, client: new ReplayModelClient([]) });
    try {
      await open(page, gui);
      expect(await theme(page)).toBe("light");
      await expect(page.locator("html")).toHaveCSS("background-color", LIGHT_BG);

      await page.getByRole("button", { name: "Dark", exact: true }).click();
      expect(await theme(page)).toBe("dark");
      await expect(page.locator("html")).toHaveCSS("background-color", DARK_BG);

      await page.reload();
      expect(await theme(page)).toBe("dark");
      await expect(page.locator("html")).toHaveCSS("background-color", DARK_BG);
      await page.getByRole("button", { name: "Light", exact: true }).click();
      expect(await theme(page)).toBe("light");
    } finally {
      await gui.close();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test.describe("system preference", () => {
  test.use({ colorScheme: "dark" });

  test("a first visit follows prefers-color-scheme", async ({ page }) => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "theoria-theme-e2e-"));
    const store = new RunStore(path.join(dir, "runs.sqlite"));
    const gui = await serve({ port: 0, store, client: new ReplayModelClient([]) });
    try {
      await open(page, gui);
      expect(await theme(page)).toBe("dark");
    } finally {
      await gui.close();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// The light run of this flow is e2e/theo-8-run.spec.ts; dark alone proves the parity 0022 asks for.
for (const mode of ["dark"] as const) {
  test(`brief → clarify → plan → Run in ${mode} stores the confirmed plan`, async ({ page }) => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "theoria-theme-e2e-"));
    const store = new RunStore(path.join(dir, "runs.sqlite"));
    const client = new ReplayModelClient([...recorded("m1-intake", "m1-scope"), ...recorded("m1-research/quick-round"), ...recorded("m1-write")]);
    const gui = await serve({ port: 0, store, client, fetch: () => Promise.resolve(new Response("")) });
    try {
      await page.addInitScript((value) => localStorage.setItem("theme", value), mode);
      await open(page, gui);
      expect(await theme(page)).toBe(mode);
      await page.getByLabel("Brief").fill("Should a small team adopt pnpm workspaces?");
      await page.getByRole("button", { name: "Continue" }).click();
      await page.getByRole("button", { name: "Use defaults" }).click();
      await page.locator("#tree input").first().fill("Which dependency mistakes does pnpm prevent?");
      await page.locator('input[name="tier"][value="standard"]').check();
      await page.getByRole("button", { name: "Run", exact: true }).click();

      await expect(page.locator("#events-screen")).toBeVisible();
      await expect.poll(() => store.listRuns()[0]?.plan?.tree[0]).toBe("Which dependency mistakes does pnpm prevent?");
      expect(store.listRuns()[0]).toMatchObject({ tier: "standard" });
    } finally {
      await gui.close();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
