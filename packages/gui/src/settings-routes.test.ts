import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { readSettings, RunStore } from "@theoria/core";
import { ReplayModelClient, readRecordedCompletions } from "@theoria/providers";
import { afterEach, describe, expect, it } from "vitest";
import { serve, type GuiServer } from "./serve.ts";

const dirs: string[] = [];
const servers: GuiServer[] = [];
const INTAKE = path.resolve(import.meta.dirname, "../../../fixtures/m1-intake.json");
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
  dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});
function store(): RunStore {
  const dir = mkdtempSync(path.join(os.tmpdir(), "theoria-settings-"));
  dirs.push(dir);
  return new RunStore(path.join(dir, "runs.sqlite"));
}
function apiUrl(server: GuiServer, pathname: string): URL {
  const url = new URL(server.url);
  url.pathname = pathname;
  return url;
}
async function openSession(server: GuiServer) {
  const minted = await fetch(apiUrl(server, "/api/open"), { method: "POST", body: "{}" });
  const { url } = await minted.json() as { url: string };
  const opened = await fetch(url, { redirect: "manual" });
  return { cookie: opened.headers.get("set-cookie")?.split(";", 1)[0] ?? "" };
}

describe("settings API", () => {
  it("returns an invalid settings file as 400 without blocking the next run", async () => {
    const runStore = store();
    const file = path.join(dirs.at(-1)!, "settings.json");
    writeFileSync(file, JSON.stringify({ roles: { writer: { provider: "invalid" } } }));
    const client = new ReplayModelClient(readRecordedCompletions(INTAKE));
    const server = await serve({ port: 0, store: runStore, client, settingsFile: file, clientForSettings: () => {
      readSettings(file);
      return client;
    } });
    servers.push(server);
    const create = () => fetch(apiUrl(server, "/api/runs"), { method: "POST", body: JSON.stringify({ brief: "brief", mode: "research", audience: "human" }) });

    const refused = await create();
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { error: string }).error).toContain(`${file}:`);
    expect(runStore.listRuns()).toEqual([]);

    writeFileSync(file, "{}");
    const created = await create();
    expect(created.status).toBe(201);
    expect(((await created.json()) as { id: string }).id).toEqual(expect.any(String));
    runStore.close();
  });

  it("requires the session cookie and same Origin for every settings route", async () => {
    const runStore = store();
    const file = path.join(dirs.at(-1)!, "settings.json");
    const server = await serve({ port: 0, store: runStore, client: new ReplayModelClient([]), settingsFile: file });
    servers.push(server);
    const { cookie } = await openSession(server);
    for (const route of ["/api/settings", "/api/providers"]) {
      const url = new URL(route, server.url);
      expect((await fetch(url)).status).toBe(401);
      expect((await fetch(apiUrl(server, route), { headers: { cookie, origin: "http://foreign.test" } })).status).toBe(403);
      expect((await fetch(apiUrl(server, route), { headers: { authorization: `Bearer ${new URL(server.url).searchParams.get("token")}` } })).status).toBe(401);
    }
    expect((await fetch(apiUrl(server, "/api/settings"), { method: "PUT", body: "{}" })).status).toBe(401);
    expect((await fetch(apiUrl(server, "/api/settings"), { method: "PUT", headers: { cookie, origin: "http://foreign.test" }, body: "{}" })).status).toBe(403);
    runStore.close();
  });

  it("round trips validated settings, preserves unknown keys, and rejects key values", async () => {
    const runStore = store();
    const file = path.join(dirs.at(-1)!, "settings.json");
    writeFileSync(file, JSON.stringify({ future: { kept: true }, roles: { writer: { extra: "kept" } } }));
    const server = await serve({ port: 0, store: runStore, client: new ReplayModelClient([]), settingsFile: file });
    servers.push(server);
    const { cookie } = await openSession(server);
    const put = (body: unknown) => fetch(apiUrl(server, "/api/settings"), { method: "PUT", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(body) });
    expect((await put({ roles: { noSuchRole: { provider: "codex" } } })).status).toBe(400);
    const rejectedKey = await put({ roles: { writer: { provider: "openai-compatible", model: "remote", baseUrl: "https://example.test/v1", apiKeyEnv: "sk-secret-value" } } });
    expect(rejectedKey.status).toBe(400);
    expect(await rejectedKey.text()).not.toContain("sk-secret-value");
    expect((await put({ roles: { writer: { provider: "codex", model: "gpt-test", apiKey: "secret" } } })).status).toBe(400);
    const saved = await put({ roles: { writer: { provider: "codex", model: "gpt-test", effort: "high" } } });
    expect(saved.status).toBe(200);
    expect(await (await fetch(apiUrl(server, "/api/settings"), { headers: { cookie } })).json()).toMatchObject({ roles: { writer: { provider: "codex", model: "gpt-test", effort: "high" } } });
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ future: { kept: true }, roles: { writer: { extra: "kept", provider: "codex", model: "gpt-test" } } });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    runStore.close();
  });

  it("lists OpenAI compatible models from the endpoint without a model call", async () => {
    const endpoint = createServer((request, response) => {
      expect(request.url).toBe("/v1/models");
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ data: [{ id: "local-model" }] }));
    });
    await new Promise<void>((resolve) => endpoint.listen(0, "127.0.0.1", resolve));
    const runStore = store();
    const file = path.join(dirs.at(-1)!, "settings.json");
    const server = await serve({ port: 0, store: runStore, client: new ReplayModelClient([]), settingsFile: file, providerChecks: async () => [
      { name: "claude", ok: true, detail: "logged in", models: ["claude-opus-5"] },
    ] });
    servers.push(server);
    try {
      const { cookie } = await openSession(server);
      const initial = await fetch(apiUrl(server, "/api/providers"), { headers: { cookie } });
      expect(((await initial.json()) as { providers: unknown[] }).providers).toContainEqual({ name: "claude", ok: true, detail: "logged in", models: ["claude-opus-5"], defaultModel: "claude-opus-5-5" });
      const url = apiUrl(server, "/api/providers");
      url.searchParams.set("baseUrl", `http://127.0.0.1:${(endpoint.address() as AddressInfo).port}/v1`);
      const response = await fetch(url, { headers: { cookie } });
      expect(response.status).toBe(200);
      expect(((await response.json()) as { providers: unknown[] }).providers).toEqual([expect.objectContaining({ name: "openai-compatible", ok: true, models: ["local-model"] })]);
    } finally {
      await new Promise<void>((resolve) => endpoint.close(() => resolve()));
      runStore.close();
    }
  });

  it("answers a search probe without detecting CLI vendors", async () => {
    const endpoint = createServer((_request, response) => response.end(JSON.stringify({ results: [] })));
    await new Promise<void>((resolve) => endpoint.listen(0, "127.0.0.1", resolve));
    const runStore = store();
    const file = path.join(dirs.at(-1)!, "settings.json");
    const server = await serve({ port: 0, store: runStore, client: new ReplayModelClient([]), settingsFile: file,
      providerChecks: async () => { throw new Error("CLI detection ran during a search probe"); },
    });
    servers.push(server);
    try {
      const { cookie } = await openSession(server);
      const url = apiUrl(server, "/api/providers");
      url.searchParams.set("searchProvider", "searxng");
      const baseUrl = `http://127.0.0.1:${(endpoint.address() as AddressInfo).port}`;
      url.searchParams.set("searchBaseUrl", baseUrl);
      const response = await fetch(url, { headers: { cookie } });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ search: { ok: true, detail: `${baseUrl} is reachable; use a tool-capable model` } });
    } finally {
      await new Promise<void>((resolve) => endpoint.close(() => resolve()));
      runStore.close();
    }
  });
});
