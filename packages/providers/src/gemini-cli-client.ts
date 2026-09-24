import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import os from "node:os";
import path from "node:path";
import type { ModelEvent, ModelEvents, Usage } from "@theoria/core";
import { z, type ZodType } from "zod";
import { runCall, type CallGuard, type CallLimits } from "./call-guard.ts";
import { childEnv, outputSchema } from "./child-env.ts";
import type { CompleteRequest, Completion, ModelClient, WebTool } from "./model-client.ts";
import { publicAddress } from "./page-fetch.ts";

/** The stable Pro model on a Google subscription; a per-role model is a settings override. */
export const GEMINI_MODEL = "gemini-2.5-pro";

const StreamEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("message"), role: z.string(), content: z.string() }),
  z.object({ type: z.literal("tool_use"), tool_name: z.string(), parameters: z.record(z.string(), z.unknown()).optional() }),
  z.object({ type: z.literal("result"), status: z.string(), stats: z.object({ input_tokens: z.number().nonnegative().optional(), output_tokens: z.number().nonnegative().optional(), total_tokens: z.number().nonnegative().optional() }).optional(), error: z.object({ message: z.string() }).optional() }),
]);

const GEMINI_ENV = ["GOOGLE_GENAI_USE_VERTEXAI", "GOOGLE_GEMINI_BASE_URL", "GOOGLE_APPLICATION_CREDENTIALS", "GOOGLE_CLOUD_PROJECT"];
const MAX_HOOK_BYTES = 65_536;
const MAX_STREAM_LINE = 1024 * 1024;

function parseResponse(role: CompleteRequest<unknown>["role"], response: string): unknown {
  const fenced = /^\s*```(?:json)?\s*\n?([\s\S]*?)\n?```\s*$/i.exec(response);
  try {
    return JSON.parse(fenced?.[1] ?? response);
  } catch (err) {
    throw new Error(`gemini returned an invalid response for the ${role} role: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
  }
}

const HOOK_SCRIPT = `
const net = require("node:net");
let input = "";
process.stdin.setEncoding("utf8").on("data", chunk => {
  input += chunk;
  if (input.length > 65536) { process.stderr.write("Theoria tool gate input is too large"); process.exit(2); }
}).on("end", () => {
  const socket = net.createConnection(process.env.THEORIA_GEMINI_GATE_SOCKET);
  let reply = "";
  socket.setTimeout(5000, () => socket.destroy(new Error("tool gate timed out")));
  socket.on("connect", () => socket.end(input));
  socket.setEncoding("utf8").on("data", chunk => {
    reply += chunk;
    if (reply.length > 65536) { process.stderr.write("Theoria tool gate reply is too large"); process.exit(2); }
  }).on("end", () => {
    try { JSON.parse(reply); process.stdout.write(reply); }
    catch { process.stderr.write("Theoria tool gate returned no decision"); process.exitCode = 2; }
  });
  socket.on("error", () => { process.stderr.write("Theoria tool gate is unavailable"); process.exitCode = 2; });
});
`;

function shellQuote(value: string): string {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

function writeIfChanged(file: string, content: string): void {
  try {
    if (readFileSync(file, "utf8") === content) return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, content);
    renameSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
}

/** One isolated Gemini CLI process per call, with a local BeforeTool gate for requested web tools. */
export class GeminiCliClient implements ModelClient {
  readonly events: ModelEvents = new EventEmitter<{ event: [ModelEvent] }>();
  readonly #limits: CallLimits;
  readonly #apiKeyEnvs: readonly string[];
  readonly #dataDir: string;

  constructor(limits: CallLimits, apiKeyEnvs: readonly string[], dataDir: string) {
    this.#limits = limits;
    this.#apiKeyEnvs = apiKeyEnvs;
    this.#dataDir = dataDir;
  }

  complete(request: CompleteRequest<never> & { schema?: undefined }): Promise<Completion<string>>;
  complete<T>(request: CompleteRequest<T> & { schema: ZodType<T> }): Promise<Completion<T>>;
  complete<T>(request: CompleteRequest<T>): Promise<Completion<T | string>> {
    return runCall(this.events, request, this.#limits, async (guard, callId) => {
      const dir = mkdtempSync(path.join(os.tmpdir(), "theoria-gemini-"));
      const cwd = path.join(this.#dataDir, "gemini");
      const pendingTools: { tool: WebTool; detail?: string }[] = [];
      let server: Server | undefined;
      try {
        mkdirSync(cwd, { recursive: true, mode: 0o700 });
        const policy = path.join(dir, "web-policy.toml");
        writeFileSync(policy, (["WebSearch", "WebFetch"] as const).map((tool) =>
          `[[rule]]\ntoolName = "${tool === "WebSearch" ? "google_web_search" : "web_fetch"}"\ndecision = "${request.tools?.includes(tool) ? "allow" : "deny"}"\npriority = 100\n`,
        ).join("\n"));
        {
          const socketPath = path.join(dir, "gate.sock");
          const hookPath = path.join(cwd, "before-tool.cjs");
          writeIfChanged(hookPath, HOOK_SCRIPT);
          mkdirSync(path.join(cwd, ".gemini"), { recursive: true });
          writeIfChanged(path.join(cwd, ".gemini", "settings.json"), JSON.stringify({
            hooksConfig: { enabled: true, disabled: [] },
            hooks: { BeforeTool: [{ matcher: "*", hooks: [{
              name: "theoria-web-gate", type: "command",
              command: `${shellQuote(process.execPath)} ${shellQuote(hookPath)}`,
              timeout: 10000,
            }] }] },
          }));
          server = createServer({ allowHalfOpen: true }, (connection) => {
            let input = "";
            connection.setEncoding("utf8").on("data", (chunk: string) => {
              input += chunk;
              if (input.length > MAX_HOOK_BYTES) connection.destroy();
            }).on("end", async () => {
              try {
                const hook = z.object({ tool_name: z.string(), tool_input: z.record(z.string(), z.unknown()).optional() }).parse(JSON.parse(input));
                const tool: WebTool | undefined = hook.tool_name === "google_web_search" ? "WebSearch" : hook.tool_name === "web_fetch" ? "WebFetch" : undefined;
                let publicUrl = true;
                if (tool === "WebFetch") {
                  try {
                    const prompt = hook.tool_input?.prompt;
                    const urls = typeof prompt === "string" ? [...prompt.matchAll(/https?:\/\/\S+/gi)].map(([url]) => url) : hook.tool_input?.urls ?? hook.tool_input?.url;
                    const targets = Array.isArray(urls) ? urls : [urls];
                    if (!targets.length || targets.some((url) => typeof url !== "string")) throw new Error("missing URL");
                    for (const url of targets as string[]) await publicAddress(new URL(url));
                  } catch { publicUrl = false; }
                }
                const decision = publicUrl && tool && request.tools?.includes(tool) ? request.canUseTool?.(tool, { inputTokens: 0, outputTokens: 0, costUsdEstimate: 0 }) ?? "allow" : "tool_cap";
                const observed = pendingTools.shift();
                if (decision === "allow" && tool) {
                  const detail = observed?.tool === tool ? observed.detail : hook.tool_input?.query ?? hook.tool_input?.url;
                  this.events.emit("event", { type: "call.tool", callId, role: request.role, tool, ...(typeof detail === "string" ? { detail: detail.slice(0, 80) } : {}) });
                }
                connection.end(JSON.stringify(decision === "allow" ? { decision: "allow" } : {
                  decision: "deny", reason: !publicUrl ? "Web fetch requires public http(s) URLs." : !tool ? "Only web tools are available." : decision === "spend"
                    ? "The run's token ceiling was reached. Answer with the claims you have."
                    : "The run's tool-call cap was reached. Answer with the claims you have.",
                }));
              } catch {
                connection.end(JSON.stringify({ decision: "deny", reason: "Theoria could not check this web tool." }));
              }
            });
          });
          await new Promise<void>((resolve, reject) => server!.once("error", reject).listen(socketPath, resolve));
        }
        const schemaInstruction = request.schema
          ? `\n\nReturn only JSON matching this JSON Schema:\n${JSON.stringify(outputSchema(request.schema))}`
          : "";
        const args = ["--output-format", "stream-json", "--skip-trust", "--policy", policy, "-m", request.model ?? GEMINI_MODEL, "--prompt", ""];
        const { response, usage } = await this.#run(args, `${request.system}\n\n${request.prompt}${schemaInstruction}`, cwd, guard, request.role, callId, pendingTools, path.join(dir, "gate.sock"));
        if (!request.schema) return { output: response, usage };
        try {
          return { output: request.schema.parse(parseResponse(request.role, response)), usage };
        } catch (err) {
          if (err instanceof Error && err.message.startsWith("gemini returned an invalid response")) throw err;
          throw new Error(`gemini returned an invalid response for the ${request.role} role: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
        }
      } finally {
        if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }

  #run(args: string[], stdin: string, cwd: string, guard: CallGuard, role: CompleteRequest<unknown>["role"], callId: string, pendingTools: { tool: WebTool; detail?: string }[], socketPath?: string): Promise<{ response: string; usage: Usage }> {
    return new Promise((resolve, reject) => {
      const env = childEnv(process.env, [...this.#apiKeyEnvs, ...GEMINI_ENV]);
      env.GOOGLE_GENAI_USE_GCA = "true";
      if (socketPath) env.THEORIA_GEMINI_GATE_SOCKET = socketPath;
      else delete env.THEORIA_GEMINI_GATE_SOCKET;
      const child = spawn("gemini", args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
      let forceKill: NodeJS.Timeout | undefined;
      const onAbort = () => {
        child.kill("SIGTERM");
        forceKill = setTimeout(() => child.kill("SIGKILL"), 5_000);
        forceKill.unref();
      };
      guard.controller.signal.addEventListener("abort", onAbort, { once: true });
      let deltas = "";
      let result: z.infer<typeof StreamEventSchema> | undefined;
      let stderr = "";
      let stdoutBuffer = "";
      let streamError: Error | undefined;
      child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr = (stderr + chunk).slice(-4096); });
      const onLine = (line: string) => {
        let parsed: unknown;
        try { parsed = JSON.parse(line); } catch { return; }
        const event = StreamEventSchema.safeParse(parsed);
        if (!event.success) return;
        const value = event.data;
        if (value.type === "message" && value.role === "assistant") {
          deltas += value.content;
          if (value.content) this.events.emit("event", { type: "call.text", callId, text: value.content });
        } else if (value.type === "tool_use" && (value.tool_name === "google_web_search" || value.tool_name === "web_fetch")) {
          const detail = value.parameters?.query ?? value.parameters?.url;
          pendingTools.push({ tool: value.tool_name === "google_web_search" ? "WebSearch" : "WebFetch", ...(typeof detail === "string" ? { detail: detail.slice(0, 80) } : {}) });
          deltas = "";
        } else if (value.type === "result") {
          result = value;
        }
      };
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
        guard.touch();
        if (streamError) return;
        stdoutBuffer += chunk;
        let end: number;
        while ((end = stdoutBuffer.indexOf("\n")) >= 0) {
          const line = stdoutBuffer.slice(0, end);
          if (line.length > MAX_STREAM_LINE) break;
          stdoutBuffer = stdoutBuffer.slice(end + 1);
          onLine(line);
        }
        if (stdoutBuffer.length > MAX_STREAM_LINE || end >= 0) {
          streamError = new Error(`gemini stream line exceeds ${MAX_STREAM_LINE} bytes`);
          child.kill("SIGTERM");
          forceKill = setTimeout(() => child.kill("SIGKILL"), 5_000);
          forceKill.unref();
        }
      });
      child.stdin.on("error", () => {});
      child.stdin.end(stdin, "utf8");
      child.once("error", (err) => {
        clearTimeout(forceKill);
        guard.controller.signal.removeEventListener("abort", onAbort);
        reject(err);
      });
      child.once("close", (code, signal) => {
        clearTimeout(forceKill);
        guard.controller.signal.removeEventListener("abort", onAbort);
        if (streamError) return reject(streamError);
        const ended = result;
        if (code !== 0 || !ended || ended.type !== "result" || ended.status !== "success") {
          const message = ended?.type === "result" ? ended.error?.message : undefined;
          return reject(new Error(`gemini failed: exit ${code ?? signal}${message || stderr.trim() ? `: ${message ?? stderr.trim().split("\n").at(-1)}` : ""}`));
        }
        const inputTokens = Math.trunc(ended.stats?.input_tokens ?? 0);
        const usage: Usage = {
          inputTokens,
          outputTokens: Math.trunc(ended.stats?.total_tokens === undefined ? ended.stats?.output_tokens ?? 0 : Math.max(0, ended.stats.total_tokens - (ended.stats.input_tokens ?? 0))),
          costUsdEstimate: 0,
        };
        this.events.emit("event", { type: "call.usage", callId, role, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens });
        const answer = deltas;
        if (!answer) return reject(new Error(`gemini returned an invalid response for the ${role} role: the stream has no assistant message`));
        resolve({ response: answer, usage });
      });
    });
  }
}
