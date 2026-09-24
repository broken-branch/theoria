import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CODEX_MODEL, GEMINI_MODEL } from "./index.ts";
import { MODEL } from "./agent-sdk-client.ts";
import { providerModels, THEORIA_VERSION } from "./discovery.ts";

const supportedModels = vi.hoisted(() => vi.fn());
vi.mock("@anthropic-ai/claude-agent-sdk", () => ({ query: () => ({ supportedModels, close: () => {} }) }));

const originalPath = process.env.PATH;
let directory: string;
beforeEach(() => { directory = mkdtempSync(path.join(os.tmpdir(), "theoria-models-")); });
afterEach(() => { process.env.PATH = originalPath; rmSync(directory, { recursive: true, force: true }); });

it("puts the Claude adapter default before resolved IDs and discards aliases", async () => {
  supportedModels.mockResolvedValue([
    { value: "default", resolvedModel: "claude-sonnet-5[1m]" },
    { value: "opus[1m]", resolvedModel: MODEL },
    { value: "sonnet", resolvedModel: "claude-sonnet-5" },
  ]);
  expect(await providerModels("claude")).toEqual([MODEL, "claude-sonnet-5"]);
});

it("waits ten seconds for the Claude catalogue before using its default", async () => {
  vi.useFakeTimers();
  try {
    supportedModels.mockReturnValue(new Promise(() => {}));
    const result = providerModels("claude");
    await vi.advanceTimersByTimeAsync(9_999);
    expect(await Promise.race([result.then(() => "done"), Promise.resolve("pending")])).toBe("pending");
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toEqual([MODEL]);
  } finally { vi.useRealTimers(); }
});

it("keeps the provider defaults when a catalogue is unavailable", async () => {
  supportedModels.mockRejectedValue(new Error("unavailable"));
  process.env.PATH = directory;
  expect(await providerModels("claude")).toEqual([MODEL]);
  expect(await providerModels("codex")).toEqual([CODEX_MODEL]);
  expect(await providerModels("gemini")).toEqual([GEMINI_MODEL]);
});

it("initializes Codex with the published version and lists its default first", async () => {
  const bin = path.join(directory, "codex");
  writeFileSync(bin, `#!/usr/bin/env node\nlet input = ''; process.stdin.on('data', chunk => { input += chunk; if (input.includes('model/list')) { const first = JSON.parse(input.split('\\n')[0]); if (first.params.clientInfo.version !== '${THEORIA_VERSION}') process.exit(2); process.stdout.write(JSON.stringify({ id: 2, result: { data: [{ id: 'gpt-other' }] } }) + '\\n'); } });\n`);
  chmodSync(bin, 0o755);
  process.env.PATH = `${directory}:${originalPath}`;
  expect(await providerModels("codex")).toEqual([CODEX_MODEL, "gpt-other"]);
});

it("finds the Gemini catalogue beside the resolved executable", async () => {
  const packageDir = path.join(directory, "node_modules/@google/gemini-cli");
  const executable = path.join(packageDir, "dist/index.js");
  const catalogue = path.join(packageDir, "bundle/docs/cli/model.md");
  const bin = path.join(directory, "bin");
  mkdirSync(path.dirname(executable), { recursive: true });
  mkdirSync(path.dirname(catalogue), { recursive: true });
  mkdirSync(bin);
  writeFileSync(executable, "#!/usr/bin/env node\n");
  chmodSync(executable, 0o755);
  writeFileSync(catalogue, "gemini-2.5-flash");
  symlinkSync(executable, path.join(bin, "gemini"));
  process.env.PATH = bin;

  expect(await providerModels("gemini")).toEqual(["gemini-2.5-pro", "gemini-2.5-flash"]);
});
