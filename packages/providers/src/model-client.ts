import type { Effort, ModelEvents, Role, Usage } from "@theoria/core";
import type { ZodType } from "zod";

export type WebTool = "WebSearch" | "WebFetch";
export type ToolDecision = "allow" | "tool_cap" | "spend";
export type ToolGate = (tool: WebTool, inFlightUsage: Usage) => ToolDecision;

export interface CompleteRequest<T> {
  role: Role;
  system: string;
  prompt: string;
  /** When given, the model is held to this schema and `output` is the parsed value; otherwise `output` is prose. */
  schema?: ZodType<T>;
  /** Web tools are off unless a call asks for them. */
  tools?: readonly WebTool[];
  /** Called before each requested web tool runs; a stop reason denies it without ending the model call. */
  canUseTool?: ToolGate;
  effort: Effort;
  /** A settings override of the provider's default model (§3.1); the engine never sets it. */
  model?: string;
  signal: AbortSignal;
}

export interface Completion<T> {
  output: T;
  usage: Usage;
  elapsedMs: number;
}

/**
 * The provider boundary: the one seam tests replace. Every call emits `call.started`, `call.text` while the
 * model writes, then `call.finished` or `call.failed`, on `events`.
 */
export interface ModelClient {
  readonly events: ModelEvents;
  complete(request: CompleteRequest<never> & { schema?: undefined }): Promise<Completion<string>>;
  complete<T>(request: CompleteRequest<T> & { schema: ZodType<T> }): Promise<Completion<T>>;
}
