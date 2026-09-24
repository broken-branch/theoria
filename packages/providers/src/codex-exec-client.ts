import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, fstatSync, symlinkSync, writeFileSync, closeSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ModelEvent, ModelEvents, Usage } from "@theoria/core";
import { z, type ZodType } from "zod";
import { runCall, type CallGuard, type CallLimits } from "./call-guard.ts";
import { childEnv, codexOutputSchema, stripCodexNulls } from "./child-env.ts";
import type { CompleteRequest, Completion, ModelClient } from "./model-client.ts";

/** The default on the ChatGPT subscription; a per-role model is a settings override. */
export const CODEX_MODEL = "gpt-6-luna";
export const MAX_CODEX_ANSWER_BYTES = 2 * 1024 * 1024;
export const MAX_CODEX_STREAM_LINE_BYTES = 1024 * 1024;

function readAnswer(file: string): string {
  if (!existsSync(file)) return "";
  const fd = openSync(file, "r");
  try {
    if (fstatSync(fd).size > MAX_CODEX_ANSWER_BYTES) throw new Error(`codex answer exceeds ${MAX_CODEX_ANSWER_BYTES} bytes`);
    return readFileSync(fd, "utf8");
  } finally { closeSync(fd); }
}

/** `codex exec --json` events the adapter reads; everything else on stdout is progress. */
const CodexEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.enum(["item.started", "item.completed"]), item: z.object({ id: z.string().optional(), type: z.string(), text: z.string().optional(), query: z.string().optional() }) }),
  z.object({
    type: z.literal("turn.completed"),
    usage: z.object({ input_tokens: z.number().int().nonnegative(), output_tokens: z.number().int().nonnegative() }),
  }),
  z.object({ type: z.literal("turn.failed"), error: z.object({ message: z.string() }) }),
  z.object({ type: z.literal("error"), message: z.string() }),
]);

/**
 * The second `ModelClient`: one `codex exec` process per call on the ChatGPT subscription. The system prompt and
 * the prompt travel on stdin (`codex exec` has no system flag; v1 hit `E2BIG` on argv); argv is fixed flags and
 * bounded values; the result is read from `--output-last-message` (or the last streamed answer on a cap stop).
 */
export class CodexExecClient implements ModelClient {
  readonly events: ModelEvents = new EventEmitter<{ event: [ModelEvent] }>();
  readonly #limits: CallLimits;
  readonly #apiKeyEnvs: readonly string[];

  constructor(limits: CallLimits, apiKeyEnvs: readonly string[] = []) {
    this.#limits = limits;
    this.#apiKeyEnvs = apiKeyEnvs;
  }

  complete(request: CompleteRequest<never> & { schema?: undefined }): Promise<Completion<string>>;
  complete<T>(request: CompleteRequest<T> & { schema: ZodType<T> }): Promise<Completion<T>>;
  complete<T>(request: CompleteRequest<T>): Promise<Completion<T | string>> {
    return runCall(this.events, request, this.#limits, async (guard, callId) => {
      // The call's working directory: holds the schema and the answer, and keeps codex out of any real project.
      const dir = mkdtempSync(path.join(os.tmpdir(), "theoria-codex-"));
      try {
        const answerFile = path.join(dir, "last-message.txt");
        const schemaFile = path.join(dir, "output-schema.json");
        const schema = request.schema ? codexOutputSchema(request.schema) : undefined;
        if (schema) writeFileSync(schemaFile, JSON.stringify(schema));
        // A separate Codex home suppresses the user's global AGENTS.md while keeping subscription auth.
        const codexHome = path.join(dir, "codex-home");
        const authFile = path.join(process.env.CODEX_HOME ?? path.join(os.homedir(), ".codex"), "auth.json");
        mkdirSync(codexHome);
        if (existsSync(authFile)) symlinkSync(authFile, path.join(codexHome, "auth.json"));
        const args = [
          "exec",
          "--json",
          "--color",
          "never",
          "--ephemeral",
          "--ignore-user-config",
          "--disable", "shell_tool",
          "--disable", "unified_exec",
          "--disable", "apps",
          "--disable", "browser_use",
          "--disable", "computer_use",
          "--skip-git-repo-check",
          "--sandbox",
          "read-only",
          "-C",
          dir,
          "-m",
          request.model ?? CODEX_MODEL,
          "-c",
          `model_reasoning_effort=${request.effort}`,
          "-c",
          `web_search="${request.tools?.length ? "live" : "disabled"}"`,
          "--output-last-message",
          answerFile,
          ...(request.schema ? ["--output-schema", schemaFile] : []),
          "-",
        ];
        const { usage, failure, capReason, lastText } = await this.#run(callId, request, args, `${request.system}\n\n${request.prompt}`, guard, codexHome);
        if (failure) throw new Error(`codex exec failed: ${failure}`);
        const answer = readAnswer(answerFile) || lastText;
        const measured = usage ?? { inputTokens: 0, outputTokens: 0, costUsdEstimate: 0 };
        if (capReason && request.role === "researcher" && request.schema) {
          try {
            if (answer) return { output: request.schema.parse(stripCodexNulls(JSON.parse(answer), schema!)), usage: measured };
          } catch {
            // The last streamed message can be prose commentary, before Codex writes a structured answer.
          }
          return { output: request.schema.parse({ claims: [] }), usage: measured };
        }
        if (!answer) throw new Error(`codex exec stopped${capReason ? ` at ${capReason}` : ""} without an answer`);
        return {
          output: request.schema ? request.schema.parse(stripCodexNulls(JSON.parse(answer), schema!)) : answer,
          usage: measured,
        };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }

  /** Runs the process to its end, reading its JSONL as it comes; the guard's abort kills it. */
  #run(callId: string, request: CompleteRequest<unknown>, args: string[], stdin: string, guard: CallGuard, codexHome: string) {
    return new Promise<{ usage: Usage | undefined; failure: string | undefined; capReason: string | undefined; lastText: string | undefined }>((resolve, reject) => {
      const child = spawn("codex", args, { env: { ...childEnv(process.env, this.#apiKeyEnvs), CODEX_HOME: codexHome }, stdio: ["pipe", "pipe", "pipe"] });
      let forceKill: NodeJS.Timeout | undefined;
      const onAbort = () => {
        child.kill("SIGTERM");
        forceKill = setTimeout(() => child.kill("SIGKILL"), 5_000);
        forceKill.unref();
      };
      guard.controller.signal.addEventListener("abort", onAbort, { once: true });
      let usage: Usage | undefined;
      let failure: string | undefined;
      let lastError: string | undefined;
      let stderr = "";
      let capReason: string | undefined;
      let lastText: string | undefined;
      const seenSearches = new Set<string>();
      child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
        stderr = (stderr + chunk).slice(-4096);
      });
      let streamError: Error | undefined;
      let streamBuffer = Buffer.alloc(0);
      const onLine = (line: string) => {
        if (streamError) return;
        guard.touch();
        let event: unknown;
        try {
          event = JSON.parse(line);
        } catch {
          return;
        }
        const parsed = CodexEventSchema.safeParse(event);
        if (!parsed.success) return;
        const codexEvent = parsed.data;
        if (codexEvent.type === "item.started" || codexEvent.type === "item.completed") {
          if (codexEvent.item.type === "web_search" && request.tools?.length) {
            const id = codexEvent.item.id;
            if (!capReason && (!id || !seenSearches.has(id))) {
              if (id) seenSearches.add(id);
              const decision = request.canUseTool?.("WebSearch", usage ?? { inputTokens: 0, outputTokens: 0, costUsdEstimate: 0 }) ?? "allow";
              if (decision !== "allow") {
                capReason = decision === "spend" ? "token ceiling" : "tool-call cap";
                child.kill("SIGTERM");
                forceKill = setTimeout(() => child.kill("SIGKILL"), 5_000);
                forceKill.unref();
              } else {
                this.events.emit("event", { type: "call.tool", callId, role: request.role, tool: "WebSearch", ...(codexEvent.item.query ? { detail: codexEvent.item.query.slice(0, 80) } : {}) });
              }
            }
          }
          if (codexEvent.type === "item.completed" && codexEvent.item.type === "agent_message" && codexEvent.item.text) {
            lastText = codexEvent.item.text;
            this.events.emit("event", { type: "call.text", callId, text: codexEvent.item.text });
          }
        } else if (codexEvent.type === "turn.completed") {
          usage = { inputTokens: codexEvent.usage.input_tokens, outputTokens: codexEvent.usage.output_tokens, costUsdEstimate: 0 };
          this.events.emit("event", {
            type: "call.usage",
            callId,
            role: request.role,
            inputTokens: usage.inputTokens,
            outputTokens: usage.outputTokens,
          });
        } else if (codexEvent.type === "turn.failed") {
          failure = codexEvent.error.message;
        } else if (codexEvent.type === "error") {
          lastError = codexEvent.message;
        }
      };
      child.stdout.on("data", (chunk: Buffer) => {
        if (streamError) return;
        streamBuffer = Buffer.concat([streamBuffer, chunk]);
        let end: number;
        while ((end = streamBuffer.indexOf(10)) >= 0) {
          if (end > MAX_CODEX_STREAM_LINE_BYTES) break;
          onLine(streamBuffer.subarray(0, end).toString("utf8"));
          streamBuffer = streamBuffer.subarray(end + 1);
        }
        if (streamBuffer.length > MAX_CODEX_STREAM_LINE_BYTES || end >= 0) {
          streamError = new Error(`codex stream line exceeds ${MAX_CODEX_STREAM_LINE_BYTES} bytes`);
          child.kill("SIGTERM");
          forceKill = setTimeout(() => child.kill("SIGKILL"), 5_000);
          forceKill.unref();
        }
      });
      // An early exit closes the pipe under the prompt; the exit code, not EPIPE, is the error then.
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
        if (code !== 0 && failure === undefined && capReason === undefined) {
          failure = `exit ${code ?? signal}${lastError || stderr.trim() ? `: ${lastError ?? stderr.trim().split("\n").at(-1)}` : ""}`;
        }
        resolve({ usage, failure: capReason ? undefined : failure, capReason, lastText });
      });
    });
  }
}
