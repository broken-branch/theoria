import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { RunStore, TheoriaResearchBundleSchema } from "@theoria/core";
import { ReplayModelClient } from "@theoria/providers";
import { afterEach, describe, expect, it } from "vitest";
import { serve, type GuiServer } from "./serve.ts";

const dirs: string[] = [];
const servers: GuiServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
  dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});
function store(): RunStore {
  const dir = mkdtempSync(path.join(os.tmpdir(), "theoria-export-"));
  dirs.push(dir);
  return new RunStore(path.join(dir, "runs.sqlite"));
}
function apiUrl(server: GuiServer, pathname: string): URL {
  const url = new URL(server.url);
  url.pathname = pathname;
  return url;
}

describe("export routes", () => {
  it("rejects export until the run is done", async () => {
    const runStore = store();
    const run = runStore.createRun({ brief: "brief", mode: "research", audience: "human", tier: "quick" });
    const server = await serve({ port: 0, store: runStore, client: new ReplayModelClient([]) });
    servers.push(server);

    const response = await fetch(apiUrl(server, `/api/runs/${run.id}/export`), {
      method: "POST",
      body: JSON.stringify({ audience: "human", delivery: "copy", format: "markdown" }),
    });

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "run is not ready to export" });
    runStore.close();
  });

  const doneRun = (runStore: RunStore) => {
    const run = runStore.createRun({ brief: "brief", mode: "research", audience: "both", tier: "quick" });
    runStore.setPlan(run.id, "quick", { answers: [], tree: ["What is supported?"] });
    runStore.setScope(run.id, {
      northStar: "Answer the brief",
      subQuestions: [{ question: "What is supported?", sufficiency: "One primary source" }],
    });
    runStore.setResearch(run.id, { stopReason: "rounds", rounds: [], openQuestions: [], contradicted: [] });
    runStore.setVerification(run.id, {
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
      }],
      droppedClaims: [],
    });
    runStore.finishRun(run.id, { status: "done", report: "# Report\n\nEvidence." });
    return run.id;
  };

  it("Copy delivers one artifact per audience", async () => {
    const runStore = store();
    const runId = doneRun(runStore);
    const server = await serve({ port: 0, store: runStore, client: new ReplayModelClient([]) });
    servers.push(server);
    const copy = async (audience: "human" | "ai" | "both") => {
      const response = await fetch(apiUrl(server, `/api/runs/${runId}/export`), {
        method: "POST",
        body: JSON.stringify({ audience, delivery: "copy", format: "markdown" }),
      });
      expect(response.status).toBe(200);
      return (await response.json() as { copied: string }).copied;
    };

    expect(await copy("human")).toContain("# Report");
    const ai = await copy("ai");
    const both = await copy("both");
    TheoriaResearchBundleSchema.parse(JSON.parse(ai));
    expect(JSON.parse(both)).toEqual(JSON.parse(ai));
    runStore.close();
  });

  it("Save names the path it cannot write", async () => {
    const runStore = store();
    const runId = doneRun(runStore);
    const server = await serve({ port: 0, store: runStore, client: new ReplayModelClient([]) });
    servers.push(server);

    const blocking = path.join(dirs.at(-1)!, "runs.sqlite");
    const save = await fetch(apiUrl(server, `/api/runs/${runId}/export`), {
      method: "POST",
      body: JSON.stringify({ audience: "human", delivery: "save", format: "txt", path: path.join(blocking, "report") }),
    });
    expect(save.status).toBe(400);
    expect(await save.json()).toEqual({ error: `cannot write ${blocking}: EEXIST` });
    runStore.close();
  });

  it("saves text, companion and PDF files privately, including existing files", async () => {
    const runStore = store();
    const runId = doneRun(runStore);
    const server = await serve({ port: 0, store: runStore, client: new ReplayModelClient([]) });
    servers.push(server);
    const directory = path.join(dirs.at(-1)!, "saved");
    const base = path.join(directory, "report");
    const save = async (audience: "both" | "human", format: "markdown" | "pdf") => fetch(apiUrl(server, `/api/runs/${runId}/export`), {
      method: "POST", body: JSON.stringify({ audience, delivery: "save", format, path: base }),
    });
    expect((await save("both", "markdown")).status).toBe(200);
    expect(statSync(directory).mode & 0o777).toBe(0o700);
    for (const suffix of ["md", "json", "llms.md"]) expect(statSync(`${base}.${suffix}`).mode & 0o777).toBe(0o600);
    writeFileSync(`${base}.md`, "old", { mode: 0o644 });
    expect((await save("human", "markdown")).status).toBe(200);
    expect(statSync(`${base}.md`).mode & 0o777).toBe(0o600);
    writeFileSync(`${base}.pdf`, "old", { mode: 0o644 });
    expect((await save("human", "pdf")).status).toBe(200);
    expect(statSync(`${base}.pdf`).mode & 0o777).toBe(0o600);
    runStore.close();
  });

});
