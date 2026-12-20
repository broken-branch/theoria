import { mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { RunStore } from "@theoria/core";
import { ReplayModelClient, readRecordedCompletions } from "@theoria/providers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { serve, type GuiServer } from "./serve.ts";

const dirs: string[] = [];
const servers: GuiServer[] = [];
const INTAKE = path.resolve(import.meta.dirname, "../../../fixtures/m1-intake.json");
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
  dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});
function store(): RunStore {
  const dir = mkdtempSync(path.join(os.tmpdir(), "theoria-lifecycle-"));
  dirs.push(dir);
  return new RunStore(path.join(dir, "runs.sqlite"));
}
function apiUrl(server: GuiServer, pathname: string): URL {
  const url = new URL(server.url);
  url.pathname = pathname;
  return url;
}

describe("serve lifecycle", () => {
  it("refreshes the idle timer on a request, then stops after a full idle interval", async () => {
    const runStore = store();
    const server = await serve({ port: 0, store: runStore, client: new ReplayModelClient([]), idleMs: 100 });
    servers.push(server);
    await new Promise((resolve) => setTimeout(resolve, 70));

    expect((await fetch(server.url)).status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 70));
    expect((await fetch(server.url)).status).toBe(200);
    await server.closed;

    await expect(fetch(server.url)).rejects.toThrow();
    runStore.close();
  });

  it("keeps the server alive past the idle interval while a run is in flight", async () => {
    const runStore = store();
    const server = await serve({ port: 0, store: runStore, client: new ReplayModelClient(readRecordedCompletions(INTAKE)), idleMs: 30 });
    servers.push(server);

    expect((await fetch(apiUrl(server, "/api/runs"), { method: "POST", body: JSON.stringify({ brief: "still running", mode: "research", audience: "human" }) })).status).toBe(201);
    await new Promise((resolve) => setTimeout(resolve, 70));

    expect((await fetch(server.url)).status).toBe(200);
    await server.close();
    runStore.close();
  });

  it("does not stop for idleness while a request is still being answered", async () => {
    const runStore = store();
    // The brief is a URL whose page takes longer than the whole idle interval to arrive.
    const slowPage: typeof globalThis.fetch = () =>
      new Promise((resolve) => setTimeout(() => resolve(new Response("<article>a brief that took a while</article>")), 120));
    const server = await serve({ port: 0, store: runStore, client: new ReplayModelClient(readRecordedCompletions(INTAKE)), idleMs: 30, fetch: slowPage });
    servers.push(server);

    const response = await fetch(apiUrl(server, "/api/runs"), { method: "POST", body: JSON.stringify({ brief: "https://example.com/brief", mode: "research", audience: "human" }) });
    expect(response.status).toBe(201);
    expect((await fetch(server.url)).status).toBe(200);
    await server.close();
    runStore.close();
  });

  it("closes while a browser holds a spare connection that never sent a request", async () => {
    const runStore = store();
    const server = await serve({ port: 0, store: runStore, client: new ReplayModelClient([]) });
    const spare = net.connect(Number(new URL(server.url).port), "127.0.0.1");
    await new Promise((resolve) => spare.once("connect", resolve));
    // Answered after the spare connection was accepted, so the server knows about both.
    expect((await fetch(server.url)).status).toBe(200);

    const dropped = new Promise((resolve) => spare.once("close", resolve));
    await server.close();
    await dropped;
    runStore.close();
  });

  it("supersedes a run waiting for confirmation when a new run starts", async () => {
    const runStore = store();
    const client = new ReplayModelClient([
      ...readRecordedCompletions(INTAKE),
      ...readRecordedCompletions(INTAKE),
    ]);
    const server = await serve({ port: 0, store: runStore, client });
    servers.push(server);
    const body = JSON.stringify({ brief: "first", mode: "research", audience: "human" });

    expect((await fetch(apiUrl(server, "/api/runs"), { method: "POST", body })).status).toBe(201);
    expect(
      (await fetch(apiUrl(server, "/api/runs"), {
        method: "POST",
        body: JSON.stringify({ brief: "second", mode: "research", audience: "human" }),
      })).status,
    ).toBe(201);
    await vi.waitFor(() => expect(runStore.listRuns().find((run) => run.brief === "first")?.status).toBe("failed"));
    await server.close();
    expect(runStore.listRuns().find((run) => run.brief === "second")?.status).toBe("failed");
    runStore.close();
  });

});
