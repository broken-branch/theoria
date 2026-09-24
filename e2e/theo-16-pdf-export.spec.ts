import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { RunStore } from "../packages/core/src/index.ts";
import { serve } from "../packages/gui/src/serve.ts";
import { open } from "./open.ts";
import { ReplayModelClient, readRecordedCompletions } from "../packages/providers/src/index.ts";

const FIXTURES = path.resolve(import.meta.dirname, "../fixtures");
const recorded = (...names: string[]) => names.flatMap((name) => readRecordedCompletions(path.join(FIXTURES, `${name}.json`)));

test("Save to file with PDF chosen writes a PDF of the reviewed report", async ({ page }) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "theoria-pdf-e2e-"));
  const store = new RunStore(path.join(dir, "runs.sqlite"));
  const client = new ReplayModelClient([
    ...recorded("m1-intake", "m1-scope"),
    ...recorded("m1-research/quick-round"),
    ...recorded("m1-write"),
  ]);
  const gui = await serve({
    port: 0,
    store,
    client,
    fetch: () => Promise.resolve(new Response("reachable page, but its cited quote is absent")),
  });
  const output = path.join(dir, "report.pdf");

  try {
    await open(page, gui);
    await page.getByLabel("Brief").fill("Should a small team adopt pnpm workspaces?");
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("button", { name: "Use defaults" }).click();
    await page.getByRole("button", { name: "Run", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Research complete" })).toBeVisible();

    await page.getByRole("button", { name: "Export", exact: true }).click();
    await page.getByLabel("Path").fill(output);
    await page.getByRole("radio", { name: "PDF" }).check();
    await page.getByRole("button", { name: "Export", exact: true }).click();
    await expect(page.getByRole("status")).toContainText("report.pdf");

    expect(readFileSync(output).subarray(0, 4).toString("latin1")).toBe("%PDF");
  } finally {
    await gui.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
