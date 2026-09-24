import { execFile, spawn } from "node:child_process";
import { readFile, realpath, stat } from "node:fs/promises";
import { existsSync, constants, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { query } from "@anthropic-ai/claude-agent-sdk";
import type { Provider, Settings } from "@theoria/core";
import { z } from "zod";
import { readLimited } from "./page-fetch.ts";
import { webSearch } from "./search.ts";
import { childEnv } from "./child-env.ts";
import { MODEL } from "./agent-sdk-client.ts";
import { CODEX_MODEL } from "./codex-exec-client.ts";
import { GEMINI_MODEL } from "./gemini-cli-client.ts";

export type ProviderCheck = { name: Provider; ok: true; detail: string; models: string[] } | { name: Provider; ok: false; fix: string; models: string[] };
const run = promisify(execFile);
const MAX_MODELS = 100;
const MAX_FILE = 1024 * 1024;
const versionFile = existsSync(path.resolve(import.meta.dirname, "../../package.json"))
  ? path.resolve(import.meta.dirname, "../../package.json")
  : path.resolve(import.meta.dirname, "../../cli/package.json");
export const THEORIA_VERSION: string = (JSON.parse(readFileSync(versionFile, "utf8")) as { version: string }).version;
export const PROVIDER_DEFAULTS = { claude: MODEL, codex: CODEX_MODEL, gemini: GEMINI_MODEL } as const;

export class CompatibleModelsError extends Error {
  readonly kind: "key-rejected" | "http-status";
  constructor(kind: "key-rejected" | "http-status", message: string) { super(message); this.kind = kind; }
}

async function loggedIn(file: string, args: string[], apiKeyEnvs: readonly string[]): Promise<"yes" | "no" | "missing"> {
  try { await run(file, args, { timeout: 10_000, env: childEnv(process.env, apiKeyEnvs) }); return "yes"; }
  catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "no"; }
}

export async function providerStatus(name: "claude" | "codex" | "gemini", apiKeyEnvs: readonly string[] = []): Promise<ProviderCheck> {
  const commands = {
    claude: { cmd: "claude", args: ["auth", "status"], install: "npm install -g @anthropic-ai/claude-code", login: "claude auth login" },
    codex: { cmd: "codex", args: ["login", "status"], install: "npm install -g @openai/codex", login: "codex login" },
    gemini: { cmd: "gemini", args: ["--version"], install: "npm install -g @google/gemini-cli", login: "run gemini, then /auth" },
  }[name];
  let state = await loggedIn(commands.cmd, commands.args, apiKeyEnvs);
  if (name === "gemini" && state === "yes" && !existsSync(path.join(os.homedir(), ".gemini", "oauth_creds.json"))) state = "no";
  return state === "yes"
    ? { name, ok: true, detail: "logged in", models: [] }
    : { name, ok: false, fix: state === "missing" ? `${name} is not on PATH: ${commands.install}` : `not logged in: ${commands.login}`, models: [] };
}

async function claudeModels(apiKeyEnvs: readonly string[]): Promise<string[]> {
  const stream = query({ prompt: (async function* () {})(), options: { maxTurns: 0, persistSession: false, env: childEnv(process.env, apiKeyEnvs) } });
  let timeout: NodeJS.Timeout | undefined;
  try {
    const models = await Promise.race([stream.supportedModels(), new Promise<never>((_, reject) => {
      timeout = setTimeout(() => {
        try { stream.close(); } catch { /* the timeout still rejects if close fails */ }
        reject(new Error("model list timed out"));
      }, 10_000);
    })]);
    return [...new Set([MODEL, ...models.map((model) => model.resolvedModel?.replace(/\[.*\]$/, "")).filter((id): id is string => Boolean(id))])].slice(0, MAX_MODELS);
  } finally {
    if (timeout) clearTimeout(timeout);
    stream.close();
  }
}

async function codexModels(apiKeyEnvs: readonly string[]): Promise<string[]> {
  // Codex app-server's model/list is the supported catalogue API; it reads the CLI's own cache.
  return new Promise((resolve, reject) => {
    const child = spawn("codex", ["app-server", "--listen", "stdio://"], { stdio: ["pipe", "pipe", "ignore"], env: childEnv(process.env, apiKeyEnvs) });
    let output = "";
    let settled = false;
    let closed = false;
    let killTimer: NodeJS.Timeout | undefined;
    const finish = (error?: Error, models?: string[]) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!closed && child.kill()) {
        killTimer = setTimeout(() => child.kill("SIGKILL"), 5_000);
        killTimer.unref();
      }
      if (error) reject(error); else resolve(models ?? []);
    };
    const timer = setTimeout(() => finish(new Error("Codex model list timed out")), 3_000);
    child.on("error", (error) => finish(error));
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      output += chunk;
      if (output.length > MAX_FILE) { finish(new Error("Codex model list is too large")); return; }
      let newline = output.indexOf("\n");
      while (newline >= 0) {
        const line = output.slice(0, newline);
        output = output.slice(newline + 1);
        try {
          const message: unknown = JSON.parse(line);
          const parsed = z.object({ id: z.number(), result: z.object({ data: z.array(z.object({ id: z.string().min(1), hidden: z.boolean().optional() })) }) }).safeParse(message);
          if (parsed.success && parsed.data.id === 2) {
            finish(undefined, [...new Set([CODEX_MODEL, ...parsed.data.result.data.filter((model) => !model.hidden).map((model) => model.id)])].slice(0, MAX_MODELS));
            return;
          }
        } catch { /* notifications may be unrelated to the requested list */ }
        newline = output.indexOf("\n");
      }
    });
    child.on("close", () => {
      closed = true;
      if (killTimer) clearTimeout(killTimer);
      finish(new Error("Codex model list unavailable"));
    });
    child.stdin.write(`${JSON.stringify({ id: 1, method: "initialize", params: { clientInfo: { name: "theoria", version: THEORIA_VERSION }, capabilities: {} } })}\n`);
    child.stdin.write(`${JSON.stringify({ method: "initialized" })}\n`);
    child.stdin.write(`${JSON.stringify({ id: 2, method: "model/list", params: {} })}\n`);
  });
}

async function geminiModels(): Promise<string[]> {
  // Gemini CLI 0.60.0 publishes its /model picker choices in its installed model.md.
  for (const directory of (process.env.PATH ?? "").split(path.delimiter)) {
    const candidate = path.join(directory || ".", "gemini");
    try {
      const info = await stat(candidate);
      if (!info.isFile() || !(info.mode & (constants.S_IXUSR | constants.S_IXGRP | constants.S_IXOTH))) continue;
      const executable = await realpath(candidate);
      for (let parent = path.dirname(executable); ; parent = path.dirname(parent)) {
        for (const packageDir of [parent, path.join(parent, "@google/gemini-cli"), path.join(parent, "lib/node_modules/@google/gemini-cli")]) {
          const file = path.join(packageDir, "bundle/docs/cli/model.md");
          try {
            if ((await stat(file)).size > MAX_FILE) throw new Error("Gemini model list is too large");
            const content = await readFile(file, "utf8");
            const models = [...new Set(content.match(/gemini-[\w.-]+/g) ?? [])].filter((model) => !model.endsWith("-") && !model.endsWith("."));
            if (models.length) return [...new Set([GEMINI_MODEL, ...models])].slice(0, MAX_MODELS);
          } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
        }
        if (path.dirname(parent) === parent) break;
      }
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  }
  throw new Error("Gemini CLI model list is unavailable");
}

export async function compatibleModels(baseUrl: string, apiKeyEnv?: string): Promise<string[]> {
  const key = apiKeyEnv ? process.env[apiKeyEnv] : undefined;
  const response = await fetch(`${baseUrl.replace(/\/+$/, "")}/models`, {
    headers: key ? { authorization: `Bearer ${key}` } : {}, signal: AbortSignal.timeout(2_000),
  });
  if (!response.ok) throw response.status === 401 || response.status === 403
    ? new CompatibleModelsError("key-rejected", "key rejected")
    : new CompatibleModelsError("http-status", `${baseUrl}/models returned ${response.status}${response.status === 404 ? "; does baseUrl end in /v1?" : ""}`);
  const parsed = z.object({ data: z.array(z.object({ id: z.string().min(1) })) }).safeParse(JSON.parse(await readLimited(response)));
  return parsed.success ? parsed.data.data.map((model) => model.id).slice(0, MAX_MODELS) : [];
}

export async function providerModels(name: "claude" | "codex" | "gemini", apiKeyEnvs: readonly string[] = []): Promise<string[]> {
  if (name === "codex") return codexModels(apiKeyEnvs).catch(() => [CODEX_MODEL]);
  if (name === "claude") return claudeModels(apiKeyEnvs).catch(() => [MODEL]);
  const list = geminiModels();
  let timeout: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([list, new Promise<never>((_, reject) => {
      timeout = setTimeout(() => reject(new Error("model list timed out")), 3_000);
    })]).catch(() => [GEMINI_MODEL]);
  } finally { if (timeout) clearTimeout(timeout); }
}

export async function checkSearch(search: NonNullable<Settings["search"]>): Promise<{ ok: boolean; detail?: string; fix?: string }> {
  if (search.provider === "brave") {
    if (!process.env[search.apiKeyEnv]) return { ok: false, fix: `${search.apiKeyEnv} is unset; set the Brave Search API key` };
    try { await webSearch(search, "theoria", AbortSignal.timeout(2_000)); return { ok: true, detail: "Brave Search is reachable" }; }
    catch { return { ok: false, fix: "Brave Search is unreachable or rejected the key" }; }
  }
  const url = new URL(`${search.baseUrl}/search`);
  url.searchParams.set("q", "theoria");
  url.searchParams.set("format", "json");
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(2_000) });
    const body = await readLimited(response);
    const parsed = z.object({ results: z.array(z.unknown()) }).safeParse(JSON.parse(body));
    return response.ok && parsed.success
      ? { ok: true, detail: `${search.baseUrl} is reachable; use a tool-capable model` }
      : { ok: false, fix: `${search.baseUrl} must serve SearXNG JSON at /search?format=json` };
  } catch { return { ok: false, fix: `${search.baseUrl} is unreachable; start SearXNG and enable JSON output` }; }
}
