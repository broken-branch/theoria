import { EventEmitter } from "node:events";
import type { ModelEvent, ModelEvents, Usage } from "@theoria/core";
import { query, type HookCallback, type Options, type SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";
import type { ZodType } from "zod";
import { runCall, type CallLimits } from "./call-guard.ts";
import { childEnv, outputSchema } from "./child-env.ts";
import type { CompleteRequest, Completion, ModelClient } from "./model-client.ts";
import { publicAddress } from "./page-fetch.ts";

/** Every role runs on Opus 5.5 (owner's rule); a per-role model is a settings override, never a default. */
export const MODEL = "claude-opus-5-5";

export interface AgentSdkClientOptions extends CallLimits {
  /** Variables explicitly assigned to keyed roles must never reach a subscription-backed child. */
  apiKeyEnvs?: readonly string[];
  /** Test seam: observes the command, argv and environment the SDK hands the model process, without a model. */
  spawnClaudeCodeProcess?: Options["spawnClaudeCodeProcess"];
  /** Test seam: observes the SDK options before a model process is launched. */
  observeOptions?: (options: Options) => void;
}

function usageOf(result: SDKResultMessage): Usage {
  let inputTokens = 0;
  let outputTokens = 0;
  for (const model of Object.values(result.modelUsage)) {
    inputTokens += model.inputTokens + model.cacheReadInputTokens + model.cacheCreationInputTokens;
    outputTokens += model.outputTokens;
  }
  return { inputTokens, outputTokens, costUsdEstimate: result.total_cost_usd };
}

function turnUsageOf(message: {
  usage: {
    input_tokens: number;
    output_tokens: number;
    cache_read_input_tokens: number | null;
    cache_creation_input_tokens: number | null;
  };
}): Usage {
  return {
    inputTokens:
      message.usage.input_tokens + (message.usage.cache_read_input_tokens ?? 0) + (message.usage.cache_creation_input_tokens ?? 0),
    outputTokens: message.usage.output_tokens,
    costUsdEstimate: 0,
  };
}

function sumUsage(usages: Iterable<Usage>): Usage {
  const total: Usage = { inputTokens: 0, outputTokens: 0, costUsdEstimate: 0 };
  for (const usage of usages) {
    total.inputTokens += usage.inputTokens;
    total.outputTokens += usage.outputTokens;
  }
  return total;
}

function toolDetail(tool: string, input: unknown): string | undefined {
  if (typeof input !== "object" || input === null) return undefined;
  const value = tool === "WebSearch" ? Reflect.get(input, "query") : tool === "WebFetch" ? Reflect.get(input, "url") : undefined;
  return typeof value === "string" ? value.slice(0, 80) : undefined;
}

export class AgentSdkClient implements ModelClient {
  readonly events: ModelEvents = new EventEmitter<{ event: [ModelEvent] }>();
  readonly #options: AgentSdkClientOptions;

  constructor(options: AgentSdkClientOptions) {
    this.#options = options;
  }

  complete(request: CompleteRequest<never> & { schema?: undefined }): Promise<Completion<string>>;
  complete<T>(request: CompleteRequest<T> & { schema: ZodType<T> }): Promise<Completion<T>>;
  complete<T>(request: CompleteRequest<T>): Promise<Completion<T | string>> {
    return runCall(this.events, request, this.#options, async (guard, callId) => {
      const tools = request.tools ? [...request.tools] : [];
      const turnUsage = new Map<string, Usage>();
      const gateTool: HookCallback = async (input) => {
        if (input.hook_event_name !== "PreToolUse") return {};
        if (!tools.includes(input.tool_name as (typeof tools)[number])) return {
          hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "Only requested web tools are available." },
        };
        if (input.tool_name === "WebFetch") {
          try {
            const url = (input.tool_input as { url?: unknown }).url;
            if (typeof url !== "string") throw new Error("missing URL");
            await publicAddress(new URL(url));
          } catch {
            return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "WebFetch requires a public http(s) URL." } };
          }
        }
        const decision = request.canUseTool?.(input.tool_name as (typeof tools)[number], sumUsage(turnUsage.values())) ?? "allow";
        if (decision !== "allow") {
          return {
            hookSpecificOutput: {
              hookEventName: "PreToolUse",
              permissionDecision: "deny",
              permissionDecisionReason:
                decision === "spend"
                  ? "The run's token ceiling was reached. Answer with the claims you have."
                  : "The run's tool-call cap was reached. Answer with the claims you have.",
            },
          };
        }
        const detail = toolDetail(input.tool_name, input.tool_input);
        this.events.emit("event", { type: "call.tool", callId, role: request.role, tool: input.tool_name, ...(detail ? { detail } : {}) });
        return {};
      };
      const options: Options = {
        abortController: guard.controller,
        model: request.model ?? MODEL,
        effort: request.effort,
        systemPrompt: request.system,
        tools,
        allowedTools: tools,
        ...(tools.length > 0
          ? {
              hooks: { PreToolUse: [{ matcher: "WebSearch|WebFetch", hooks: [gateTool] }] },
            }
          : {}),
        permissionMode: "dontAsk",
        settingSources: [],
        persistSession: false,
        env: childEnv(process.env, this.#options.apiKeyEnvs),
        ...(request.schema ? { outputFormat: { type: "json_schema", schema: outputSchema(request.schema) } } : {}),
        ...(this.#options.spawnClaudeCodeProcess ? { spawnClaudeCodeProcess: this.#options.spawnClaudeCodeProcess } : {}),
      };
      this.#options.observeOptions?.(options);

      let result: SDKResultMessage | undefined;
      for await (const message of query({ prompt: request.prompt, options })) {
        guard.touch();
        if (message.type === "assistant" && message.parent_tool_use_id === null) {
          turnUsage.set(message.message.id, turnUsageOf(message.message));
          const usage = sumUsage(turnUsage.values());
          this.events.emit("event", {
            type: "call.usage",
            callId,
            role: request.role,
            inputTokens: usage.inputTokens,
            outputTokens: usage.outputTokens,
          });
          for (const block of message.message.content) {
            if (block.type === "text") this.events.emit("event", { type: "call.text", callId, text: block.text });
          }
        } else if (message.type === "result") {
          result = message;
        }
      }
      if (result === undefined) throw new Error("model process ended without a result");
      if (result.subtype !== "success") throw new Error(`model call failed: ${result.subtype}: ${result.errors.join("; ")}`);
      if (result.is_error) throw new Error(`model call failed: ${result.result}`);
      return { output: request.schema ? request.schema.parse(result.structured_output) : result.result, usage: usageOf(result) };
    });
  }
}
