import { randomUUID } from "node:crypto";
import type { ModelEvents, Usage } from "@theoria/core";
import type { CompleteRequest, Completion } from "./model-client.ts";

export type AbortReason = "inactivity" | "ceiling" | "caller";

export class ModelCallAbortedError extends Error {
  readonly reason: AbortReason;
  constructor(reason: AbortReason, detail: string) {
    super(`model call aborted (${reason}): ${detail}`);
    this.name = "ModelCallAbortedError";
    this.reason = reason;
  }
}

export interface CallLimits {
  /** Aborts when the model process has sent nothing for this long; every message resets it. */
  inactivityTimeoutMs: number;
  /** Aborts at this wall-clock age no matter what; activity does not extend it. */
  hardTimeoutMs: number;
}

export interface CallGuard {
  /** Aborts on inactivity, at the hard ceiling, or when the caller's signal fires (0002). */
  readonly controller: AbortController;
  /** Marks output from the model process: the inactivity timer starts over. */
  touch(): void;
  /** Set when this guard aborted the call; the adapter throws it instead of the process's own error. */
  readonly error: ModelCallAbortedError | undefined;
  /** Clears the timers and the caller's listener once the call has ended either way. */
  release(): void;
}

/** One abort controller for the three ways a model call ends early, shared by every child-process adapter. */
export function guardCall(caller: AbortSignal, limits: CallLimits): CallGuard {
  const controller = new AbortController();
  let error: ModelCallAbortedError | undefined;
  const abortWith = (reason: AbortReason, detail: string) => {
    error ??= new ModelCallAbortedError(reason, detail);
    controller.abort();
  };
  const onCallerAbort = () => abortWith("caller", "cancelled by the caller");
  caller.addEventListener("abort", onCallerAbort, { once: true });
  const ceiling = setTimeout(() => abortWith("ceiling", `hard ceiling of ${limits.hardTimeoutMs} ms reached`), limits.hardTimeoutMs);
  let idle: NodeJS.Timeout | undefined;
  const touch = () => {
    clearTimeout(idle);
    idle = setTimeout(() => abortWith("inactivity", `no output for ${limits.inactivityTimeoutMs} ms`), limits.inactivityTimeoutMs);
  };
  touch();
  return {
    controller,
    touch,
    get error() {
      return error;
    },
    release() {
      clearTimeout(ceiling);
      clearTimeout(idle);
      caller.removeEventListener("abort", onCallerAbort);
    },
  };
}

/**
 * The envelope every adapter's `complete` shares: `call.started` before `body`, `call.finished` with the usage and
 * elapsed time after it, `call.failed` on a throw (the guard's abort error over the process's own), and the guard
 * released either way.
 */
export async function runCall<T>(
  events: ModelEvents,
  request: CompleteRequest<T>,
  limits: CallLimits,
  body: (guard: CallGuard, callId: string) => Promise<{ output: T | string; usage: Usage }>,
): Promise<Completion<T | string>> {
  const callId = randomUUID();
  const startedAt = Date.now();
  events.emit("event", { type: "call.started", callId, role: request.role, at: startedAt });
  const guard = guardCall(request.signal, limits);
  try {
    const { output, usage } = await body(guard, callId);
    const elapsedMs = Date.now() - startedAt;
    events.emit("event", { type: "call.finished", callId, role: request.role, usage, elapsedMs });
    return { output, usage, elapsedMs };
  } catch (err) {
    const error = guard.error ?? err;
    events.emit("event", {
      type: "call.failed",
      callId,
      role: request.role,
      error: error instanceof Error ? error.message : String(error),
      elapsedMs: Date.now() - startedAt,
    });
    throw error;
  } finally {
    guard.release();
  }
}
