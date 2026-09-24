import type { IncomingMessage, ServerResponse } from "node:http";
import { readSettings, writeSettings, SettingsSchema } from "@theoria/core";
import { checkSearch, compatibleModels, providerModels, providerStatus, PROVIDER_DEFAULTS, type ProviderCheck } from "@theoria/providers";
import { json, readJson } from "./http.ts";

export type DetectProviders = (apiKeyEnvs: readonly string[]) => Promise<ProviderCheck[]>;

async function detectProviders(apiKeyEnvs: readonly string[]): Promise<ProviderCheck[]> {
  return Promise.all((["claude", "codex", "gemini"] as const).map(async (name) => {
    const check = await providerStatus(name, apiKeyEnvs);
    if (!check.ok) return check;
    try { return { ...check, models: await providerModels(name, apiKeyEnvs) }; }
    catch { return { ...check, models: [], fix: "Model list unavailable; check the CLI installation" }; }
  }));
}

function hasKeyValue(value: unknown): boolean {
  return value !== null && typeof value === "object" && Object.entries(value).some(([key, item]) =>
    /^(apiKey|key|token|password|secret|authorization)$/i.test(key) || hasKeyValue(item));
}

/** Handle the cookie-only settings surface after the server's Origin check. */
export async function settingsRoute(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  settingsFile: string | undefined,
  hasSession: boolean,
  providerChecks: DetectProviders = detectProviders,
): Promise<boolean> {
  if (url.pathname !== "/api/settings" && url.pathname !== "/api/providers") return false;
  if (!hasSession) { json(response, 401, { error: "session cookie required" }); return true; }
  if (!settingsFile) { json(response, 404, { error: "settings unavailable" }); return true; }

  if (url.pathname === "/api/settings") {
    if (request.method === "GET") { json(response, 200, readSettings(settingsFile)); return true; }
    if (request.method === "PUT") {
      const input: unknown = await readJson(request);
      if (hasKeyValue(input)) { json(response, 400, { error: "enter a key variable name, never a key value" }); return true; }
      json(response, 200, writeSettings(settingsFile, input));
      return true;
    }
  }

  if (url.pathname === "/api/providers" && request.method === "GET") {
    const baseUrl = url.searchParams.get("baseUrl");
    if (baseUrl !== null) {
      const apiKeyEnv = url.searchParams.get("apiKeyEnv") ?? undefined;
      let compatible: ProviderCheck =
        { name: "openai-compatible", ok: false, models: [], fix: "Enter a base URL to list models" };
      if (baseUrl) {
        SettingsSchema.parse({ roles: { writer: { provider: "openai-compatible", baseUrl, model: "probe", ...(apiKeyEnv ? { apiKeyEnv } : {}) } } });
        try { compatible = { name: "openai-compatible", ok: true, models: await compatibleModels(baseUrl, apiKeyEnv), detail: "model list reachable" }; }
        catch (error) { compatible = { name: "openai-compatible", ok: false, models: [], fix: error instanceof Error && error.message === "key rejected" ? "key rejected" : "model list unavailable; check the URL and key variable" }; }
      }
      json(response, 200, { providers: [compatible] });
      return true;
    }

    const searchProvider = url.searchParams.get("searchProvider");
    if (searchProvider !== null) {
      const configured = searchProvider === "searxng"
        ? { provider: "searxng", baseUrl: url.searchParams.get("searchBaseUrl") ?? "" }
        : { provider: searchProvider, apiKeyEnv: url.searchParams.get("searchApiKeyEnv") ?? "" };
      const parsed = SettingsSchema.parse({ search: configured });
      json(response, 200, { search: await checkSearch(parsed.search!) });
      return true;
    }

    const current = readSettings(settingsFile);
    const apiKeyEnvs = [...Object.values(current.roles ?? {}).flatMap((role) => role.apiKeyEnv ? [role.apiKeyEnv] : []), ...(current.search?.provider === "brave" ? [current.search.apiKeyEnv] : [])];
    json(response, 200, { providers: [...(await providerChecks(apiKeyEnvs)).map((check) => ({ ...check, defaultModel: PROVIDER_DEFAULTS[check.name as keyof typeof PROVIDER_DEFAULTS] })), { name: "openai-compatible", ok: false, models: [], fix: "Enter a base URL to list models" }] });
    return true;
  }
  json(response, 405, { error: "method not allowed" });
  return true;
}
