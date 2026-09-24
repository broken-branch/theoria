import { accessSync, constants, existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Settings } from "@theoria/core";
import { checkSearch, compatibleModels, CompatibleModelsError, providerStatus } from "@theoria/providers";
import { chromium } from "playwright";
import { launcherPaths } from "./install.ts";

export type Check = { name: string; ok: true; detail: string } | { name: string; ok: false; fix: string } | { name: string; ok: null; detail: string };

const MIN_NODE = 24;

async function openAiCompatibleChecks(settings: Settings): Promise<Check[]> {
  const checks: Check[] = [];
  for (const [role, entry] of Object.entries(settings.roles ?? {})) {
    if (entry.provider !== "openai-compatible" || entry.baseUrl === undefined) continue;
    const modelsUrl = `${entry.baseUrl}/models`;
    try {
      const models = await compatibleModels(entry.baseUrl, entry.apiKeyEnv);
      checks.push(entry.model !== undefined && models.length > 0 && !models.includes(entry.model)
        ? { name: `openai-compatible ${role}`, ok: false, fix: `${entry.model} is not in ${modelsUrl}` }
        : { name: `openai-compatible ${role}`, ok: true, detail: `${modelsUrl} is reachable` });
    } catch (error) {
      const reason = error instanceof Error ? error.message : "unreachable";
      checks.push({ name: `openai-compatible ${role}`, ok: false, fix: error instanceof CompatibleModelsError ? reason : `${modelsUrl} is unreachable; check the URL and start the server` });
    }
    if (new URL(entry.baseUrl).port === "11434") {
      checks.push({ name: `openai-compatible ${role} context`, ok: null, detail: "Ollama /v1 cannot set num_ctx; raise num_ctx in the model's Modelfile for long prompts" });
    }
    if (entry.apiKeyEnv !== undefined) {
      checks.push(
        process.env[entry.apiKeyEnv] === undefined
          ? { name: `${role} API key`, ok: false, fix: `${entry.apiKeyEnv} is unset` }
          : { name: `${role} API key`, ok: true, detail: `${entry.apiKeyEnv} is set` },
      );
    }
  }
  return checks;
}

export async function doctor(settings: Settings, dataDir: string): Promise<Check[]> {
  const checks: Check[] = [];
  const node = process.versions.node;
  checks.push(
    Number(node.split(".")[0]) >= MIN_NODE
      ? { name: "node", ok: true, detail: `v${node}` }
      : { name: "node", ok: false, fix: `v${node} is below ${MIN_NODE}: install Node ${MIN_NODE} or newer from https://nodejs.org` },
  );
  const browser = chromium.executablePath();
  // The `playwright` CLI this install ships, so the fix installs the browser version this code expects.
  const playwrightCli = path.join(path.dirname(fileURLToPath(import.meta.resolve("playwright/package.json"))), "cli.js");
  checks.push(
    existsSync(browser)
      ? { name: "browser", ok: true, detail: browser }
      : { name: "browser", ok: false, fix: `Playwright's Chromium is missing: node ${playwrightCli} install chromium` },
  );
  const launcher = launcherPaths();
  checks.push(
    existsSync(launcher.desktop) && existsSync(launcher.icon)
      ? { name: "launcher", ok: true, detail: "installed" }
      : { name: "launcher", ok: null, detail: "run theoria install" },
  );
  const roles = Object.values(settings.roles ?? {});
  const apiKeyEnvs = [...roles.flatMap((role) => role.apiKeyEnv ? [role.apiKeyEnv] : []), ...(settings.search?.provider === "brave" ? [settings.search.apiKeyEnv] : [])];
  if (roles.length === 0 || roles.some((role) => role.provider === undefined || role.provider === "claude")) {
    checks.push(await providerStatus("claude", apiKeyEnvs));
  }
  if (roles.some((role) => role.provider === "codex")) {
    checks.push(await providerStatus("codex", apiKeyEnvs));
  }
  if (roles.some((role) => role.provider === "gemini")) {
    checks.push(await providerStatus("gemini", apiKeyEnvs));
  }
  checks.push(...(await openAiCompatibleChecks(settings)));
  if (settings.roles?.researcher?.provider === "openai-compatible" && settings.search) {
    checks.push({ name: "search", ...(await checkSearch(settings.search)) } as Check);
  }
  if (settings.roles?.researcher?.provider === "openai-compatible") {
    checks.push({ name: "researcher tools", ok: null, detail: "The model must support tool calling. Ollama: choose a tools-capable model; llama.cpp: start with --jinja" });
  }
  if (settings.roles?.researcher?.provider === "codex" || settings.roles?.researcher?.provider === "gemini") {
    checks.push({ name: "researcher caps", ok: null, detail: "Gemini checks the token ceiling after final stats; Codex checks token usage after a turn and stops after observing a web search over the tool cap" });
  }
  try {
    mkdirSync(dataDir, { recursive: true });
    accessSync(dataDir, constants.W_OK);
    checks.push({ name: "data", ok: true, detail: `${dataDir} is writable` });
  } catch {
    checks.push({ name: "data", ok: false, fix: `${dataDir} is not writable: mkdir -p ${dataDir} && chmod u+w ${dataDir}` });
  }
  return checks;
}

export function formatCheck(check: Check): string {
  if (check.ok === null) return `warn: ${check.name} — ${check.detail}`;
  return check.ok ? `ok: ${check.name} — ${check.detail}` : `fix: ${check.name} — ${check.fix}`;
}
