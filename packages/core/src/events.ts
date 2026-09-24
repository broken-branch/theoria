import type { EventEmitter } from "node:events";
import { z } from "zod";
import { RoleSchema, UsageSchema } from "./schemas.ts";

/** What a model client emits while a call runs: the run store persists these and the GUI will stream them. */
export const ModelEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("call.started"), callId: z.string(), role: RoleSchema, at: z.number() }),
  z.object({ type: z.literal("call.text"), callId: z.string(), text: z.string() }),
  /** The model invoked a tool; the engine's tool-call cap counts these, never the model's own report. */
  z.object({ type: z.literal("call.tool"), callId: z.string(), role: RoleSchema, tool: z.string(), detail: z.string().optional() }),
  z.object({
    type: z.literal("call.usage"),
    callId: z.string(),
    role: RoleSchema,
    inputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
  }),
  z.object({
    type: z.literal("call.finished"),
    callId: z.string(),
    role: RoleSchema,
    usage: UsageSchema,
    elapsedMs: z.number(),
  }),
  z.object({
    type: z.literal("call.failed"),
    callId: z.string(),
    role: RoleSchema,
    error: z.string(),
    elapsedMs: z.number(),
  }),
]);
export type ModelEvent = z.infer<typeof ModelEventSchema>;

export type ModelEvents = EventEmitter<{ event: [ModelEvent] }>;
