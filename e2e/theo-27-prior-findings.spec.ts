import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { RunStore } from "../packages/core/src/index.ts";
import { serve } from "../packages/gui/src/serve.ts";
import { open } from "./open.ts";
import { ReplayModelClient } from "../packages/providers/src/index.ts";

test("a done run's Running row says how many of its claims were known from an earlier run", async ({ page }) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "theoria-e2e-"));
  const store = new RunStore(path.join(dir, "runs.sqlite"));
  const run = store.createRun({ brief: "brief", mode: "research", tier: "quick" });
  store.setScope(run.id, { northStar: "Answer the brief", subQuestions: [{ question: "What is supported?", sufficiency: "One primary source" }] });
  store.setResearch(run.id, { stopReason: "rounds", rounds: [], openQuestions: [], contradicted: [] });
  store.setVerification(run.id, {
    verified: 1,
    flagged: 0,
    dropped: 0,
    elapsedMs: 1,
    claims: [{
      text: "The claim",
      url: "https://example.com/source",
      quote: "Supporting quote",
      confidence: 0.9,
      sub_question: 1,
      load_bearing: true,
      primary: true,
      verification: "verified",
      priorRun: "earlier-run",
    }],
    droppedClaims: [],
  });
  store.finishRun(run.id, { status: "done", report: "# Report" });
  const gui = await serve({ port: 0, store, client: new ReplayModelClient([]) });

  try {
    await open(page, gui, { run: run.id });
    await expect(page.locator("#question-progress li")).toContainText("1 claim · 1 known from run earlier-run");
  } finally {
    await gui.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
