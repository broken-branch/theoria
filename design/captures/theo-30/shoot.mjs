/* global process, URL, Response, document, localStorage */
// Captures the built New run and Review screens on the replay fixtures, 1440×900, in both themes:
//   node design/captures/theo-30/shoot.mjs
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { RunStore } from "../../../packages/core/src/index.ts";
import { serve } from "../../../packages/gui/src/serve.ts";
import { ReplayModelClient, readRecordedCompletions } from "../../../packages/providers/src/index.ts";

const FIXTURES = fileURLToPath(new URL("../../../fixtures/", import.meta.url));
const recorded = (...names) => names.flatMap((name) => readRecordedCompletions(path.join(FIXTURES, `${name}.json`)));
const BRIEF = "Should a small team adopt pnpm workspaces?\n\nWe’re a TypeScript team with two to five packages. Explore dependency safety, workspace linking, and tooling friction.";

const browser = await chromium.launch();
for (const theme of ["light", "dark"]) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "theoria-capture-"));
  const store = new RunStore(path.join(dir, "runs.sqlite"));
  const round = recorded("m1-research/round-1");
  const gui = await serve({
    port: 0,
    store,
    client: new ReplayModelClient([...recorded("m1-intake", "m1-scope"), ...round.slice(0, 2), ...recorded("m1-write")]),
    fetch: () => Promise.resolve(new Response("reachable page, but its cited quote is absent")),
  });
  const shot = async (page, screen) => {
    const file = fileURLToPath(new URL(`./${theme}-${screen}.png`, import.meta.url));
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: file, animations: "disabled" });
    process.stdout.write(`${file}\n`);
  };
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
    await context.addInitScript((value) => localStorage.setItem("theme", value), theme);
    const page = await context.newPage();
    await page.goto(gui.url);
    await page.getByLabel("Brief").fill(BRIEF);
    await shot(page, "new-run");
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("button", { name: "Use defaults" }).click();
    await page.getByRole("button", { name: "Run", exact: true }).click();
    await page.getByRole("button", { name: /Write up with gaps/ }).click();
    await page.getByRole("heading", { name: "Research complete" }).waitFor();
    await shot(page, "review");
    await context.close();
  } finally {
    await gui.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
await browser.close();
