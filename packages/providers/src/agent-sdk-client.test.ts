import { spawn } from "node:child_process";
import type { Options } from "@anthropic-ai/claude-agent-sdk";
import type { ModelEvent, Usage } from "@theoria/core";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { AgentSdkClient, MAX_FETCH_TEXT_CHARS, type AgentSdkClientOptions } from "./agent-sdk-client.ts";
import { ModelCallAbortedError } from "./call-guard.ts";

// Stands in for the model process: records what the SDK would launch, then runs a small script instead.
function stubSpawn(script: string) {
  const seen: { args: string[]; env: Record<string, string | undefined> } = { args: [], env: {} };
  const spawnClaudeCodeProcess: NonNullable<Options["spawnClaudeCodeProcess"]> = (options) => {
    seen.args = options.args;
    seen.env = options.env;
    return spawn(process.execPath, ["-e", script], { stdio: ["pipe", "pipe", "pipe"] });
  };
  return { seen, spawnClaudeCodeProcess };
}

// Since 0.3.340 the SDK hands every valued CLI flag over as one `--name=value` argument (it used to be `--name`, `value`).
// Reads that form only; undefined when the flag is missing, and a flag given twice is an error, not a pick.
function flag(args: readonly string[], name: string): string | undefined {
  const values = args.filter((arg) => arg.startsWith(`${name}=`)).map((arg) => arg.slice(name.length + 1));
  if (args.includes(name)) throw new Error(`${name} passed as a separate argument: ${JSON.stringify(args)}`);
  if (values.length > 1) throw new Error(`${name} passed ${values.length} times: ${JSON.stringify(args)}`);
  return values[0];
}

const EXITS_AT_ONCE = "process.exit(3)";
const WRITES_ASSISTANT_USAGE = `process.stdout.write(${JSON.stringify(`${JSON.stringify({
  type: "assistant",
  message: {
    id: "m1",
    type: "message",
    role: "assistant",
    model: "claude-opus-5-5",
    content: [],
    stop_reason: null,
    stop_sequence: null,
    usage: {
      input_tokens: 100,
      cache_read_input_tokens: 20,
      cache_creation_input_tokens: 30,
      output_tokens: 40,
    },
  },
  parent_tool_use_id: null,
  session_id: "session-1",
  uuid: "assistant-1",
})}\n`)});`;
const SILENT_UNTIL_STDIN_CLOSES = "process.stdin.on('end', () => process.exit(0)); process.stdin.resume();";

function client(overrides: Partial<AgentSdkClientOptions> = {}) {
  return new AgentSdkClient({ inactivityTimeoutMs: 10_000, hardTimeoutMs: 10_000, ...overrides });
}

async function callFetchPage(options: Options, url: string) {
  const server = options.mcpServers?.theoria;
  if (!server || !("instance" in server)) throw new Error("theoria MCP server is missing");
  let resolveResult!: (value: unknown) => void;
  const result = new Promise<unknown>((resolve) => { resolveResult = resolve; });
  const transport: Parameters<typeof server.instance.connect>[0] = {
    start: async () => {},
    close: async () => {},
    send: async (message) => { if ("id" in message && message.id === 2) resolveResult(message); },
  };
  await server.instance.connect(transport);
  try {
    const deliver = (message: Parameters<NonNullable<typeof transport.onmessage>>[0]) => transport.onmessage?.(message);
    deliver({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } });
    deliver({ jsonrpc: "2.0", method: "notifications/initialized" });
    deliver({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "fetch_page", arguments: { url } } });
    return await result;
  } finally {
    await server.instance.close();
  }
}

const request = {
  role: "writer" as const,
  system: "sys",
  prompt: "hi",
  effort: "high" as const,
  signal: new AbortController().signal,
};

const parentEnv = { ...process.env };
afterEach(() => {
  for (const name of Object.keys(process.env)) if (!(name in parentEnv)) delete process.env[name];
  Object.assign(process.env, parentEnv);
});

describe("AgentSdkClient", () => {
  it("rejects a fetch_page redirect to loopback before transport reaches it", async () => {
    const stub = stubSpawn(EXITS_AT_ONCE);
    let sdkOptions: Options | undefined;
    const seen: string[] = [];
    await expect(client({
      spawnClaudeCodeProcess: stub.spawnClaudeCodeProcess,
      observeOptions: options => { sdkOptions = options; },
      fetchTransport: async (url) => {
        seen.push(url.href);
        return new Response(null, { status: 302, headers: { location: "http://127.0.0.1/private" } });
      },
    }).complete({ ...request, tools: ["WebFetch"] })).rejects.toThrow();
    if (!sdkOptions) throw new Error("SDK options are missing");
    await expect(callFetchPage(sdkOptions, "https://1.1.1.1/")).resolves.toMatchObject({
      result: { isError: true, content: [{ text: expect.stringContaining("private or loopback") }] },
    });
    expect(seen).toEqual(["https://1.1.1.1/"]);
  });

  it("caps text returned by fetch_page at 100,000 characters", async () => {
    const stub = stubSpawn(EXITS_AT_ONCE);
    let sdkOptions: Options | undefined;
    await expect(client({
      spawnClaudeCodeProcess: stub.spawnClaudeCodeProcess,
      observeOptions: options => { sdkOptions = options; },
      fetchTransport: async () => new Response(`<article>${"x".repeat(MAX_FETCH_TEXT_CHARS + 1)}</article>`),
    }).complete({ ...request, tools: ["WebFetch"] })).rejects.toThrow();
    if (!sdkOptions) throw new Error("SDK options are missing");
    await expect(callFetchPage(sdkOptions, "https://1.1.1.1/")).resolves.toMatchObject({
      result: { content: [{ text: "x".repeat(MAX_FETCH_TEXT_CHARS) }] },
    });
  });

  it.each(["http://127.0.0.1/", "http://10.1.2.3/"])("denies model-chosen WebFetch target %s", async (url) => {
    const stub = stubSpawn(EXITS_AT_ONCE);
    let sdkOptions: Options | undefined;
    await expect(client({ spawnClaudeCodeProcess: stub.spawnClaudeCodeProcess, observeOptions: (options) => { sdkOptions = options; } })
      .complete({ ...request, tools: ["WebFetch"] })).rejects.toThrow();
    const hook = sdkOptions?.hooks?.PreToolUse?.[0]?.hooks[0];
    const input = { hook_event_name: "PreToolUse", tool_name: "WebFetch", tool_input: { url } } as Parameters<NonNullable<typeof hook>>[0];
    await expect(hook?.(input, "unsafe", { signal: request.signal })).resolves.toMatchObject({
      hookSpecificOutput: { permissionDecision: "deny" },
    });
  });
  it("counts the in-process fetch tool as WebFetch and applies the tool cap", async () => {
    const stub = stubSpawn(EXITS_AT_ONCE);
    let sdkOptions: Options | undefined;
    const events: ModelEvent[] = [];
    const c = client({ spawnClaudeCodeProcess: stub.spawnClaudeCodeProcess, observeOptions: options => { sdkOptions = options; } });
    c.events.on("event", event => events.push(event));
    await expect(c.complete({ ...request, tools: ["WebFetch"], canUseTool: () => events.some(event => event.type === "call.tool") ? "tool_cap" : "allow" })).rejects.toThrow();
    const hook = sdkOptions?.hooks?.PreToolUse?.[0]?.hooks[0];
    const input = { hook_event_name: "PreToolUse", tool_name: "mcp__theoria__fetch_page", tool_input: { url: "https://1.1.1.1/" } } as Parameters<NonNullable<typeof hook>>[0];
    await expect(hook?.(input, "fetch-1", { signal: request.signal })).resolves.toEqual({});
    await expect(hook?.(input, "fetch-2", { signal: request.signal })).resolves.toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
    expect(events.filter(event => event.type === "call.tool")).toMatchObject([{ tool: "WebFetch", detail: "https://1.1.1.1/" }]);
  });
  it("strips every API-key variable from the model process environment", async () => {
    process.env.ANTHROPIC_API_KEY = "sk-ant-parent";
    process.env.OPENAI_API_KEY = "sk-openai-parent";
    process.env.ANTHROPIC_AUTH_TOKEN = "token-parent";
    process.env.SOME_VENDOR_API_KEY = "vendor-parent";
    process.env.OPENROUTER_TOKEN = "named-parent";
    process.env.THEORIA_KEEP_ME = "kept";
    const stub = stubSpawn(EXITS_AT_ONCE);

    await expect(client({ apiKeyEnvs: ["OPENROUTER_TOKEN"], spawnClaudeCodeProcess: stub.spawnClaudeCodeProcess }).complete(request)).rejects.toThrow();

    expect(stub.seen.env).not.toHaveProperty("ANTHROPIC_API_KEY");
    expect(stub.seen.env).not.toHaveProperty("OPENAI_API_KEY");
    expect(stub.seen.env).not.toHaveProperty("ANTHROPIC_AUTH_TOKEN");
    expect(stub.seen.env).not.toHaveProperty("SOME_VENDOR_API_KEY");
    expect(stub.seen.env).not.toHaveProperty("OPENROUTER_TOKEN");
    expect(stub.seen.env).toMatchObject({ THEORIA_KEEP_ME: "kept", PATH: process.env.PATH });
  });

  it("runs every role on claude-opus-5-5 unless the request carries a settings model, with the requested effort and schema", async () => {
    const stub = stubSpawn(EXITS_AT_ONCE);
    const schema = z.object({ answer: z.string() });

    await expect(
      client({ spawnClaudeCodeProcess: stub.spawnClaudeCodeProcess }).complete({ ...request, role: "researcher", effort: "max", schema }),
    ).rejects.toThrow();

    const args = stub.seen.args;
    expect(flag(args, "--model")).toBe("claude-opus-5-5");
    expect(flag(args, "--effort")).toBe("max");
    expect(JSON.parse(flag(args, "--json-schema") ?? "null")).toMatchObject({
      type: "object",
      properties: { answer: { type: "string" } },
    });

    const overridden = stubSpawn(EXITS_AT_ONCE);
    await expect(client({ spawnClaudeCodeProcess: overridden.spawnClaudeCodeProcess }).complete({ ...request, model: "claude-test" })).rejects.toThrow();
    expect(flag(overridden.seen.args, "--model")).toBe("claude-test");
    expect(flag(overridden.seen.args, "--effort")).toBe("high");
    expect(flag(overridden.seen.args, "--json-schema")).toBeUndefined();
  });

  it("allows requested web tools and reports the gate's cap or spend reason when denying the next use", async () => {
    const off = stubSpawn(EXITS_AT_ONCE);
    await expect(client({ spawnClaudeCodeProcess: off.spawnClaudeCodeProcess }).complete(request)).rejects.toThrow();
    expect(flag(off.seen.args, "--tools")).toBe("");
    expect(flag(off.seen.args, "--allowedTools")).toBeUndefined();

    const on = stubSpawn(EXITS_AT_ONCE);
    let sdkOptions: Options | undefined;
    const events: ModelEvent[] = [];
    const c = client({
      spawnClaudeCodeProcess: on.spawnClaudeCodeProcess,
      observeOptions: (options) => {
        sdkOptions = options;
      },
    });
    c.events.on("event", (event) => events.push(event));
    let admitted = 0;
    await expect(
      c.complete({ ...request, tools: ["WebSearch", "WebFetch"], canUseTool: () => admitted++ < 1 ? "allow" : "tool_cap" }),
    ).rejects.toThrow();
    expect(flag(on.seen.args, "--tools")).toBe("WebSearch");
    expect(flag(on.seen.args, "--allowedTools")).toBe("WebSearch,mcp__theoria__fetch_page");
    expect(flag(on.seen.args, "--disallowedTools")).toBe("WebFetch");
    expect(sdkOptions?.mcpServers?.theoria).toBeDefined();

    const hook = sdkOptions?.hooks?.PreToolUse?.[0]?.hooks[0];
    expect(sdkOptions?.hooks?.PreToolUse?.[0]?.matcher).toBe("WebSearch|mcp__theoria__fetch_page|WebFetch");
    expect(hook).toBeDefined();
    const input = { hook_event_name: "PreToolUse", tool_name: "WebSearch" } as Parameters<NonNullable<typeof hook>>[0];
    await expect(hook?.(input, "tool-1", { signal: request.signal })).resolves.toEqual({});
    await expect(hook?.(input, "tool-2", { signal: request.signal })).resolves.toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: expect.stringContaining("tool-call cap"),
      },
    });
    expect(events.filter((event) => event.type === "call.tool")).toHaveLength(1);

    const spend = stubSpawn(EXITS_AT_ONCE);
    let spendOptions: Options | undefined;
    await expect(
      client({
        spawnClaudeCodeProcess: spend.spawnClaudeCodeProcess,
        observeOptions: (options) => {
          spendOptions = options;
        },
      }).complete({ ...request, tools: ["WebSearch"], canUseTool: () => "spend" }),
    ).rejects.toThrow();
    const spendHook = spendOptions?.hooks?.PreToolUse?.[0]?.hooks[0];
    await expect(spendHook?.(input, "tool-3", { signal: request.signal })).resolves.toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: expect.stringContaining("token ceiling"),
      },
    });
  });

  it("puts the hook's search query on call.tool; removing toolDetail from the emitted event turns this red", async () => {
    const stub = stubSpawn(EXITS_AT_ONCE);
    let sdkOptions: Options | undefined;
    const events: ModelEvent[] = [];
    const c = client({
      spawnClaudeCodeProcess: stub.spawnClaudeCodeProcess,
      observeOptions: (options) => { sdkOptions = options; },
    });
    c.events.on("event", (event) => events.push(event));
    await expect(c.complete({ ...request, tools: ["WebSearch"] })).rejects.toThrow();

    const hook = sdkOptions?.hooks?.PreToolUse?.[0]?.hooks[0];
    const query = "q".repeat(100);
    const input = {
      hook_event_name: "PreToolUse",
      tool_name: "WebSearch",
      tool_input: { query },
    } as Parameters<NonNullable<typeof hook>>[0];
    await hook?.(input, "tool-detail", { signal: request.signal });

    expect(events).toContainEqual(expect.objectContaining({
      type: "call.tool",
      tool: "WebSearch",
      detail: query.slice(0, 80),
    }));
  });

  it("passes accumulated assistant-turn usage to the tool gate", async () => {
    const stub = stubSpawn(WRITES_ASSISTANT_USAGE);
    let sdkOptions: Options | undefined;
    let gateUsage: Usage | undefined;
    await expect(
      client({
        spawnClaudeCodeProcess: stub.spawnClaudeCodeProcess,
        observeOptions: (options) => {
          sdkOptions = options;
        },
      }).complete({
        ...request,
        tools: ["WebSearch"],
        canUseTool: (_tool, usage) => {
          gateUsage = usage;
          return "allow";
        },
      }),
    ).rejects.toThrow("model process ended without a result");

    const hook = sdkOptions?.hooks?.PreToolUse?.[0]?.hooks[0];
    const input = { hook_event_name: "PreToolUse", tool_name: "WebSearch" } as Parameters<NonNullable<typeof hook>>[0];
    await hook?.(input, "tool-usage", { signal: request.signal });

    expect(gateUsage).toMatchObject({ inputTokens: 150, outputTokens: 40 });
  });

  it("emits cumulative assistant usage while the call is open; removing call.usage emission turns this red", async () => {
    const stub = stubSpawn(WRITES_ASSISTANT_USAGE);
    const c = client({ spawnClaudeCodeProcess: stub.spawnClaudeCodeProcess });
    const events: ModelEvent[] = [];
    c.events.on("event", (event) => events.push(event));

    await expect(c.complete(request)).rejects.toThrow("model process ended without a result");

    expect(events).toContainEqual(expect.objectContaining({
      type: "call.usage",
      role: "writer",
      inputTokens: 150,
      outputTokens: 40,
    }));
  });

  it("aborts a call whose model process goes quiet for the inactivity timeout", async () => {
    const stub = stubSpawn(SILENT_UNTIL_STDIN_CLOSES);
    const c = client({ inactivityTimeoutMs: 100, spawnClaudeCodeProcess: stub.spawnClaudeCodeProcess });
    const events: ModelEvent[] = [];
    c.events.on("event", (event) => events.push(event));

    await expect(c.complete(request)).rejects.toMatchObject({ name: "ModelCallAbortedError", reason: "inactivity" });
    expect(events.at(-1)).toMatchObject({ type: "call.failed", role: "writer", error: expect.stringContaining("inactivity") });
  });

  it("aborts a call at the hard ceiling", async () => {
    const stub = stubSpawn(SILENT_UNTIL_STDIN_CLOSES);
    const c = client({ inactivityTimeoutMs: 1_000, hardTimeoutMs: 100, spawnClaudeCodeProcess: stub.spawnClaudeCodeProcess });

    await expect(c.complete(request)).rejects.toMatchObject({ reason: "ceiling" });
  });

  it("aborts when the caller's signal fires", async () => {
    const stub = stubSpawn(SILENT_UNTIL_STDIN_CLOSES);
    const controller = new AbortController();
    const pending = client({ spawnClaudeCodeProcess: stub.spawnClaudeCodeProcess }).complete({ ...request, signal: controller.signal });
    setTimeout(() => controller.abort(), 50);

    await expect(pending).rejects.toBeInstanceOf(ModelCallAbortedError);
    await expect(pending).rejects.toMatchObject({ reason: "caller" });
  });
});
