import os from "node:os";
import path from "node:path";
import type { Settings } from "@theoria/core";
import {
  AgentSdkClient,
  CodexExecClient,
  GeminiCliClient,
  OpenAiCompatibleClient,
  RoleRouter,
  type ModelClient,
} from "@theoria/providers";

const LIMITS = { inactivityTimeoutMs: 5 * 60_000, hardTimeoutMs: 30 * 60_000 };

export function dataDir(): string {
  return process.env.THEORIA_HOME ?? path.join(process.env.XDG_DATA_HOME ?? path.join(os.homedir(), ".local", "share"), "theoria");
}

/** `$THEORIA_HOME/settings.json`, or the XDG config directory's `theoria/settings.json`. */
export function settingsFile(): string {
  return process.env.THEORIA_HOME
    ? path.join(process.env.THEORIA_HOME, "settings.json")
    : path.join(process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), ".config"), "theoria", "settings.json");
}

/** The client a live run gets: every provider behind one router, the settings deciding which serves each role. */
export function liveClient(settings: Settings, dataDir: string): ModelClient {
  const apiKeyEnvs = [
    ...Object.values(settings.roles ?? {}).flatMap((role) => role.apiKeyEnv === undefined ? [] : [role.apiKeyEnv]),
    ...(settings.search?.provider === "brave" ? [settings.search.apiKeyEnv] : []),
  ];
  return new RoleRouter(
    {
      claude: new AgentSdkClient({ ...LIMITS, apiKeyEnvs }),
      codex: new CodexExecClient(LIMITS, apiKeyEnvs),
      gemini: new GeminiCliClient(LIMITS, apiKeyEnvs, dataDir),
      "openai-compatible": new OpenAiCompatibleClient(settings, LIMITS),
    },
    settings,
  );
}
