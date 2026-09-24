import { EventEmitter } from "node:events";
import type { ModelEvent, ModelEvents, Provider, Settings } from "@theoria/core";
import type { ZodType } from "zod";
import type { CompleteRequest, Completion, ModelClient } from "./model-client.ts";

/**
 * The client the engine sees: one per provider behind it, and settings say which serves a role. A role the
 * settings do not name goes to `claude`; a named role also takes the settings' model and effort over the call's.
 */
export class RoleRouter implements ModelClient {
  readonly events: ModelEvents = new EventEmitter<{ event: [ModelEvent] }>();
  readonly #clients: Record<Provider, ModelClient>;
  readonly #settings: Settings;

  constructor(clients: Record<Provider, ModelClient>, settings: Settings) {
    this.#clients = clients;
    this.#settings = settings;
    for (const client of Object.values(clients)) client.events.on("event", (event) => this.events.emit("event", event));
  }

  complete(request: CompleteRequest<never> & { schema?: undefined }): Promise<Completion<string>>;
  complete<T>(request: CompleteRequest<T> & { schema: ZodType<T> }): Promise<Completion<T>>;
  complete<T>(request: CompleteRequest<T>): Promise<Completion<T | string>> {
    const role = this.#settings.roles?.[request.role];
    const client = this.#clients[role?.provider ?? "claude"];
    return client.complete({
      ...(request as CompleteRequest<never> & { schema?: undefined }),
      ...(role?.model ? { model: role.model } : {}),
      ...(role?.effort ? { effort: role.effort } : {}),
    });
  }
}
