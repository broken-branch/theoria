import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { CriticSchema, IntakeSchema, type ModelEvent } from "@theoria/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { CODEX_MODEL, CodexExecClient } from "./codex-exec-client.ts";

// A `codex` on PATH that records its argv and environment, reads the prompt from stdin, then runs `body` with
// `args`, `prompt` and the `--output-last-message`/`--output-schema` paths in scope.
function stubCodex(body: string) {
  const script = path.join(dir, "stub.js");
  writeFileSync(
    script,
    `const fs = require("node:fs");
const args = process.argv.slice(2);
const answerFile = args[args.indexOf("--output-last-message") + 1];
const schemaFile = args.includes("--output-schema") ? args[args.indexOf("--output-schema") + 1] : undefined;
const schema = schemaFile ? JSON.parse(fs.readFileSync(schemaFile, "utf8")) : undefined;
fs.writeFileSync(${JSON.stringify(path.join(dir, "seen.json"))}, JSON.stringify({ args, env: process.env, schema, globalAgents: fs.existsSync(require("node:path").join(process.env.CODEX_HOME, "AGENTS.md")) }));
let prompt = "";
process.stdin.setEncoding("utf8").on("data", (chunk) => (prompt += chunk)).on("end", () => { ${body} });`,
  );
  const bin = path.join(dir, "codex");
  writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
  chmodSync(bin, 0o755);
  process.env.PATH = `${dir}${path.delimiter}${process.env.PATH ?? ""}`;
  return {
    get seen() {
      return JSON.parse(readFileSync(path.join(dir, "seen.json"), "utf8")) as { args: string[]; env: Record<string, string>; schema?: unknown; globalAgents: boolean };
    },
  };
}

// Answers the way codex does: the JSONL on stdout, the final message in the `--output-last-message` file — JSON only under a schema.
const ANSWERS = `
const answer = schemaFile ? JSON.stringify({ answer: "yes: " + prompt.trim() }) : "prose: " + prompt.trim();
process.stdout.write(JSON.stringify({ type: "thread.started", thread_id: "t1" }) + "\\n");
process.stdout.write(JSON.stringify({ type: "item.completed", item: { id: "i1", type: "agent_message", text: answer } }) + "\\n");
process.stdout.write(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 120, cached_input_tokens: 20, output_tokens: 30 } }) + "\\n");
fs.writeFileSync(answerFile, answer);
process.exit(0);`;
const SILENT = "setInterval(() => {}, 1000);";

let dir: string;
const parentEnv = { ...process.env };
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "theoria-codex-stub-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  for (const name of Object.keys(process.env)) if (!(name in parentEnv)) delete process.env[name];
  Object.assign(process.env, parentEnv);
});

const client = (limits = { inactivityTimeoutMs: 10_000, hardTimeoutMs: 10_000 }, apiKeyEnvs: readonly string[] = []) =>
  new CodexExecClient(limits, apiKeyEnvs);
const request = { role: "critic" as const, system: "sys", prompt: "hi", effort: "max" as const, signal: new AbortController().signal };

describe("CodexExecClient", () => {
  it("rejects an answer file one byte over its cap", async () => {
    stubCodex('fs.writeFileSync(answerFile, "x".repeat(2 * 1024 * 1024 + 1)); process.exit(0);');
    await expect(client().complete(request)).rejects.toThrow("codex answer exceeds 2097152 bytes");
  });

  it("rejects a JSONL line one byte over its cap", async () => {
    stubCodex('process.on("SIGTERM", () => {}); process.stdout.write("x".repeat(1024 * 1024 + 1) + "\\n"); setInterval(() => {}, 1000);');
    const started = Date.now();
    await expect(client().complete(request)).rejects.toThrow("codex stream line exceeds 1048576 bytes");
    expect(Date.now() - started).toBeLessThan(6_000);
  }, 7_000);
  it("runs a structured call on pinned argv, the system and prompt on stdin, and parses the answer file through the schema", async () => {
    const stub = stubCodex(ANSWERS);
    const c = client();
    const events: ModelEvent[] = [];
    c.events.on("event", (event) => events.push(event));

    const completion = await c.complete({ ...request, schema: z.object({ answer: z.string() }) });

    expect(completion.output).toEqual({ answer: "yes: sys\n\nhi" });
    expect(completion.usage).toEqual({ inputTokens: 120, outputTokens: 30, costUsdEstimate: 0 });
    const { args } = stub.seen;
    expect(args.slice(0, 2)).toEqual(["exec", "--json"]);
    expect(args.slice(args.indexOf("-m"), args.indexOf("-m") + 2)).toEqual(["-m", CODEX_MODEL]);
    expect(args).toContain("model_reasoning_effort=max");
    expect(args).toContain("--ignore-user-config");
    expect(args).toContain('web_search="disabled"');
    expect(args.filter((arg) => arg === "--disable")).toHaveLength(5);
    expect(args).toContain("shell_tool");
    expect(args).toContain("unified_exec");
    expect(stub.seen.env.CODEX_HOME).toMatch(/theoria-codex-.*codex-home/);
    expect(stub.seen.globalAgents).toBe(false);
    expect(args.slice(args.indexOf("--sandbox"), args.indexOf("--sandbox") + 2)).toEqual(["--sandbox", "read-only"]);
    expect(args.at(-1)).toBe("-");
    expect(stub.seen.schema).toMatchObject({
      type: "object",
      properties: { answer: { type: "string" } },
    });
    expect(events.map((event) => event.type)).toEqual(["call.started", "call.text", "call.usage", "call.finished"]);
    expect(events[2]).toMatchObject({ role: "critic", inputTokens: 120, outputTokens: 30 });
    expect(events[3]).toMatchObject({ role: "critic", usage: { inputTokens: 120, outputTokens: 30 } });
  });

  it("round-trips the strict intake schema and removes its optional null", async () => {
    const stub = stubCodex('fs.writeFileSync(answerFile, JSON.stringify({ questions: [], tree: ["one"], tier: "standard", criteria: null })); process.exit(0);');
    const result = await client().complete({ ...request, role: "intake", schema: IntakeSchema });
    expect(result.output).toEqual({ questions: [], tree: ["one"], tier: "standard" });
    expect(stub.seen.schema).toMatchObject({ required: ["questions", "tree", "tier", "criteria"], properties: { criteria: { anyOf: [{ type: "array" }, { type: "null" }] } } });
  });

  it("round-trips the strict critic schema and removes a nested optional null", async () => {
    const stub = stubCodex('fs.writeFileSync(answerFile, JSON.stringify({ objections: [{ target: { option: "A", criterion: null }, objection: "Risk", evidence_to_settle: "Evidence" }] })); process.exit(0);');
    const result = await client().complete({ ...request, schema: CriticSchema });
    expect(result.output).toEqual({ objections: [{ target: { option: "A" }, objection: "Risk", evidence_to_settle: "Evidence" }] });
    expect(stub.seen.schema).toMatchObject({ properties: { objections: { items: { properties: { target: { properties: { criterion: { anyOf: [{ type: "string" }, { type: "null" }] } } } } } } } });
  });

  it("recovers from a retryable error event and keeps its message on a nonzero exit", async () => {
    stubCodex('process.stdout.write(JSON.stringify({ type: "error", message: "retrying" }) + "\\n"); fs.writeFileSync(answerFile, "ok"); process.exit(0);');
    await expect(client().complete(request)).resolves.toMatchObject({ output: "ok" });
    stubCodex('process.stdout.write(JSON.stringify({ type: "error", message: "stream broke" }) + "\\n"); process.exit(1);');
    await expect(client().complete(request)).rejects.toThrow("exit 1: stream broke");
  });

  it("returns prose without a schema and takes the request's model over the default", async () => {
    const stub = stubCodex(ANSWERS);
    const completion = await client().complete({ ...request, effort: "low", model: "gpt-test" });
    expect(completion.output).toBe("prose: sys\n\nhi");
    expect(stub.seen.args).not.toContain("--output-schema");
    expect(stub.seen.args.slice(stub.seen.args.indexOf("-m"), stub.seen.args.indexOf("-m") + 2)).toEqual(["-m", "gpt-test"]);
    expect(stub.seen.args).toContain("model_reasoning_effort=low");
  });

  it("strips every API-key variable from the codex process environment", async () => {
    process.env.ANTHROPIC_API_KEY = "sk-ant-parent";
    process.env.OPENAI_API_KEY = "sk-openai-parent";
    process.env.ANTHROPIC_AUTH_TOKEN = "token-parent";
    process.env.SOME_VENDOR_API_KEY = "vendor-parent";
    process.env.OPENROUTER_TOKEN = "named-parent";
    process.env.THEORIA_KEEP_ME = "kept";
    const stub = stubCodex(ANSWERS);

    await client(undefined, ["OPENROUTER_TOKEN"]).complete(request);

    expect(stub.seen.env).not.toHaveProperty("ANTHROPIC_API_KEY");
    expect(stub.seen.env).not.toHaveProperty("OPENAI_API_KEY");
    expect(stub.seen.env).not.toHaveProperty("ANTHROPIC_AUTH_TOKEN");
    expect(stub.seen.env).not.toHaveProperty("SOME_VENDOR_API_KEY");
    expect(stub.seen.env).not.toHaveProperty("OPENROUTER_TOKEN");
    expect(stub.seen.env).toMatchObject({ THEORIA_KEEP_ME: "kept", PATH: process.env.PATH });
  });

  it("aborts a call whose codex process goes quiet for the inactivity timeout", async () => {
    stubCodex(SILENT);
    const c = client({ inactivityTimeoutMs: 100, hardTimeoutMs: 10_000 });
    const events: ModelEvent[] = [];
    c.events.on("event", (event) => events.push(event));

    await expect(c.complete(request)).rejects.toMatchObject({ name: "ModelCallAbortedError", reason: "inactivity" });
    expect(events.at(-1)).toMatchObject({ type: "call.failed", role: "critic", error: expect.stringContaining("inactivity") });
  });

  it("enables live search, counts each JSONL search once, and returns prior research after a cap overage", async () => {
    const stub = stubCodex(`
process.stdout.write(JSON.stringify({ type: "item.completed", item: { id: "answer", type: "agent_message", text: "first claim" } }) + "\\n");
process.stdout.write(JSON.stringify({ type: "item.started", item: { id: "search-1", type: "web_search", query: "first" } }) + "\\n");
process.stdout.write(JSON.stringify({ type: "item.completed", item: { id: "search-1", type: "web_search", query: "first" } }) + "\\n");
process.stdout.write(JSON.stringify({ type: "item.started", item: { id: "search-2", type: "web_search", query: "second" } }) + "\\n");
setInterval(() => {}, 1000);`);
    const c = client();
    const events: ModelEvent[] = [];
    c.events.on("event", event => events.push(event));
    const completion = await c.complete({ ...request, role: "researcher", tools: ["WebSearch", "WebFetch"], canUseTool: () => events.filter(event => event.type === "call.tool").length < 1 ? "allow" : "tool_cap" });
    expect(stub.seen.args).toContain('web_search="live"');
    expect(stub.seen.args).toContain("shell_tool");
    expect(stub.seen.args).toContain("unified_exec");
    expect(completion.output).toBe("first claim");
    expect(events.filter(event => event.type === "call.tool")).toMatchObject([
      { tool: "WebSearch", detail: "first" },
    ]);
    expect(events.filter(event => event.type === "call.text")).toMatchObject([{ text: "first claim" }]);
  });

  it("returns empty structured research when the last streamed answer is prose at the cap", async () => {
    stubCodex(`
process.stdout.write(JSON.stringify({ type: "item.completed", item: { id: "commentary", type: "agent_message", text: "Let me look this up" } }) + "\\n");
process.stdout.write(JSON.stringify({ type: "item.started", item: { id: "search-1", type: "web_search" } }) + "\\n");
process.stdout.write(JSON.stringify({ type: "item.started", item: { id: "search-2", type: "web_search" } }) + "\\n");
setInterval(() => {}, 1000);`);
    let used = 0;
    const c = client();
    const events: ModelEvent[] = [];
    c.events.on("event", event => events.push(event));
    const result = await c.complete({
      ...request, role: "researcher", tools: ["WebSearch"], schema: z.object({ claims: z.array(z.unknown()) }),
      canUseTool: () => used++ < 1 ? "allow" : "tool_cap",
    });
    expect(result.output).toEqual({ claims: [] });
    expect(events.at(-1)?.type).toBe("call.finished");
  });

  it("fails the call with codex's exit when it ends without an answer", async () => {
    stubCodex('process.stderr.write("not logged in\\n"); process.exit(1);');
    await expect(client().complete(request)).rejects.toThrow("codex exec failed: exit 1: not logged in");
  });

  it("records zero usage when codex completes without a usage event", async () => {
    stubCodex('fs.writeFileSync(answerFile, "plain"); process.exit(0);');

    await expect(client().complete(request)).resolves.toMatchObject({
      output: "plain",
      usage: { inputTokens: 0, outputTokens: 0, costUsdEstimate: 0 },
    });
  });

  it("force-kills a child that ignores SIGTERM after an abort", async () => {
    stubCodex("process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);");

    const started = Date.now();
    await expect(client({ inactivityTimeoutMs: 50, hardTimeoutMs: 10_000 }).complete(request)).rejects.toMatchObject({ reason: "inactivity" });
    expect(Date.now() - started).toBeLessThan(6_000);
  }, 7_000);
});
