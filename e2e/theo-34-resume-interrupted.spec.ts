import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { RunStore, type Intake, type Scope } from "../packages/core/src/index.ts";
import { serve } from "../packages/gui/src/serve.ts";
import { open } from "./open.ts";
import { ReplayModelClient, readRecordedCompletions } from "../packages/providers/src/index.ts";

const FIXTURES = path.resolve(import.meta.dirname, "../fixtures");
const recorded = (...names: string[]) => names.flatMap((name) => readRecordedCompletions(path.join(FIXTURES, `${name}.json`)));

test("an interrupted run is listed on New run, and Resume finishes it from its scope", async ({ page }) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "theoria-e2e-"));
  const store = new RunStore(path.join(dir, "runs.sqlite"));
  // A process died after SCOPE: the row holds the plan and the scope and is still `running`.
  const intake = recorded("m1-intake")[0]?.output as Intake;
  const scope = recorded("m1-scope")[0]?.output as Scope;
  const orphan = store.createRun({ brief: "Should a small team adopt pnpm workspaces?\n\nSecond paragraph of the brief.", mode: "research", tier: "quick" });
  store.setPlan(orphan.id, "quick", {
    answers: intake.questions.map((question) => ({ question: question.question, answer: question.default, default_taken: true })),
    tree: intake.tree,
  });
  store.setScope(orphan.id, scope);
  const parked = store.createRun({ brief: "A brief parked at Clarify", mode: "research", tier: "standard" });

  const client = new ReplayModelClient([...recorded("m1-research/quick-round"), ...recorded("m1-write")]);
  const gui = await serve({ port: 0, store, client, fetch: () => Promise.resolve(new Response("[]")) });

  try {
    await open(page, gui);
    const listed = page.getByRole("list", { name: "Interrupted runs" }).getByRole("listitem");
    await expect(listed).toHaveCount(2);
    const parkedItem = listed.filter({ hasText: "Interrupted: A brief parked at Clarify," });
    const orphanItem = listed.filter({ hasText: "Interrupted: Should a small team adopt pnpm workspaces?," });
    await expect(orphanItem).toBeVisible();
    await expect(orphanItem).not.toContainText("Second paragraph");

    await parkedItem.getByRole("button", { name: "Discard" }).click();
    await expect(listed).toHaveCount(1);
    expect(store.getRun(parked.id)?.status).toBe("failed");

    await orphanItem.getByRole("button", { name: "Resume" }).click();
    await expect(page).toHaveURL(new RegExp(`run=${orphan.id}`));
    // Quick writes up its open questions directly after its single round.
    await expect(page.getByRole("heading", { name: "Research complete" })).toBeVisible();
    expect(store.getRun(orphan.id)?.status).toBe("done");

    await open(page, gui);
    await expect(page.getByRole("list", { name: "Interrupted runs" })).toBeHidden();
  } finally {
    await gui.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
