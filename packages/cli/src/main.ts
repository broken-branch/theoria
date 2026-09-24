#!/usr/bin/env node
import { existsSync, readFileSync, statSync } from "node:fs";
import { readFile, unlink, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import path from "node:path";
import { parseArgs } from "node:util";
import { ModeSchema, RunStore, TierSchema, readSettings, InvalidSettingsFileError, type Intake, type Tier } from "@theoria/core";
import { headlessAnswer, resolveBrief, resumeRun, runBrief } from "@theoria/engine";
import { serve } from "@theoria/gui";
import { ReplayModelClient, readRecordedCompletions, THEORIA_VERSION, type ModelClient } from "@theoria/providers";
import { askOnStdin, useDefaults } from "./clarify.ts";
import { calibrate } from "./calibrate.ts";
import { dataDir, liveClient, settingsFile } from "./clients.ts";
import { doctor, formatCheck } from "./doctor.ts";
import { installLauncher, uninstallLauncher } from "./install.ts";
import { browserCommand } from "./launcher.ts";

const RUN_USAGE =
  "usage: theoria run --brief <text|file|url> --mode research|decision [--tier quick|standard|deep|exhaustive] [--use-defaults] [--replay <fixture.json>]...";
const CALIBRATE_USAGE =
  "usage: theoria calibrate --briefs <file> --out <dir> [--mode research|decision] [--resume] [--replay <fixture-dir>]";
const RESUME_USAGE = "usage: theoria resume <run id> [--replay <fixture.json>]...";
const RUNS_USAGE = "usage: theoria runs";
const OPEN_USAGE = "usage: theoria open [--port N] [--app] (--port is ignored when reusing a running server)";
const DOCTOR_USAGE = "usage: theoria doctor";
const INSTALL_USAGE = "usage: theoria install";
const UNINSTALL_USAGE = "usage: theoria uninstall";

class UsageError extends Error {}

function briefText(value: string, signal: AbortSignal) {
  return resolveBrief(existsSync(value) && statSync(value).isFile() ? readFileSync(value, "utf8") : value, { signal });
}

function openBrowser(url: string, app: boolean): void {
  if (process.env.THEORIA_NO_BROWSER === "1") return;
  const { file, args } = browserCommand(url, process.platform, app, dataDir());
  spawn(file, args, { stdio: "ignore" }).once("error", (error) => process.stderr.write(`theoria: ${file}: ${error.message}\n`));
}

async function reusableServer(file: string): Promise<string | undefined> {
  try {
    const saved = JSON.parse(await readFile(file, "utf8")) as { url?: unknown; pid?: unknown };
    if (typeof saved.url !== "string") return undefined;
    if (typeof saved.pid !== "number") return undefined;
    try {
      process.kill(saved.pid, 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") return undefined;
      if ((error as NodeJS.ErrnoException).code !== "EPERM") return undefined;
    }
    const status = new URL(saved.url);
    const token = status.searchParams.get("token");
    if (token === null) return undefined;
    status.pathname = "/api/status";
    const response = await fetch(status, { signal: AbortSignal.timeout(1_000) });
    if (response.status !== 200) return undefined;
    const current = (await response.json()) as { recent?: unknown; run?: { id?: unknown } | null };
    if (!Array.isArray(current.recent)) return undefined;
    const open = new URL("/api/open", saved.url);
    const opened = await fetch(open, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(typeof current.run?.id === "string" ? { run: current.run.id } : {}),
      signal: AbortSignal.timeout(1_000),
    });
    if (opened.status !== 200) return undefined;
    const result = (await opened.json()) as { url?: unknown };
    return typeof result.url === "string" ? result.url : undefined;
  } catch {
    return undefined;
  }
}

async function removeOwnDiscovery(file: string): Promise<void> {
  try {
    const saved = JSON.parse(await readFile(file, "utf8")) as { pid?: unknown };
    if (saved.pid === process.pid) await unlink(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

// Replay fixtures are consumed in order, so one recording per stage chains into a whole offline run.
function clientFor(replay: string[] | undefined): ModelClient {
  return replay ? new ReplayModelClient(replay.flatMap(readRecordedCompletions)) : liveClient(readSettings(settingsFile()), dataDir());
}

async function withStore<T>(body: (store: RunStore) => T | Promise<T>): Promise<T> {
  const store = new RunStore(path.join(dataDir(), "runs.sqlite"));
  try {
    return await body(store);
  } finally {
    store.close();
  }
}

function formatUsage(usage: { inputTokens: number; outputTokens: number; costUsdEstimate: number }, elapsedMs: number): string {
  return `usage: ${usage.inputTokens} in, ${usage.outputTokens} out, $${usage.costUsdEstimate.toFixed(4)} est, ${(elapsedMs / 1000).toFixed(1)}s`;
}

function printPlan(intake: Intake, tier: Tier | undefined, stderr: NodeJS.WritableStream): void {
  stderr.write(`tier: ${tier ?? `${intake.tier} (proposed)`}\nplan:\n${intake.tree.map((q, i) => `  ${i + 1}. ${q}`).join("\n")}\n`);
  if (intake.criteria) stderr.write(`criteria:\n${intake.criteria.map((c) => `  - ${c.name} (${c.weight})`).join("\n")}\n`);
}

async function main(argv: string[]): Promise<void> {
  const command = argv[0];
  if (command === "--version" && argv.length === 1) { process.stdout.write(`${THEORIA_VERSION}\n`); return; }
  if (command === "install") {
    if (argv.length > 1) throw new UsageError(INSTALL_USAGE);
    await installLauncher();
    return;
  }
  if (command === "uninstall") {
    if (argv.length > 1) throw new UsageError(UNINSTALL_USAGE);
    await uninstallLauncher();
    return;
  }
  if (command === "doctor") {
    if (argv.length > 1) throw new UsageError(DOCTOR_USAGE);
    let settings;
    let settingsCheck;
    try { settings = readSettings(settingsFile()); }
    catch (error) {
      if (!(error instanceof InvalidSettingsFileError)) throw error;
      settings = {};
      settingsCheck = { name: "settings", ok: false as const, fix: error.message.replace(/\s+/g, " ") };
    }
    const checks = [...(settingsCheck ? [settingsCheck] : []), ...await doctor(settings, dataDir())];
    process.stdout.write(`${checks.map(formatCheck).join("\n")}\n`);
    if (checks.some((check) => check.ok === false)) process.exitCode = 1;
    return;
  }
  if (command === "open") {
    const values = (() => {
      try {
        return parseArgs({ args: argv.slice(1), options: { port: { type: "string", default: "0" }, app: { type: "boolean", default: false } } }).values;
      } catch (err) {
        throw new UsageError(`${err instanceof Error ? err.message : String(err)}\n${OPEN_USAGE}`);
      }
    })();
    const port = Number(values.port);
    if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new UsageError(`--port must be an integer from 0 to 65535\n${OPEN_USAGE}`);
    const discoveryFile = path.join(dataDir(), "server.json");
    const existing = await reusableServer(discoveryFile);
    if (existing) {
      process.stdout.write(`${existing}\n`);
      openBrowser(existing, values.app);
      return;
    }
    const store = new RunStore(path.join(dataDir(), "runs.sqlite"));
    const gui = await serve({ port, store, settingsFile: settingsFile(), clientForSettings: () => liveClient(readSettings(settingsFile()), dataDir()) });
    const discovery = `${JSON.stringify({ url: gui.url, pid: process.pid, startedAt: Date.now() }, null, 2)}\n`;
    try {
      while (true) {
        try {
          await writeFile(discoveryFile, discovery, { mode: 0o600, flag: "wx" });
          break;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
          const winner = await reusableServer(discoveryFile);
          if (winner) {
            process.stdout.write(`${winner}\n`);
            openBrowser(winner, values.app);
            return;
          }
          await unlink(discoveryFile).catch((unlinkError: NodeJS.ErrnoException) => {
            if (unlinkError.code !== "ENOENT") throw unlinkError;
          });
        }
      }
      const pageUrl = gui.openUrl();
      process.stdout.write(`${pageUrl}\n`);
      const stop = () => {
        gui.close().catch((error: unknown) => process.stderr.write(`theoria: ${error instanceof Error ? error.message : String(error)}\n`));
      };
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
      openBrowser(pageUrl, values.app);
      await gui.closed;
    } finally {
      await gui.close();
      store.close();
      await removeOwnDiscovery(discoveryFile);
    }
    return;
  }
  if (command === "calibrate") {
    const values = (() => {
      try {
        return parseArgs({
          args: argv.slice(1),
          options: {
            briefs: { type: "string" },
            out: { type: "string" },
            mode: { type: "string", default: "research" },
            resume: { type: "boolean", default: false },
            replay: { type: "string", multiple: true },
          },
        }).values;
      } catch (err) {
        throw new UsageError(`${err instanceof Error ? err.message : String(err)}\n${CALIBRATE_USAGE}`);
      }
    })();
    if (values.replay === undefined && process.env.THEORIA_LIVE_MODEL !== "1") {
      throw new Error("calibrate requires THEORIA_LIVE_MODEL=1 for a live run");
    }
    if (values.briefs === undefined || values.briefs.trim() === "") throw new UsageError(`--briefs is required\n${CALIBRATE_USAGE}`);
    if (values.out === undefined || values.out.trim() === "") throw new UsageError(`--out is required\n${CALIBRATE_USAGE}`);
    if (values.replay && values.replay.length !== 1) throw new UsageError(`--replay takes one fixture directory\n${CALIBRATE_USAGE}`);
    const calibrationMode = ModeSchema.safeParse(values.mode);
    if (!calibrationMode.success) throw new UsageError(`--mode must be research or decision\n${CALIBRATE_USAGE}`);
    const controller = new AbortController();
    process.once("SIGINT", () => controller.abort());
    await calibrate({
      briefsFile: values.briefs,
      outDir: values.out,
      mode: calibrationMode.data,
      resume: values.resume,
      settings: readSettings(settingsFile()),
      ...(values.replay?.[0] ? { replayDir: values.replay[0] } : {}),
      signal: controller.signal,
    });
    return;
  }
  if (command === "runs") {
    if (argv.length > 1) throw new UsageError(RUNS_USAGE);
    await withStore((store) => {
      for (const run of store.listRuns().reverse()) {
        process.stdout.write(`${run.id}  ${run.status.padEnd(7)}  ${new Date(run.created_at).toISOString()}  ${run.brief.split("\n", 1)[0]}\n`);
      }
    });
    return;
  }
  if (command === "resume") {
    const { values, positionals } = (() => {
      try {
        return parseArgs({ args: argv.slice(1), options: { replay: { type: "string", multiple: true } }, allowPositionals: true });
      } catch (err) {
        throw new UsageError(`${err instanceof Error ? err.message : String(err)}\n${RESUME_USAGE}`);
      }
    })();
    const [runId] = positionals;
    if (runId === undefined || positionals.length !== 1) throw new UsageError(RESUME_USAGE);
    const client = clientFor(values.replay);
    const controller = new AbortController();
    process.once("SIGINT", () => controller.abort());
    await withStore(async (store) => {
      const { report, usage, elapsedMs } = await resumeRun(runId, {
        client,
        store,
        signal: controller.signal,
        decide: (card) => Promise.resolve(headlessAnswer(card)),
      });
      process.stdout.write(`${report.trimEnd()}\n\n${formatUsage(usage, elapsedMs)}\n`);
    });
    return;
  }
  if (command !== "run") {
    throw new UsageError(`${RUN_USAGE}\n${RESUME_USAGE}\n${RUNS_USAGE}\n${CALIBRATE_USAGE}\n${OPEN_USAGE}\n${INSTALL_USAGE}\n${UNINSTALL_USAGE}\n${DOCTOR_USAGE}`);
  }
  const values = (() => {
    try {
      return parseArgs({
        args: argv.slice(1),
        options: {
          brief: { type: "string" },
          mode: { type: "string" },
          tier: { type: "string" },
          "use-defaults": { type: "boolean", default: false },
          replay: { type: "string", multiple: true },
        },
      }).values;
    } catch (err) {
      throw new UsageError(`${err instanceof Error ? err.message : String(err)}\n${RUN_USAGE}`);
    }
  })();
  const brief = values.brief;
  if (brief === undefined || brief.trim() === "") throw new UsageError(`--brief is required\n${RUN_USAGE}`);
  const mode = ModeSchema.safeParse(values.mode);
  if (!mode.success) throw new UsageError(`--mode must be research or decision\n${RUN_USAGE}`);
  const tier = values.tier === undefined ? undefined : TierSchema.safeParse(values.tier);
  if (tier?.success === false) throw new UsageError(`--tier must be quick, standard, deep or exhaustive\n${RUN_USAGE}`);

  const client = clientFor(values.replay);
  const controller = new AbortController();
  process.once("SIGINT", () => controller.abort());
  await withStore(async (store) => {
    const { report, usage, elapsedMs } = await runBrief(
      { ...(await briefText(brief, controller.signal)), mode: mode.data, tier: tier?.data },
      {
        client,
        store,
        signal: controller.signal,
        confirm: async (intake) => {
          const answers = values["use-defaults"] ? useDefaults(intake) : await askOnStdin(intake, process.stderr);
          printPlan(intake, tier?.data, process.stderr);
          return { answers, tree: intake.tree, tier: tier?.data ?? intake.tier, criteria: intake.criteria };
        },
        decide: (card) => Promise.resolve(headlessAnswer(card)),
      },
    );
    process.stdout.write(`${report.trimEnd()}\n\n${formatUsage(usage, elapsedMs)}\n`);
  });
}

main(process.argv.slice(2)).catch((err: unknown) => {
  if (err instanceof UsageError) {
    process.stderr.write(`${err.message}\n`);
    process.exitCode = 2;
    return;
  }
  process.stderr.write(`theoria: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
});
