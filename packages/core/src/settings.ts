import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { EffortSchema, RoleSchema } from "./schemas.ts";

const KeyVariableSchema = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "enter an environment variable name, not a key value");

export const ProviderSchema = z.enum(["claude", "codex", "gemini", "openai-compatible"]);
export type Provider = z.infer<typeof ProviderSchema>;

const BaseUrlSchema = z
  .url()
  .superRefine((value, context) => {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      context.addIssue({ code: "custom", message: "baseUrl must use http or https" });
    }
    if (url.username || url.password) {
      context.addIssue({ code: "custom", message: "baseUrl must not contain a username or password" });
    }
  })
  .transform((value) => value.replace(/\/+$/, ""));

function isLoopback(baseUrl: string): boolean {
  const hostname = new URL(baseUrl).hostname;
  return hostname === "localhost" || hostname === "[::1]" || hostname.startsWith("127.");
}

/**
 * `settings.json` (`~/.config/theoria/` or `$THEORIA_HOME`): every key is optional. Absent, every role runs
 * `claude-opus-5-5` on the Agent SDK; a named role is re-pointed at a provider, a model or an effort.
 */
export const SettingsSchema = z
  .object({
    search: z.discriminatedUnion("provider", [
      z.object({ provider: z.literal("searxng"), baseUrl: BaseUrlSchema }),
      z.object({ provider: z.literal("brave"), apiKeyEnv: KeyVariableSchema }),
    ]).optional(),
    roles: z
      .partialRecord(
        RoleSchema,
        z.object({
          provider: ProviderSchema.optional(),
          model: z.string().min(1).optional(),
          effort: EffortSchema.optional(),
          baseUrl: BaseUrlSchema.optional(),
          apiKeyEnv: KeyVariableSchema.optional(),
          maxOutputTokens: z.number().int().positive().optional(),
        }),
      )
      .optional(),
  })
  .superRefine((settings, context) => {
    for (const [role, entry] of Object.entries(settings.roles ?? {})) {
      if (role === "researcher" && entry.provider === "openai-compatible" && settings.search === undefined) {
        context.addIssue({ code: "custom", message: "the researcher role needs search: configure searxng or brave in settings.json", path: ["search"] });
      }
      if (entry.provider !== "openai-compatible") continue;
      for (const key of ["baseUrl", "model"] as const) {
        if (entry[key] === undefined) {
          context.addIssue({
            code: "custom",
            message: `the ${role} role needs ${key} when provider is openai-compatible`,
            path: ["roles", role, key],
          });
        }
      }
      if (entry.baseUrl !== undefined && entry.apiKeyEnv !== undefined) {
        const url = new URL(entry.baseUrl);
        if (url.protocol !== "https:" && !isLoopback(entry.baseUrl)) {
          context.addIssue({
            code: "custom",
            message: `the ${role} role needs https for baseUrl when apiKeyEnv is set unless the host is loopback`,
            path: ["roles", role, "baseUrl"],
          });
        }
      }
    }
  });
export type Settings = z.infer<typeof SettingsSchema>;
export class InvalidSettingsFileError extends Error {}

export function configuredKeyEnvs(settings: Settings): string[] {
  return [...Object.values(settings.roles ?? {}).flatMap((role) => role.apiKeyEnv ? [role.apiKeyEnv] : []),
    ...(settings.search?.provider === "brave" ? [settings.search.apiKeyEnv] : [])];
}

/** A missing file means default settings; an invalid file is the user's error. */
export function readSettings(file: string): Settings {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw err;
  }
  let input: unknown;
  try { input = JSON.parse(text); }
  catch (error) { throw new InvalidSettingsFileError(`${file}: ${error instanceof Error ? error.message : String(error)}`); }
  const parsed = SettingsSchema.safeParse(input);
  if (!parsed.success) throw new InvalidSettingsFileError(`${file}: ${z.prettifyError(parsed.error)}`);
  return parsed.data;
}

/** Validate the edited settings and replace the file without exposing a partial write. */
export function writeSettings(file: string, input: unknown): Settings {
  const parsed = SettingsSchema.parse(input);
  let original: Record<string, unknown> = {};
  try {
    const value: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (value && typeof value === "object" && !Array.isArray(value)) original = value as Record<string, unknown>;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") { /* no existing settings */ }
    else if (error instanceof SyntaxError) throw new InvalidSettingsFileError(`${file}: ${error.message}`);
    else throw error;
  }
  const oldRoles = original.roles && typeof original.roles === "object" ? original.roles as Record<string, unknown> : {};
  const editedRoleKeys = new Set(["provider", "model", "effort", "baseUrl", "apiKeyEnv"]);
  const roles = Object.fromEntries(Object.entries(parsed.roles ?? {}).map(([role, entry]) => [role, {
    ...Object.fromEntries(Object.entries(oldRoles[role] && typeof oldRoles[role] === "object" ? oldRoles[role] as object : {})
      .filter(([key]) => !editedRoleKeys.has(key))),
    ...entry,
  }]));
  const oldSearch = original.search && typeof original.search === "object" ? original.search as Record<string, unknown> : {};
  const searchExtras = Object.fromEntries(Object.entries(oldSearch).filter(([key]) => !["provider", "baseUrl", "apiKeyEnv"].includes(key)));
  const next = { ...original, ...parsed, ...(parsed.search ? { search: { ...searchExtras, ...parsed.search } } : {}), roles };
  const checked = SettingsSchema.parse(next);
  mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomBytes(8).toString("hex")}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600, flag: "wx" });
    renameSync(temporary, file);
  } catch (error) {
    try { unlinkSync(temporary); } catch { /* no temporary file */ }
    throw error;
  }
  return checked;
}
