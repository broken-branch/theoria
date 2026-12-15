import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { RunStore } from "../packages/core/src/index.ts";
import { serve } from "../packages/gui/src/serve.ts";
import { open } from "./open.ts";
import {
  ReplayModelClient,
  readRecordedCompletions,
  type CompleteRequest,
  type ModelClient,
} from "../packages/providers/src/index.ts";

const FIXTURES = path.resolve(import.meta.dirname, "../fixtures");
const recorded = (...names: string[]) => names.flatMap((name) => readRecordedCompletions(path.join(FIXTURES, `${name}.json`)));

test("screen 4 shows progress and drives pause, resume, and stop through to a report", async ({ page }) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "theoria-e2e-"));
  const store = new RunStore(path.join(dir, "runs.sqlite"));
  const replay = new ReplayModelClient(recorded(
    "m1-intake",
    "m1-scope",
    "m1-research/round-1",
    "m1-research/round-2",
    "m1-research/escalation",
    "m1-write",
  ));
  let releaseRoundOne!: () => void;
  let releaseRoundTwoLead!: () => void;
  const roundOneGate = new Promise<void>((resolve) => { releaseRoundOne = resolve; });
  const roundTwoGate = new Promise<void>((resolve) => { releaseRoundTwoLead = resolve; });
  let researchers = 0;
  let leads = 0;
  const client = {
    events: replay.events,
    async complete(request: CompleteRequest<unknown>) {
      const result = replay.complete(request as CompleteRequest<never> & { schema?: undefined });
      if (request.role === "researcher" && ++researchers === 1) await roundOneGate;
      if (request.role === "lead" && ++leads === 2) await roundTwoGate;
      return result;
    },
  } as ModelClient;
  const roundClaims = recorded("m1-research/round-1", "m1-research/round-2", "m1-research/escalation");
  const fixturePage = JSON.stringify(roundClaims.map((completion) => completion.output));
  const gui = await serve({ port: 0, store, client, fetch: () => Promise.resolve(new Response(fixturePage)) });

  try {
    await open(page, gui);
    await page.getByLabel("Brief").fill("Should a small team adopt pnpm workspaces?");
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("button", { name: "Use defaults" }).click();
    await page.locator('input[name="tier"][value="exhaustive"]').check();
    await page.getByRole("button", { name: "Run", exact: true }).click();

    await expect(page.getByRole("heading", { name: "Research round 1" })).toBeVisible();
    await page.getByRole("button", { name: "Pause", exact: true }).click();
    // The click returns once the browser has dispatched it, not once the server holds the pause: release the round
    // only after the page shows the server's answer, or round 1 can end before the pause arrives.
    await expect(page.getByRole("button", { name: "Resume", exact: true })).toBeVisible();
    releaseRoundOne();
    await expect(page.getByText("Round 1: 100% novel")).toBeVisible();
    await expect(page.getByText("Sufficient", { exact: true })).toHaveCount(2);
    await expect(page.locator("#spend-bar")).not.toHaveJSProperty("value", 0);
    expect(store.listCalls(store.listRuns()[0]?.id ?? "").filter((call) => call.role === "lead")).toHaveLength(1);

    await page.reload();
    await expect(page.getByRole("button", { name: "Resume", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Resume", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Research round 2" })).toBeVisible();
    await page.getByRole("button", { name: "Stop and write up what we have" }).click();
    // Same for stop: the lead is released only once the server has taken it, so the run cannot pass round 2's end first.
    await expect(page.getByRole("button", { name: "Writing up after this round…" })).toBeDisabled();
    releaseRoundTwoLead();

    await expect(page.getByRole("heading", { name: "Research complete" })).toBeVisible();
    await expect(page.locator("#report-body")).toContainText("Research report");
    await expect.poll(() => store.listRuns()[0]?.research?.stopReason).toBe("stopped");
  } finally {
    // A failed step above must not leave the run parked on a gate: close() waits for it, which turned any failure
    // here into a bare 30 s test timeout instead of the step that failed.
    releaseRoundOne();
    releaseRoundTwoLead();
    await gui.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
