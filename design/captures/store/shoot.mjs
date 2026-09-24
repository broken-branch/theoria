/* global process, URL, Response, localStorage, document */
// Capture the finished decision Review screen from recorded model responses.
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
const BRIEF = "Should a small team adopt pnpm workspaces?";
const round = recorded("m1-research/quick-round");
const quotes = new Map(round[1].output.claims.map((claim) => [claim.url, claim.quote]));

const browser = await chromium.launch();
try {
  for (const theme of ["light", "dark"]) {
    const dir = mkdtempSync(path.join(os.tmpdir(), "theoria-store-"));
    const store = new RunStore(path.join(dir, "runs.sqlite"));
    const gui = await serve({
      port: 0,
      store,
      client: new ReplayModelClient([...recorded("m4-decision/intake", "m1-scope"), ...round, ...recorded("m4-decision/write")]),
      fetch: (input) => Promise.resolve(new Response(`<p>${quotes.get(String(input)) ?? "no such page"}</p>`, { status: quotes.has(String(input)) ? 200 : 404 })),
    });
    try {
      const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2 });
      try {
        await context.addInitScript((value) => localStorage.setItem("theme", value), theme);
        const page = await context.newPage();
        await page.goto(gui.openUrl());
        await page.getByLabel("Brief").fill(BRIEF);
        await page.getByRole("radio", { name: "Decision" }).check();
        await page.getByRole("button", { name: "Continue" }).click();
        await page.getByRole("button", { name: "Use defaults" }).click();
        await page.getByRole("button", { name: "Run", exact: true }).click();
        await page.getByRole("heading", { name: "Decision complete" }).waitFor();
        await page.evaluate(() => document.fonts.ready);
        const review = await page.locator("#review-screen").evaluate((element) => ({
          recommendation: element.querySelector("#report-body")?.textContent?.includes("Adopt pnpm workspaces"),
          rationale: element.querySelector("#report-body")?.textContent?.includes("pnpm's strict layout stops"),
          verified: [...element.querySelectorAll("#review-claims .badge")].filter((badge) => badge.textContent === "verified").length,
          bounds: Object.fromEntries(["#review-title", "#report-body", "#review-claims li", "#review-sources li"].map((selector) => {
            const box = element.querySelector(selector)?.getBoundingClientRect();
            return [selector, box ? { top: Math.round(box.top), bottom: Math.round(box.bottom) } : null];
          })),
        }));
        if (!review.recommendation || !review.rationale || review.verified !== 3) throw new Error(`Incomplete decision Review: ${JSON.stringify(review)}`);
        if (!review.bounds["#review-title"] || !review.bounds["#report-body"] || !review.bounds["#review-sources li"] ||
            review.bounds["#report-body"].bottom >= 1000 || review.bounds["#review-sources li"].bottom >= 1000) {
          throw new Error(`Decision or citation below the fold: ${JSON.stringify(review.bounds)}`);
        }
        const file = fileURLToPath(new URL(`./store-${theme}.png`, import.meta.url));
        await page.screenshot({ path: file, animations: "disabled" });
        process.stdout.write(`${file}\n`);
      } finally {
        await context.close();
      }
    } finally {
      await gui.close();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }
} finally {
  await browser.close();
}
