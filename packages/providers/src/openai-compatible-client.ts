import { EventEmitter } from "node:events";
import type { Effort, ModelEvent, ModelEvents, Settings, Usage } from "@theoria/core";
import { z, type ZodType } from "zod";
import { runCall, type CallLimits } from "./call-guard.ts";
import { outputSchema } from "./child-env.ts";
import type { CompleteRequest, Completion, ModelClient, WebTool } from "./model-client.ts";
import { fetchPage, MAX_BODY_BYTES, publicFetch, readLimited } from "./page-fetch.ts";
import { webSearch } from "./search.ts";

const Chunk = z.object({
  choices: z.array(z.object({
    delta: z.object({
      content: z.string().nullish(),
      tool_calls: z.array(z.object({ index: z.number().int(), id: z.string().optional(), function: z.object({ name: z.string().optional(), arguments: z.string().optional() }).optional() })).optional(),
    }).optional(),
  })),
  usage: z.object({ prompt_tokens: z.number().nonnegative().optional(), completion_tokens: z.number().nonnegative().optional() }).nullable().optional(),
});
type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };
class ProviderError extends Error {}
const messageOf = (value: unknown): string | undefined => {
  const parsed = z.object({ error: z.object({ message: z.string() }) }).safeParse(value);
  return parsed.success ? parsed.data.error.message : undefined;
};

async function streamCompletion(response: Response, touch: () => void): Promise<{ content: string; calls: ToolCall[]; usage: Usage }> {
  if (!response.body) throw new Error("empty stream");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = "", content = "", bytes = 0, sawChunk = false;
  let usage: Usage = { inputTokens: 0, outputTokens: 0, costUsdEstimate: 0 };
  const calls = new Map<number, { id: string; name: string; arguments: string }>();
  const consume = (event: string) => {
    const data = event.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n");
    if (!data || data === "[DONE]") return;
    const json: unknown = JSON.parse(data);
    const error = messageOf(json);
    if (error) throw new ProviderError(`openai-compatible failed: ${error}`);
    const chunk = Chunk.parse(json);
    sawChunk = true;
    for (const choice of chunk.choices) {
      content += choice.delta?.content ?? "";
      for (const part of choice.delta?.tool_calls ?? []) {
        const call = calls.get(part.index) ?? { id: "", name: "", arguments: "" };
        call.id += part.id ?? "";
        call.name += part.function?.name ?? "";
        call.arguments += part.function?.arguments ?? "";
        calls.set(part.index, call);
      }
    }
    if (chunk.usage) usage = { inputTokens: Math.trunc(chunk.usage.prompt_tokens ?? 0), outputTokens: Math.trunc(chunk.usage.completion_tokens ?? 0), costUsdEstimate: 0 };
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (!done) {
        bytes += value.byteLength;
        if (bytes > MAX_BODY_BYTES) throw new Error(`completion stream exceeds ${MAX_BODY_BYTES} bytes`);
        touch();
      }
      pending += done ? decoder.decode() : decoder.decode(value, { stream: true });
      let boundary: RegExpExecArray | null;
      while ((boundary = /\r?\n\r?\n/.exec(pending))) {
        consume(pending.slice(0, boundary.index));
        pending = pending.slice(boundary.index + boundary[0].length);
      }
      if (done) {
        if (pending.trim()) consume(pending);
        if (!sawChunk) throw new Error("no completion chunks");
        return {
          content, usage,
          calls: [...calls].sort(([a], [b]) => a - b).map(([, call]) => ({ id: call.id, type: "function", function: { name: call.name, arguments: call.arguments } })),
        };
      }
    }
  } finally { void reader.cancel().catch(() => undefined); }
}

function reasoningEffort(effort: Effort): "low" | "medium" | "high" {
  return effort === "xhigh" || effort === "max" ? "high" : effort;
}
function toolDefinitions(tools: readonly WebTool[]): object[] {
  return tools.map((tool) => tool === "WebSearch"
    ? { type: "function", function: { name: "web_search", description: "Search the web for sources", parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } } }
    : { type: "function", function: { name: "web_fetch", description: "Read a public web page", parameters: { type: "object", properties: { url: { type: "string" } }, required: ["url"] } } });
}

export class OpenAiCompatibleClient implements ModelClient {
  readonly events: ModelEvents = new EventEmitter<{ event: [ModelEvent] }>();
  readonly #settings: Settings;
  readonly #limits: CallLimits;
  constructor(settings: Settings, limits: CallLimits) { this.#settings = settings; this.#limits = limits; }
  complete(request: CompleteRequest<never> & { schema?: undefined }): Promise<Completion<string>>;
  complete<T>(request: CompleteRequest<T> & { schema: ZodType<T> }): Promise<Completion<T>>;
  complete<T>(request: CompleteRequest<T>): Promise<Completion<T | string>> {
    return runCall(this.events, request, this.#limits, async (guard, callId) => {
      const role = this.#settings.roles?.[request.role];
      if (role?.provider !== "openai-compatible" || !role.baseUrl) throw new Error(`openai-compatible settings are missing for the ${request.role} role`);
      const endpoint = `${role.baseUrl}/chat/completions`;
      const apiKey = role.apiKeyEnv === undefined ? undefined : process.env[role.apiKeyEnv];
      const tools = request.tools ?? [];
      const messages: object[] = [{ role: "system", content: request.system }, { role: "user", content: request.prompt }];
      const usage: Usage = { inputTokens: 0, outputTokens: 0, costUsdEstimate: 0 };
      for (;;) {
        const response = await fetch(endpoint, {
          method: "POST",
          headers: { "content-type": "application/json", ...(apiKey === undefined ? {} : { authorization: `Bearer ${apiKey}` }) },
          body: JSON.stringify({
            model: request.model ?? role.model, messages,
            ...(request.schema ? { response_format: { type: "json_schema", json_schema: { name: request.role, schema: outputSchema(request.schema), strict: false } } } : {}),
            ...(role.maxOutputTokens === undefined ? {} : { max_completion_tokens: role.maxOutputTokens }),
            ...(role.effort === undefined ? {} : { reasoning_effort: reasoningEffort(role.effort) }),
            ...(tools.length ? { tools: toolDefinitions(tools) } : {}),
            stream: true, stream_options: { include_usage: true },
          }),
          signal: guard.controller.signal,
        });
        if (!response.ok) {
          const body = await readLimited(response);
          let value: unknown;
          try { value = JSON.parse(body); } catch { value = undefined; }
          const message = messageOf(value);
          throw new ProviderError(`openai-compatible failed: ${response.status}${message ? `: ${message}` : ""}`);
        }
        let streamed: Awaited<ReturnType<typeof streamCompletion>>;
        try { streamed = await streamCompletion(response, guard.touch); }
        catch (error) {
          if (error instanceof ProviderError) throw error;
          throw new Error(`openai-compatible returned an invalid response for the ${request.role} role from ${endpoint}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
        }
        usage.inputTokens += streamed.usage.inputTokens;
        usage.outputTokens += streamed.usage.outputTokens;
        if (streamed.content) this.events.emit("event", { type: "call.text", callId, text: streamed.content });
        this.events.emit("event", { type: "call.usage", callId, role: request.role, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens });
        if (!streamed.calls.length) {
          let output: T | string;
          try { output = request.schema ? request.schema.parse(JSON.parse(streamed.content)) : streamed.content; }
          catch (error) { throw new Error(`openai-compatible returned an invalid response for the ${request.role} role from ${endpoint}: ${error instanceof Error ? error.message : String(error)}`, { cause: error }); }
          return { output, usage };
        }
        messages.push({ role: "assistant", content: streamed.content || null, tool_calls: streamed.calls });
        for (const call of streamed.calls) {
          const tool = call.function.name === "web_search" ? "WebSearch" : call.function.name === "web_fetch" ? "WebFetch" : undefined;
          let result: string;
          if (!tool || !tools.includes(tool)) result = `Tool ${call.function.name} is unavailable.`;
          else {
            const decision = request.canUseTool?.(tool, { ...usage }) ?? "allow";
            if (decision !== "allow") result = decision === "spend" ? "The run's token ceiling was reached. Answer with the claims you have." : "The run's tool-call cap was reached. Answer with the claims you have.";
            else {
              try {
                const args: unknown = JSON.parse(call.function.arguments);
                const value = tool === "WebSearch" ? z.object({ query: z.string().min(1) }).parse(args) : z.object({ url: z.url() }).parse(args);
                const detail = ("query" in value ? value.query : value.url).slice(0, 80);
                this.events.emit("event", { type: "call.tool", callId, role: request.role, tool, detail });
                if (tool === "WebSearch") {
                  if (!this.#settings.search) throw new Error("search is not configured");
                  result = JSON.stringify(await webSearch(this.#settings.search, (value as { query: string }).query, guard.controller.signal));
                } else result = await fetchPage((value as { url: string }).url, publicFetch, guard.controller.signal, 10_000);
              } catch (error) { result = `Tool failed: ${error instanceof Error ? error.message : String(error)}`; }
            }
          }
          messages.push({ role: "tool", tool_call_id: call.id, content: result });
        }
      }
    });
  }
}
