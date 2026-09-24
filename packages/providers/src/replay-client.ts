import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { RecordedCompletionSchema, type ModelEvent, type ModelEvents, type RecordedCompletion, type Usage } from "@theoria/core";
import { z, type ZodType } from "zod";
import type { CompleteRequest, Completion, ModelClient, WebTool } from "./model-client.ts";

/** Reads a fixture: a JSON array of recorded completions, returned in order. */
export function readRecordedCompletions(file: string): RecordedCompletion[] {
  return z.array(RecordedCompletionSchema).parse(JSON.parse(readFileSync(file, "utf8")));
}

/** The fake behind every test and every `--replay` run: answers each call with the next recorded completion. */
export class ReplayModelClient implements ModelClient {
  readonly events: ModelEvents = new EventEmitter<{ event: [ModelEvent] }>();
  readonly #queue: RecordedCompletion[];

  constructor(recorded: readonly RecordedCompletion[]) {
    this.#queue = [...recorded];
  }

  complete(request: CompleteRequest<never> & { schema?: undefined }): Promise<Completion<string>>;
  complete<T>(request: CompleteRequest<T> & { schema: ZodType<T> }): Promise<Completion<T>>;
  async complete<T>(request: CompleteRequest<T>): Promise<Completion<T | string>> {
    const callId = randomUUID();
    this.events.emit("event", { type: "call.started", callId, role: request.role, at: Date.now() });
    const next = this.#queue.shift();
    if (next === undefined) {
      const error = new Error(`replay: no recorded completion left for role '${request.role}'`);
      this.events.emit("event", { type: "call.failed", callId, role: request.role, error: error.message, elapsedMs: 0 });
      throw error;
    }
    try {
      const inFlightUsage: Usage = { inputTokens: 0, outputTokens: 0, costUsdEstimate: 0 };
      const toolTurns = next.toolTurns ?? Object.entries(next.toolCalls ?? {}).flatMap(([tool, count]) =>
        Array.from({ length: count }, () => ({ tool, usage: { inputTokens: 0, outputTokens: 0, costUsdEstimate: 0 } })),
      );
      for (const turn of toolTurns) {
        inFlightUsage.inputTokens += turn.usage.inputTokens;
        inFlightUsage.outputTokens += turn.usage.outputTokens;
        inFlightUsage.costUsdEstimate += turn.usage.costUsdEstimate;
        const decision = request.canUseTool?.(turn.tool as WebTool, { ...inFlightUsage }) ?? "allow";
        if (decision !== "allow") continue;
        this.events.emit("event", { type: "call.tool", callId, role: request.role, tool: turn.tool });
      }
      let output: T | string;
      if (request.schema) {
        output = request.schema.parse(next.output);
      } else if (typeof next.output === "string") {
        output = next.output;
        this.events.emit("event", { type: "call.text", callId, text: output });
      } else {
        throw new Error(`replay: recorded output for role '${request.role}' is not prose and no schema was given`);
      }
      this.events.emit("event", {
        type: "call.finished",
        callId,
        role: request.role,
        usage: next.usage,
        elapsedMs: next.elapsedMs,
      });
      return { output, usage: next.usage, elapsedMs: next.elapsedMs };
    } catch (err) {
      this.events.emit("event", {
        type: "call.failed",
        callId,
        role: request.role,
        error: err instanceof Error ? err.message : String(err),
        elapsedMs: next.elapsedMs,
      });
      throw err;
    }
  }
}
