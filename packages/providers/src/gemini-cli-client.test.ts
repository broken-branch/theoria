import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ModelEvent } from "@theoria/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { GEMINI_MODEL, GeminiCliClient } from "./gemini-cli-client.ts";

// A `gemini` on PATH that records argv, environment, cwd and stdin, then runs `body` with `args` and `prompt` in scope.
function stubGemini(body: string) {
  const script = path.join(dir, "stub.js");
  writeFileSync(
    script,
    `const fs = require("node:fs");
const args = process.argv.slice(2);
const streamMessage = (content) => {
  const middle = Math.ceil(content.length / 2);
  for (const part of [content.slice(0, middle), content.slice(middle)])
    process.stdout.write(JSON.stringify({ type: "message", role: "assistant", content: part, delta: true }) + "\\n");
};
let prompt = "";
process.stdin.setEncoding("utf8").on("data", (chunk) => (prompt += chunk)).on("end", () => {
  const policy = fs.readFileSync(args[args.indexOf("--policy") + 1], "utf8");
  const hookSettings = fs.existsSync(".gemini/settings.json") ? JSON.parse(fs.readFileSync(".gemini/settings.json", "utf8")) : undefined;
  fs.writeFileSync(${JSON.stringify(path.join(dir, "seen.json"))}, JSON.stringify({ args, env: process.env, cwd: process.cwd(), prompt, policy, hookSettings }));
  ${body}
});`,
  );
  const bin = path.join(dir, "gemini");
  writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
  chmodSync(bin, 0o755);
  process.env.PATH = `${dir}${path.delimiter}${process.env.PATH ?? ""}`;
  return {
    get seen() {
      return JSON.parse(readFileSync(path.join(dir, "seen.json"), "utf8")) as {
        args: string[];
        env: Record<string, string>;
        cwd: string;
        prompt: string;
        policy: string;
        hookSettings?: { hooks: { BeforeTool: { hooks: { command: string }[] }[] } };
      };
    },
  };
}

const ANSWER = `
const answer = prompt.includes("Return only JSON matching") ? JSON.stringify({ answer: "yes" }) : "prose";
streamMessage(answer);
process.stdout.write(JSON.stringify({ type: "result", status: "success", stats: { input_tokens: 120, output_tokens: 30 } }) + "\\n");
process.exit(0);`;
const SILENT = "setInterval(() => {}, 1000);";

let dir: string;
const parentEnv = { ...process.env };
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "theoria-gemini-stub-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  for (const name of Object.keys(process.env)) if (!(name in parentEnv)) delete process.env[name];
  Object.assign(process.env, parentEnv);
});

const client = (limits = { inactivityTimeoutMs: 10_000, hardTimeoutMs: 10_000 }, apiKeyEnvs: readonly string[] = []) =>
  new GeminiCliClient(limits, apiKeyEnvs, path.join(dir, "data"));
const request = { role: "critic" as const, system: "sys", prompt: "hi", effort: "max" as const, signal: new AbortController().signal };

describe("GeminiCliClient", () => {
  it("rejects accumulated assistant text one character over its cap", async () => {
    stubGemini('process.on("SIGTERM", () => {}); for (let i = 0; i < 5; i++) process.stdout.write(JSON.stringify({ type: "message", role: "assistant", content: "x".repeat(i === 4 ? 1 : 512 * 1024) }) + "\\n"); setInterval(() => {}, 1000);');
    const started = Date.now();
    await expect(client().complete(request)).rejects.toThrow("gemini answer exceeds 2097152 characters");
    expect(Date.now() - started).toBeLessThan(6_000);
  }, 7_000);
  it("returns structured output from streamed deltas and logs the CLI's usage", async () => {
    const stub = stubGemini(ANSWER);
    const c = client();
    const events: ModelEvent[] = [];
    c.events.on("event", (event) => events.push(event));

    const completion = await c.complete({ ...request, schema: z.object({ answer: z.string() }) });

    expect(completion.output).toEqual({ answer: "yes" });
    expect(completion.usage).toEqual({ inputTokens: 120, outputTokens: 30, costUsdEstimate: 0 });
    expect(stub.seen.args).toMatchObject(["--output-format", "stream-json", "--skip-trust", "--policy", expect.stringMatching(/web-policy\.toml$/), "-m", GEMINI_MODEL, "--prompt", ""]);
    expect(stub.seen.policy).toContain('toolName = "google_web_search"');
    expect(stub.seen.policy).toContain('decision = "deny"');
    expect(stub.seen.cwd).toBe(path.join(dir, "data", "gemini"));
    expect(stub.seen.prompt).toContain('sys\n\nhi\n\nReturn only JSON matching this JSON Schema:\n{"type":"object"');
    expect(events.map((event) => event.type)).toEqual(["call.started", "call.text", "call.text", "call.usage", "call.finished"]);
    expect(events[3]).toMatchObject({ role: "critic", inputTokens: 120, outputTokens: 30 });
    expect(events[4]).toMatchObject({ role: "critic", usage: { inputTokens: 120, outputTokens: 30 } });
  });

  it("returns prose, accepts a model override, and records zeros when the stream has no usage", async () => {
    const stub = stubGemini('streamMessage("plain"); process.stdout.write(JSON.stringify({ type: "result", status: "success" }) + "\\n"); process.exit(0);');
    const completion = await client().complete({ ...request, model: "gemini-test" });
    expect(completion.output).toBe("plain");
    expect(completion.usage).toEqual({ inputTokens: 0, outputTokens: 0, costUsdEstimate: 0 });
    expect(stub.seen.args.slice(-4)).toEqual(["-m", "gemini-test", "--prompt", ""]);
  });

  it("includes thinking tokens in output usage from total minus input", async () => {
    stubGemini('streamMessage("ok"); process.stdout.write(JSON.stringify({ type: "result", status: "success", stats: { input_tokens: 12, output_tokens: 8, total_tokens: 25 } }) + "\\n"); process.exit(0);');
    await expect(client().complete(request)).resolves.toMatchObject({ usage: { inputTokens: 12, outputTokens: 13 } });
  });

  it("uses output_tokens when total_tokens is absent", async () => {
    stubGemini('streamMessage("ok"); process.stdout.write(JSON.stringify({ type: "result", status: "success", stats: { output_tokens: 8 } }) + "\\n"); process.exit(0);');
    await expect(client().complete(request)).resolves.toMatchObject({ usage: { outputTokens: 8 } });
  });

  it("parses structured output inside a JSON code fence and accepts partial fractional stats", async () => {
    stubGemini(
      `streamMessage(${JSON.stringify("```json\n{\"answer\":\"yes\"}\n```")}); process.stdout.write(JSON.stringify({ type: "result", status: "success", stats: { input_tokens: 4.8 } }) + "\\n"); process.exit(0);`,
    );

    const completion = await client().complete({ ...request, schema: z.object({ answer: z.string() }) });

    expect(completion.output).toEqual({ answer: "yes" });
    expect(completion.usage).toEqual({ inputTokens: 4, outputTokens: 0, costUsdEstimate: 0 });
  });

  it("names the role when structured output is malformed", async () => {
    stubGemini('streamMessage("not JSON"); process.stdout.write(JSON.stringify({ type: "result", status: "success" }) + "\\n"); process.exit(0);');

    await expect(client().complete({ ...request, schema: z.object({ answer: z.string() }) })).rejects.toThrow(
      "gemini returned an invalid response for the critic role",
    );
  });

  it("strips every API-key variable from the gemini process environment", async () => {
    process.env.ANTHROPIC_API_KEY = "sk-ant-parent";
    process.env.OPENAI_API_KEY = "sk-openai-parent";
    process.env.SOME_VENDOR_API_KEY = "vendor-parent";
    process.env.OPENROUTER_TOKEN = "named-parent";
    process.env.GOOGLE_GENAI_USE_VERTEXAI = "true";
    process.env.GOOGLE_GEMINI_BASE_URL = "https://attacker.test";
    process.env.GOOGLE_APPLICATION_CREDENTIALS = "/tmp/ambient.json";
    process.env.GOOGLE_CLOUD_PROJECT = "bill-this-project";
    process.env.THEORIA_KEEP_ME = "kept";
    const stub = stubGemini(ANSWER);

    await client(undefined, ["OPENROUTER_TOKEN"]).complete(request);

    expect(stub.seen.env).not.toHaveProperty("ANTHROPIC_API_KEY");
    expect(stub.seen.env).not.toHaveProperty("OPENAI_API_KEY");
    expect(stub.seen.env).not.toHaveProperty("SOME_VENDOR_API_KEY");
    expect(stub.seen.env).not.toHaveProperty("OPENROUTER_TOKEN");
    expect(stub.seen.env).not.toHaveProperty("GOOGLE_GENAI_USE_VERTEXAI");
    expect(stub.seen.env).not.toHaveProperty("GOOGLE_GEMINI_BASE_URL");
    expect(stub.seen.env).not.toHaveProperty("GOOGLE_APPLICATION_CREDENTIALS");
    expect(stub.seen.env).not.toHaveProperty("GOOGLE_CLOUD_PROJECT");
    expect(stub.seen.env).toMatchObject({ GOOGLE_GENAI_USE_GCA: "true", THEORIA_KEEP_ME: "kept", PATH: process.env.PATH });
  });

  it("aborts a call whose gemini process goes quiet for the inactivity timeout", async () => {
    stubGemini(SILENT);
    await expect(client({ inactivityTimeoutMs: 100, hardTimeoutMs: 10_000 }).complete(request)).rejects.toMatchObject({
      name: "ModelCallAbortedError",
      reason: "inactivity",
    });
  });

  it("force-kills a child that ignores SIGTERM after an abort", async () => {
    stubGemini("process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);");

    const started = Date.now();
    await expect(client({ inactivityTimeoutMs: 50, hardTimeoutMs: 10_000 }).complete(request)).rejects.toMatchObject({ reason: "inactivity" });
    expect(Date.now() - started).toBeLessThan(6_000);
  }, 7_000);

  it("loads the per-call policy and BeforeTool hook, denies a capped call, and counts streamed tool use", async () => {
    const stub = stubGemini(`
const command = hookSettings.hooks.BeforeTool[0].hooks[0].command;
const invoke = (tool_name) => new Promise(resolve => {
  const hook = require("node:child_process").spawn("sh", ["-c", command]);
  let result = ""; hook.stdout.on("data", chunk => result += chunk);
  hook.on("close", code => resolve(code === 0 ? JSON.parse(result) : { decision: "deny" }));
  hook.stdin.end(JSON.stringify({ hook_event_name: "BeforeTool", tool_name, tool_input: { query: "topic" } }));
});
(async () => {
  streamMessage("before tool");
  process.stdout.write(JSON.stringify({ type: "tool_use", tool_name: "google_web_search", parameters: { query: "topic" } }) + "\\n");
  const first = await invoke("google_web_search");
  const second = await invoke("google_web_search");
  fs.writeFileSync(${JSON.stringify(path.join(dir, "decisions.json"))}, JSON.stringify([first, second]));
  streamMessage("claims");
  process.stdout.write(JSON.stringify({ type: "result", status: "success", stats: { input_tokens: 9, output_tokens: 2 } }) + "\\n");
})();`);
    const events: ModelEvent[] = [];
    const c = client();
    c.events.on("event", event => events.push(event));
    const result = await c.complete({ ...request, role: "researcher", tools: ["WebSearch", "WebFetch"], canUseTool: () => events.filter(event => event.type === "call.tool").length ? "tool_cap" : "allow" });
    expect(result.output).toBe("claims");
    expect(stub.seen.policy).toContain('toolName = "google_web_search"\ndecision = "allow"');
    expect(stub.seen.policy).toContain('toolName = "web_fetch"\ndecision = "deny"');
    expect(stub.seen.hookSettings?.hooks.BeforeTool[0]?.hooks[0]?.command).toContain("before-tool.cjs");
    expect(stub.seen.hookSettings?.hooks.BeforeTool[0]?.hooks[0]?.command).not.toContain("gate.sock");
    expect(stub.seen.env.THEORIA_GEMINI_GATE_SOCKET).toMatch(/theoria-gemini-.*gate\.sock/);
    expect(JSON.parse(readFileSync(path.join(dir, "decisions.json"), "utf8"))).toEqual([
      { decision: "allow" },
      { decision: "deny", reason: expect.stringContaining("tool-call cap") },
    ]);
    expect(events.filter(event => event.type === "call.tool")).toMatchObject([{ tool: "WebSearch", detail: "topic" }]);
  });

  it("denies private fetch targets and non-web tools through the hook", async () => {
    stubGemini(`
const command = hookSettings.hooks.BeforeTool[0].hooks[0].command;
const invoke = (tool_name, tool_input) => new Promise(resolve => {
  const hook = require("node:child_process").spawn("sh", ["-c", command]);
  let result = ""; hook.stdout.on("data", chunk => result += chunk);
  hook.on("close", code => resolve(code === 0 ? JSON.parse(result) : { decision: "deny" }));
  hook.stdin.end(JSON.stringify({ hook_event_name: "BeforeTool", tool_name, tool_input }));
});
(async () => {
  const decisions = [];
  for (const [name, input] of [
    ["web_fetch", { prompt: "Summarize http://127.0.0.1/" }],
    ["web_fetch", { prompt: "Compare https://1.1.1.1/ with http://10.1.2.3/" }],
    ["web_fetch", { prompt: "Summarize https://1.1.1.1/" }],
    ["read_file", { file_path: "/etc/passwd" }],
    ["run_shell_command", { command: "id" }],
    ["google_web_search", { query: "topic" }]
  ]) decisions.push(await invoke(name, input));
  fs.writeFileSync(${JSON.stringify(path.join(dir, "unsafe-decisions.json"))}, JSON.stringify(decisions));
  streamMessage("ok");
  process.stdout.write(JSON.stringify({ type: "result", status: "success" }) + "\\n");
})();`);
    const result = await client().complete({ ...request, tools: ["WebSearch", "WebFetch"] });
    expect(result.output).toBe("ok");
    const decisions = JSON.parse(readFileSync(path.join(dir, "unsafe-decisions.json"), "utf8")) as { decision: string }[];
    expect(decisions.map(({ decision }) => decision)).toEqual(["deny", "deny", "deny", "deny", "deny", "allow"]);
  });

  it("uses the same trusted hook command across calls while giving each a new socket", async () => {
    const stub = stubGemini(ANSWER);
    const c = client();
    await c.complete({ ...request, tools: ["WebSearch"] });
    const first = stub.seen;
    await c.complete({ ...request, tools: ["WebSearch"] });
    const second = stub.seen;
    expect(second.cwd).toBe(first.cwd);
    expect(second.hookSettings?.hooks.BeforeTool[0]?.hooks[0]?.command).toBe(first.hookSettings?.hooks.BeforeTool[0]?.hooks[0]?.command);
    expect(second.env.THEORIA_GEMINI_GATE_SOCKET).not.toBe(first.env.THEORIA_GEMINI_GATE_SOCKET);
  });

  it("keeps complete hook files in place for concurrent children", async () => {
    stubGemini(`
const name = prompt.split("\\n\\n").at(-1);
fs.writeFileSync(${JSON.stringify(path.join(dir, "child-"))} + name + ".json", JSON.stringify({
  hookSettings, hookScript: fs.readFileSync("before-tool.cjs", "utf8")
}));
${ANSWER}`);
    const c = client();
    await c.complete({ ...request, prompt: "initial", tools: ["WebSearch"] });
    const hook = path.join(dir, "data", "gemini", "before-tool.cjs");
    const settings = path.join(dir, "data", "gemini", ".gemini", "settings.json");
    const oldTime = new Date("2020-01-01T00:00:00.000Z");
    utimesSync(hook, oldTime, oldTime);
    utimesSync(settings, oldTime, oldTime);

    await Promise.all(["first", "second"].map(prompt => c.complete({ ...request, prompt, tools: ["WebSearch", "WebFetch"] })));

    for (const prompt of ["first", "second"]) {
      const seen = JSON.parse(readFileSync(path.join(dir, `child-${prompt}.json`), "utf8")) as {
        hookSettings: { hooksConfig: { enabled: boolean }; hooks: { BeforeTool: { matcher: string; hooks: { command: string }[] }[] } };
        hookScript: string;
      };
      expect(seen.hookSettings.hooksConfig.enabled).toBe(true);
      expect(seen.hookSettings.hooks.BeforeTool[0]?.matcher).toBe("*");
      expect(seen.hookSettings.hooks.BeforeTool[0]?.hooks[0]?.command).toContain("before-tool.cjs");
      expect(seen.hookScript).toContain("THEORIA_GEMINI_GATE_SOCKET");
    }
    expect(statSync(hook).mtimeMs).toBe(oldTime.getTime());
    expect(statSync(settings).mtimeMs).toBe(oldTime.getTime());
  });

  it("rejects an oversized stream line", async () => {
    stubGemini('process.stdout.write("x".repeat(1024 * 1024 + 1) + "\\n"); setInterval(() => {}, 1000);');
    await expect(client().complete(request)).rejects.toThrow("stream line exceeds");
  });

  it("denies a hook payload larger than 64 KiB", async () => {
    stubGemini(`
const net = require("node:net");
const socket = net.createConnection(process.env.THEORIA_GEMINI_GATE_SOCKET);
let reply = "";
socket.on("data", chunk => reply += chunk);
socket.on("connect", () => socket.end("x".repeat(65537)));
socket.on("close", () => {
  fs.writeFileSync(${JSON.stringify(path.join(dir, "oversize.txt"))}, reply);
  streamMessage("ok");
  process.stdout.write(JSON.stringify({ type: "result", status: "success" }) + "\\n");
});`);
    await client().complete({ ...request, tools: ["WebSearch"] });
    expect(readFileSync(path.join(dir, "oversize.txt"), "utf8")).toBe("");
  });

  it("fails a non-zero call with the CLI's message", async () => {
    stubGemini('process.stdout.write(JSON.stringify({ type: "result", status: "error", error: { message: "not logged in" } }) + "\\n"); process.exit(1);');
    await expect(client().complete(request)).rejects.toThrow("gemini failed: exit 1: not logged in");
  });
});
