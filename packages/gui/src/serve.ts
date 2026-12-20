import { randomBytes } from "node:crypto";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { AudienceSchema, ClaimNotesSchema, CriterionSchema, ModeSchema, StakesSchema, TierSchema, type Intake, type RunStore, InvalidSettingsFileError } from "@theoria/core";
import { PageFetchError, resolveBrief, resumeRun, runBrief, TIERS, type DecisionCard, type RunDeps, type RunProgress } from "@theoria/engine";
import type { ModelClient } from "@theoria/providers";
import { z } from "zod";
import { ExportSchema, exportRun } from "./export-routes.ts";
import { serveAsset } from "./assets.ts";
import { BodyTooLargeError, json, readJson } from "./http.ts";
import { OpenSchema, openCodes, type OpenTarget } from "./open.ts";
import { reconstructedProgress } from "./progress.ts";
import { reportHtml } from "./report-html.ts";
import { serverStatus } from "./status.ts";
import { intakeResponse, type IntakeResponse } from "./intake-response.ts";
import { settingsRoute, type DetectProviders } from "./settings-routes.ts";

const IDLE_MS = 30 * 60_000;
const NewRunSchema = z.object({ brief: z.string().trim().min(1), mode: ModeSchema, audience: AudienceSchema, stakes: StakesSchema.default("normal") });
const ConfirmationSchema = z.object({
  answers: z.array(z.string()),
  tree: z.array(z.string().trim().min(1)).min(1).max(8),
  tier: TierSchema,
  criteria: z.array(CriterionSchema.extend({ name: z.string().trim().min(1) })).max(8).optional(),
});
const DecisionSchema = z.object({ decision: z.string() });
const ClaimNoteSchema = z.object({ claimId: z.string(), excluded: z.boolean(), note: z.string() });
interface PendingConfirmation {
  intake: IntakeResponse;
  settle: (confirmation: z.infer<typeof ConfirmationSchema>) => void;
  reject: (error: Error) => void;
}

interface PendingDecision {
  card: DecisionCard;
  settle: (decision: string) => void;
  reject: (error: Error) => void;
}

class ResearchControls {
  paused = false;
  stopped = false;
  #waiters: ((action: "continue" | "stop") => void)[] = [];

  beforeRound = (): Promise<"continue" | "stop"> => {
    if (this.stopped) return Promise.resolve("stop");
    if (!this.paused) return Promise.resolve("continue");
    return new Promise((resolve) => this.#waiters.push(resolve));
  };

  pause(): void {
    this.paused = true;
  }

  resume(): void {
    this.paused = false;
    this.#release("continue");
  }

  stop(): void {
    this.stopped = true;
    this.paused = false;
    this.#release("stop");
  }

  #release(action: "continue" | "stop"): void {
    for (const resolve of this.#waiters.splice(0)) resolve(action);
  }
}

export interface ServeOptions {
  port: number;
  store: RunStore;
  client?: ModelClient;
  idleMs?: number;
  fetch?: typeof globalThis.fetch;
  settingsFile?: string;
  clientForSettings?: () => ModelClient;
  providerChecks?: DetectProviders;
}

export interface GuiServer {
  url: string;
  instanceId: string;
  openUrl: (target?: OpenTarget) => string;
  close: () => Promise<void>;
  closed: Promise<void>;
}
export type { OpenTarget } from "./open.ts";
// The Review screen shows the report as the HTML the PDF export prints.
const withReportHtml = (progress: RunProgress) => (progress.report ? { ...progress, reportHtml: reportHtml(progress.report) } : progress);

export async function serve(options: ServeOptions): Promise<GuiServer> {
  const token = randomBytes(24).toString("base64url");
  const instanceId = randomBytes(24).toString("base64url");
  const session = randomBytes(24).toString("base64url");
  const pending = new Map<string, PendingConfirmation>();
  const decisions = new Map<string, PendingDecision>();
  const streams = new Set<{ runId: string; response: ServerResponse; interval: NodeJS.Timeout }>();
  const progressByRun = new Map<string, RunProgress>();
  const controlsByRun = new Map<string, ResearchControls>();
  const controller = new AbortController();
  let idleTimer: NodeJS.Timeout | undefined;
  let closing = false;
  let activeRun: symbol | undefined;
  let activeRunId: string | undefined;
  let activeExecution: Promise<unknown> | undefined;
  // A request still being answered (a slow URL brief, an export) is activity: the idle clock starts when it ends.
  let requestsInFlight = 0;
  let resolveClosed!: () => void;
  let origin = "";
  const closed = new Promise<void>((resolve) => {
    resolveClosed = resolve;
  });

  const sendProgress = (runId: string, progress: RunProgress): void => {
    progressByRun.set(runId, progress);
    for (const stream of streams) if (stream.runId === runId) stream.response.write(`data: ${JSON.stringify({ progress: withReportHtml(progress) })}\n\n`);
  };

  const clientForRun = (): ModelClient => {
    const client = options.clientForSettings?.() ?? options.client;
    if (!client) throw new Error("a model client is required to start a run");
    return client;
  };

  // Every `running` row at start-up is orphaned: the process that owned it is gone (0011: one run at a time).
  const orphans = new Set(options.store.listRuns().filter((row) => row.status === "running").map((row) => row.id));
  const interruptedRuns = () =>
    [...orphans]
      .map((id) => options.store.getRun(id))
      .filter((row): row is NonNullable<typeof row> => row?.status === "running")
      .sort((a, b) => b.created_at - a.created_at)
      .map((row) => ({ id: row.id, brief: row.brief.split("\n", 1)[0] ?? "", createdAt: row.created_at }));

  /**
   * Starts a fresh or resumed run as the one active execution, wiring its progress, controls and decision cards to
   * the streams. `attach` binds the execution to its run id once that is known: at Clarify for a fresh run, up
   * front for a resumed one.
   */
  const launch = (
    client: ModelClient,
    begin: (deps: Omit<RunDeps, "confirm">, attach: (runId: string) => void) => Promise<unknown>,
    onError: (error: Error) => void,
  ): void => {
    const runToken = Symbol();
    const controls = new ResearchControls();
    let executionRunId: string | undefined;
    let latestProgress: RunProgress | undefined;
    activeRun = runToken;
    const attach = (runId: string) => {
      if (executionRunId === runId) return;
      executionRunId = runId;
      activeRunId = runId;
      controlsByRun.set(runId, controls);
      if (latestProgress) sendProgress(runId, latestProgress);
    };
    const execution = begin(
      {
        client,
        store: options.store,
        signal: controller.signal,
        ...(options.fetch ? { fetch: options.fetch } : {}),
        controls,
        progress: (progress) => {
          latestProgress = progress;
          if (!executionRunId) {
            const row = options.store.listRuns().findLast((item) => item.status === "running" && !orphans.has(item.id));
            if (row) attach(row.id);
          } else sendProgress(executionRunId, progress);
        },
        decide: (card, runId) => {
          if (controls.stopped && card.kind === "budget") return Promise.resolve("write_up");
          return new Promise((settle, reject) => {
            decisions.set(runId, { card, settle, reject });
            for (const stream of streams) if (stream.runId === runId) stream.response.write(`data: ${JSON.stringify({ decisionCard: card })}\n\n`);
          });
        },
      },
      attach,
    );
    activeExecution = execution;
    if (idleTimer) clearTimeout(idleTimer);
    const settle = () => {
      if (executionRunId) {
        progressByRun.delete(executionRunId);
        controlsByRun.delete(executionRunId);
      }
      if (activeRun === runToken) {
        activeRun = undefined;
        activeRunId = undefined;
        activeExecution = undefined;
      }
      refreshIdle();
    };
    void execution.then(settle, (error: unknown) => {
      settle();
      onError(error instanceof Error ? error : new Error(String(error)));
    });
  };

  // Browsers open spare connections they may never use. Node 24's server.close() waits for those forever, so close() drops them.
  const silentSockets = new Set<Socket>();
  const server = createServer(async (request, response) => {
    silentSockets.delete(request.socket);
    requestsInFlight++;
    response.once("close", () => {
      requestsInFlight--;
      refreshIdle();
    });
    refreshIdle();
    try {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (request.headers.origin !== undefined && request.headers.origin !== origin) {
        json(response, 403, { error: "foreign origin" });
        return;
      }

      if (opens.redeem(request.method, url.pathname, response)) return;

      if (request.method === "GET" && url.pathname === "/api/status" && !url.searchParams.has("token") && !request.headers.authorization && !request.headers.cookie) {
        json(response, 200, { instanceId });
        return;
      }

      const cookies = (request.headers.cookie ?? "").split(";").map((cookie) => cookie.trim());
      const authorized = url.searchParams.get("token") === token
        || request.headers.authorization === `Bearer ${token}`
        || cookies.includes(`theoria_session=${session}`);
      if (!authorized) {
        json(response, 401, { error: "missing or invalid launch token" });
        return;
      }

      if (await settingsRoute(request, response, url, options.settingsFile, cookies.includes(`theoria_session=${session}`), options.providerChecks)) return;

      if (request.method === "POST" && url.pathname === "/api/open") {
        const target = OpenSchema.parse(await readJson(request));
        if (target.run !== undefined && !options.store.getRun(target.run)) {
          json(response, 404, { error: "run not found" });
          return;
        }
        json(response, 200, { url: opens.mint(target) });
        return;
      }
      if (request.method === "GET" && url.pathname === "/api/status") {
        const pendingQuestions = activeRunId ? pending.get(activeRunId)?.intake.proposal.questions.length : undefined;
        const waiting = activeRunId && decisions.has(activeRunId) ? "card" : pendingQuestions === undefined ? null : pendingQuestions > 0 ? "clarify" : "plan";
        json(response, 200, { instanceId, ...serverStatus(options.store, activeRunId, activeRunId ? progressByRun.get(activeRunId) : undefined, waiting) });
        return;
      }

      const eventMatch = /^\/runs\/([^/]+)\/events$/.exec(url.pathname);
      if (request.method === "GET" && eventMatch) {
        const runId = eventMatch[1] ?? "";
        if (!options.store.getRun(runId)) {
          json(response, 404, { error: "run not found" });
          return;
        }
        response.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache, no-transform",
          connection: "keep-alive",
        });
        let sent = 0;
        const flush = () => {
          const events = options.store.listEvents(runId);
          for (const item of events.slice(sent)) response.write(`data: ${JSON.stringify(item)}\n\n`);
          sent = events.length;
        };
        flush();
        const initial = progressByRun.get(runId) ?? reconstructedProgress(options.store, runId);
        const controls = controlsByRun.get(runId);
        if (initial) response.write(`data: ${JSON.stringify({ progress: withReportHtml(initial), controls: { paused: controls?.paused ?? false, stopped: controls?.stopped ?? false } })}\n\n`);
        const parked = pending.get(runId);
        if (parked) response.write(`data: ${JSON.stringify({ intake: parked.intake })}\n\n`);
        const decision = decisions.get(runId);
        if (decision) response.write(`data: ${JSON.stringify({ decisionCard: decision.card })}\n\n`);
        const stream = { runId, response, interval: setInterval(flush, 50) };
        streams.add(stream);
        if (idleTimer) clearTimeout(idleTimer);
        request.once("close", () => {
          clearInterval(stream.interval);
          streams.delete(stream);
          refreshIdle();
        });
        return;
      }

      if (request.method === "GET" && url.pathname === "/api/runs/interrupted") {
        json(response, 200, interruptedRuns());
        return;
      }

      if (request.method === "POST" && url.pathname === "/api/runs") {
        const input = NewRunSchema.parse(await readJson(request));
        const client = clientForRun();
        const resolved = await resolveBrief(input.brief, { signal: controller.signal, fetch: options.fetch });
        if (pending.size > 0) {
          const supersededExecution = activeExecution;
          for (const waiting of pending.values()) waiting.reject(new Error("superseded by a new run"));
          pending.clear();
          await supersededExecution?.catch(() => undefined);
          activeRun = undefined;
        }
        if (activeRun) {
          json(response, 409, { error: "a run is already active" });
          return;
        }
        let readyResolve!: (value: { id: string; proposal: Intake }) => void;
        let readyReject!: (error: Error) => void;
        const ready = new Promise<{ id: string; proposal: Intake }>((resolve, reject) => {
          readyResolve = resolve;
          readyReject = reject;
        });
        launch(
          client,
          (deps, attach) =>
            runBrief({ ...input, ...resolved }, {
              ...deps,
              confirm: (proposal, runId) =>
                new Promise((settle, reject) => {
                  attach(runId);
                  pending.set(runId, { intake: intakeResponse(runId, proposal, input.mode), settle, reject });
                  readyResolve({ id: runId, proposal });
                }),
            }),
          readyReject,
        );
        const intake = await ready;
        json(response, 201, intakeResponse(intake.id, intake.proposal, input.mode));
        return;
      }

      // `resume` on a run this server did not orphan is the pause control's, below.
      const orphanMatch = /^\/api\/runs\/([^/]+)\/(resume|discard)$/.exec(url.pathname);
      if (request.method === "POST" && orphanMatch?.[2] === "discard") {
        const runId = orphanMatch[1] ?? "";
        if (!orphans.has(runId)) {
          json(response, 409, { error: "run is not interrupted" });
          return;
        }
        orphans.delete(runId);
        options.store.finishRun(runId, { status: "failed" });
        json(response, 200, { id: runId });
        return;
      }
      if (request.method === "POST" && orphanMatch && orphans.has(orphanMatch[1] ?? "")) {
        const runId = orphanMatch[1] ?? "";
        if (activeRun) {
          json(response, 409, { error: "a run is already active" });
          return;
        }
        const client = clientForRun();
        orphans.delete(runId);
        if (!options.store.getRun(runId)?.plan) {
          options.store.finishRun(runId, { status: "failed" });
          json(response, 409, { error: "the run was interrupted at Clarify, before its plan was confirmed; it is marked failed" });
          return;
        }
        launch(client, (deps, attach) => {
          attach(runId);
          return resumeRun(runId, deps);
        }, (error) => process.stderr.write(`theoria GUI: resume ${runId}: ${error.message}\n`));
        json(response, 202, { id: runId });
        return;
      }

      const controlMatch = /^\/api\/runs\/([^/]+)\/(pause|resume|stop)$/.exec(url.pathname);
      if (request.method === "POST" && controlMatch) {
        const runId = controlMatch[1] ?? "";
        const action = controlMatch[2] as "pause" | "resume" | "stop";
        const controls = controlsByRun.get(runId);
        const row = options.store.getRun(runId);
        if (!controls || row?.status !== "running") {
          json(response, 409, { error: "run is not active" });
          return;
        }
        controls[action]();
        json(response, 202, { paused: controls.paused, stopped: controls.stopped });
        return;
      }

      const decisionMatch = /^\/api\/runs\/([^/]+)\/decide$/.exec(url.pathname);
      if (request.method === "POST" && decisionMatch) {
        const runId = decisionMatch[1] ?? "";
        const waiting = decisions.get(runId);
        if (!waiting) {
          json(response, 409, { error: "run is not waiting for a decision" });
          return;
        }
        const { decision } = DecisionSchema.parse(await readJson(request));
        if (!waiting.card.options.some((option) => option.value === decision)) {
          json(response, 400, { error: `"${decision}" is not one of the card's options` });
          return;
        }
        decisions.delete(runId);
        waiting.settle(decision);
        json(response, 202, { id: runId });
        return;
      }

      const noteMatch = /^\/api\/runs\/([^/]+)\/claim-note$/.exec(url.pathname);
      if (request.method === "POST" && noteMatch) {
        const runId = noteMatch[1] ?? "";
        const row = options.store.getRun(runId);
        if (!row || row.status !== "done") {
          json(response, 409, { error: "run is not ready for review" });
          return;
        }
        const note = ClaimNoteSchema.parse(await readJson(request));
        const notes = ClaimNotesSchema.parse({
          ...row.claim_notes,
          [note.claimId]: { excluded: note.excluded, note: note.note },
        });
        options.store.setClaimNotes(runId, notes);
        json(response, 200, { notes });
        return;
      }

      const exportMatch = /^\/api\/runs\/([^/]+)\/export$/.exec(url.pathname);
      if (request.method === "POST" && exportMatch) {
        const runId = exportMatch[1] ?? "";
        const result = await exportRun(options.store, runId, ExportSchema.parse(await readJson(request)));
        json(response, result.status, result.body);
        return;
      }

      const confirmMatch = /^\/api\/runs\/([^/]+)\/confirm$/.exec(url.pathname);
      if (request.method === "POST" && confirmMatch) {
        const runId = confirmMatch[1] ?? "";
        const waiting = pending.get(runId);
        if (!waiting) {
          json(response, 409, { error: "run is not waiting for confirmation" });
          return;
        }
        const confirmation = ConfirmationSchema.parse(await readJson(request));
        if (confirmation.answers.length !== waiting.intake.proposal.questions.length) {
          json(response, 400, { error: `expected ${waiting.intake.proposal.questions.length} answers` });
          return;
        }
        const cap = TIERS[confirmation.tier].subQuestions;
        if (confirmation.tree.length > cap) {
          const remove = confirmation.tree.length - cap;
          json(response, 400, { error: `Quick researches at most 3 sub-questions: remove ${remove} or pick Standard` });
          return;
        }
        pending.delete(runId);
        waiting.settle(confirmation);
        json(response, 202, { id: runId });
        return;
      }

      if (request.method === "GET") {
        if (serveAsset(url.pathname, response)) return;
      }
      json(response, 404, { error: "not found" });
    } catch (error) {
      if (error instanceof z.ZodError || error instanceof SyntaxError || error instanceof InvalidSettingsFileError || error instanceof BodyTooLargeError || error instanceof PageFetchError) {
        json(response, 400, { error: error.message });
        return;
      }
      const message = (error instanceof Error ? error.message : String(error)).replaceAll(/\s+/g, " ");
      process.stderr.write(`theoria GUI: ${message}\n`);
      json(response, 500, { error: "internal error" });
    }
  });

  server.on("connection", (socket) => {
    silentSockets.add(socket);
    socket.once("close", () => silentSockets.delete(socket));
  });

  function refreshIdle(): void {
    if (idleTimer) clearTimeout(idleTimer);
    if (closing || streams.size > 0 || activeExecution || requestsInFlight > 0) return;
    idleTimer = setTimeout(() => {
      void close();
    }, options.idleMs ?? IDLE_MS);
  }

  async function close(): Promise<void> {
    if (closing) return closed;
    closing = true;
    if (idleTimer) clearTimeout(idleTimer);
    controller.abort();
    for (const controls of controlsByRun.values()) controls.stop();
    for (const waiting of pending.values()) waiting.reject(new Error("GUI server closed"));
    pending.clear();
    for (const waiting of decisions.values()) waiting.reject(new Error("GUI server closed"));
    decisions.clear();
    await activeExecution?.catch(() => undefined);
    for (const stream of streams) {
      clearInterval(stream.interval);
      stream.response.end();
    }
    streams.clear();
    const stopped = new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    for (const socket of silentSockets) socket.destroy();
    await stopped;
    resolveClosed();
  }

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, "127.0.0.1", resolve);
  });
  server.once("close", resolveClosed);
  refreshIdle();
  const address = server.address() as AddressInfo;
  origin = `http://127.0.0.1:${address.port}`;
  const opens = openCodes(origin, session);
  return { url: `${origin}/?token=${token}`, instanceId, openUrl: opens.mint, close, closed };
}
