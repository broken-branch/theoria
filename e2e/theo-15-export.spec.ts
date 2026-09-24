import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { RunStore, TheoriaResearchBundleSchema } from "../packages/core/src/index.ts";
import { serve } from "../packages/gui/src/serve.ts";
import { open } from "./open.ts";
import { ReplayModelClient, readRecordedCompletions } from "../packages/providers/src/index.ts";

const FIXTURES = path.resolve(import.meta.dirname, "../fixtures");
const recorded = (...names: string[]) => names.flatMap((name) => readRecordedCompletions(path.join(FIXTURES, `${name}.json`)));

test("a reviewed replay excludes one claim and saves another claim's note in the AI bundle", async ({ page }) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "theoria-export-e2e-"));
  const store = new RunStore(path.join(dir, "runs.sqlite"));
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
  const output = path.join(dir, "saved-research.json");

  try {
    await open(page, gui);
    await page.getByLabel("Brief").fill("Should a small team adopt pnpm workspaces?");
    await page.getByRole("radio", { name: "AI", exact: true }).check();
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("button", { name: "Use defaults" }).click();
    await page.getByRole("button", { name: "Run", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Research complete" })).toBeVisible();

    await page.getByLabel("Exclude from export").first().check();
    await page.getByLabel("Note").nth(1).fill("Carry this note — word for word.");
    await page.getByRole("button", { name: "Export", exact: true }).click();
    await page.getByLabel("Path").fill(output);
    await page.getByRole("button", { name: "Export", exact: true }).click();
    await expect(page.getByRole("status")).toContainText("saved-research.json");
    await expect(page.getByRole("status")).toContainText("saved-research.llms.md");

    const bundle = TheoriaResearchBundleSchema.parse(JSON.parse(readFileSync(output, "utf8")));
    expect(bundle.claims).toHaveLength(2);
    expect(bundle.claims.some((claim) => claim.note === "Carry this note — word for word.")).toBe(true);
    expect(bundle.claims.some((claim) => claim.id === "c1")).toBe(false);
  } finally {
    await gui.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
