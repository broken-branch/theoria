import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { RunStore } from "../packages/core/src/index.ts";
import { serve } from "../packages/gui/src/serve.ts";
import { open } from "./open.ts";
import { ReplayModelClient, readRecordedCompletions, type CompleteRequest, type ModelClient } from "../packages/providers/src/index.ts";

const FIXTURES = path.resolve(import.meta.dirname, "../fixtures");
const recorded = (...names: string[]) => names.flatMap((name) => readRecordedCompletions(path.join(FIXTURES, `${name}.json`)));

async function withHeldRunning(page: Page, assertRunning: () => Promise<void>) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "theoria-running-alive-e2e-"));
  const store = new RunStore(path.join(dir, "runs.sqlite"));
  const replay = new ReplayModelClient(recorded("m1-intake", "m1-scope", "m1-research/quick-round", "m1-write"));
  let releaseResearcher = () => {};
  const held = new Promise<void>((resolve) => { releaseResearcher = resolve; });
  replay.events.on("event", (event) => {
    if (event.type === "call.tool") {
      event.detail = event.tool === "WebSearch" ? "pnpm workspace safety" : "https://docs.example.test/research/source";
    }
  });
  const client = {
    events: replay.events,
    async complete(request: CompleteRequest<unknown>) {
      const result = await replay.complete(request as CompleteRequest<never> & { schema?: undefined });
      if (request.role === "researcher") await held;
      return result;
    },
  } as ModelClient;
  const fixturePage = JSON.stringify(recorded("m1-research/quick-round").map((completion) => completion.output));
  const gui = await serve({ port: 0, store, client, fetch: () => Promise.resolve(new Response(fixturePage)) });

  try {
    await open(page, gui);
    await page.getByLabel("Brief").fill("Should a small team adopt pnpm workspaces?");
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("button", { name: "Use defaults" }).click();
    await page.locator('input[name="tier"][value="quick"]').check();
    await page.getByRole("button", { name: "Run", exact: true }).click();

    await assertRunning();
  } finally {
    releaseResearcher();
    await gui.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

test("seconds advance without a new event; removing the one-second Running timer turns this red", async ({ page }) => {
  await withHeldRunning(page, async () => {
    await expect(page.locator("#run-now")).toContainText("Now:");
    const seconds = async () => Number(/(\d+)s$/.exec(await page.locator("#cost").innerText())?.[1]);
    const first = await seconds();
    await expect.poll(seconds).toBeGreaterThan(first);
  });
});

test("Now names detail from a replayed call.tool; ignoring call.tool detail in renderActivity turns this red", async ({ page }) => {
  await withHeldRunning(page, async () => {
    await expect(page.locator("#run-now")).toHaveText("Now: Fetching: docs.example.test");
  });
});
