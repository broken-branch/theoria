import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { RunStore, type Intake, type Scope } from "@theoria/core";
import { serve } from "@theoria/gui";
import { ReplayModelClient, readRecordedCompletions } from "@theoria/providers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const MAIN = path.resolve(import.meta.dirname, "main.ts");
const FIXTURES = path.resolve(import.meta.dirname, "../../../fixtures");
const REPLAY = ["m1-intake", "m1-scope", "m1-research/round-1", "m1-research/round-2", "m1-research/escalation", "m1-write"].flatMap(
  (name) => ["--replay", path.join(FIXTURES, `${name}.json`)],
);
let home: string;

beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), "theoria-cli-"));
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

async function theoria(stdin: string, ...args: string[]) {
  const child = promisify(execFile)(process.execPath, [MAIN, ...args], { env: { ...process.env, THEORIA_HOME: home, THEORIA_NO_BROWSER: "1" } });
  child.child.stdin?.end(stdin);
  try {
    const { stdout, stderr } = await child;
    return { code: 0, stdout, stderr };
  } catch (err) {
    const failure = err as { code: number; stdout: string; stderr: string };
    return { code: failure.code, stdout: failure.stdout, stderr: failure.stderr };
  }
}

it("prints the CLI package version", async () => {
  const { version } = JSON.parse(readFileSync(path.resolve(import.meta.dirname, "../package.json"), "utf8")) as { version: string };
  expect(await theoria("", "--version")).toMatchObject({ code: 0, stdout: `${version}\n`, stderr: "" });
});

describe("theoria open", () => {
  it("returns to the run held by an existing server", async () => {
    const store = new RunStore(path.join(home, "runs.sqlite"));
    const client = new ReplayModelClient(readRecordedCompletions(path.join(FIXTURES, "m1-calibration/replay.json")));
    const gui = await serve({ port: 0, store, client });

    try {
      writeFileSync(path.join(home, "server.json"), JSON.stringify({ url: gui.url, pid: process.pid, startedAt: Date.now(), instanceId: gui.instanceId }));
      const response = await fetch(new URL("/api/runs" + new URL(gui.url).search, gui.url), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ brief: "Should a small team adopt pnpm workspaces?", mode: "research", audience: "human", stakes: "normal" }),
      });
      const parked = await response.json() as { id: string };
      expect(response.status).toBe(201);

      const opened = await theoria("", "open");

      expect(opened.code).toBe(0);
      expect(opened.stderr).toBe("");
      const pageUrl = opened.stdout.trim();
      expect(pageUrl).toMatch(new RegExp(`^${new URL(gui.url).origin.replaceAll(".", "\\.")}\\/open\\/[A-Za-z0-9_-]+$`));
      expect(pageUrl).not.toContain("token=");
      const redirect = await fetch(pageUrl, { redirect: "manual" });
      expect(redirect.headers.get("location")).toBe(`/?run=${parked.id}`);
    } finally {
      await gui.close();
      store.close();
    }
  });

  it("ignores a dead discovery pid without probing its replacement server", async () => {
    let requests = 0;
    const foreign = createServer((_request, response) => {
      requests += 1;
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ recent: [] }));
    });
    await new Promise<void>((resolve) => foreign.listen(0, "127.0.0.1", resolve));

    const port = (foreign.address() as AddressInfo).port;
    writeFileSync(
      path.join(home, "server.json"),
      JSON.stringify({ url: `http://127.0.0.1:${port}/?token=dead-token`, pid: 999_999_999, startedAt: Date.now() }),
    );
    const child = spawn(process.execPath, [MAIN, "open", "--port", "0"], {
      env: { ...process.env, THEORIA_HOME: home, THEORIA_NO_BROWSER: "1" },
    });
    const lines = createInterface({ input: child.stdout });
    try {
      const [line] = await once(lines, "line") as [string];
      expect(line).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/open\/[A-Za-z0-9_-]+$/);
      expect(new URL(line).port).not.toBe(String(port));
      expect(requests).toBe(0);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGINT");
      await once(child, "exit");
      lines.close();
      await new Promise<void>((resolve, reject) => foreign.close((error) => error ? reject(error) : resolve()));
    }
  });

  it("replaces an unchanged discovery file with a live but foreign pid", async () => {
    let requests = 0;
    const foreign = createServer((_request, response) => {
      requests++;
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ instanceId: "foreign-id" }));
    });
    await new Promise<void>((resolve) => foreign.listen(0, "127.0.0.1", resolve));
    const port = (foreign.address() as AddressInfo).port;
    const discoveryFile = path.join(home, "server.json");
    writeFileSync(discoveryFile, JSON.stringify({ url: `http://127.0.0.1:${port}/?token=stale-token`, pid: process.pid, instanceId: "old-id" }));
    const child = spawn(process.execPath, [MAIN, "open", "--port", "0"], {
      env: { ...process.env, THEORIA_HOME: home, THEORIA_NO_BROWSER: "1" },
    });
    const lines = createInterface({ input: child.stdout });
    try {
      const [line] = await once(lines, "line") as [string];
      expect(line).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/open\/[A-Za-z0-9_-]+$/);
      expect(new URL(line).port).not.toBe(String(port));
      expect(requests).toBe(4);
      expect(JSON.parse(readFileSync(discoveryFile, "utf8"))).toMatchObject({ pid: child.pid });
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGINT");
      await once(child, "exit");
      lines.close();
      await new Promise<void>((resolve, reject) => foreign.close((error) => error ? reject(error) : resolve()));
    }
  });

  it("gives concurrent opens one serving URL and one discovery file", async () => {
    new RunStore(path.join(home, "runs.sqlite")).close();
    const children = [0, 1].map(() => {
      const child = spawn(process.execPath, [MAIN, "open", "--port", "0"], {
        env: { ...process.env, THEORIA_HOME: home, THEORIA_NO_BROWSER: "1" },
      });
      const lines = createInterface({ input: child.stdout });
      let stderr = "";
      child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
        stderr += chunk;
      });
      const exited = once(child, "exit");
      const url = Promise.race([
        once(lines, "line").then(([line]) => line as string),
        exited.then(() => { throw new Error(`theoria open exited before printing a URL: ${stderr}`); }),
      ]);
      return { child, lines, exited, url, stderr: () => stderr };
    });

    try {
      const urls = await Promise.all(children.map(({ url }) => url));
      expect(urls).toEqual(urls.map(() => expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/open\/[A-Za-z0-9_-]+$/)));
      expect(urls.every((url) => !url.includes("token="))).toBe(true);
      expect(new Set(urls.map((url) => new URL(url).origin)).size).toBe(1);
      expect((await fetch(urls[0]!, { redirect: "manual" })).status).toBe(303);
      const discovery = path.join(home, "server.json");
      const saved = JSON.parse(readFileSync(discovery, "utf8")) as { url: string; pid: number; startedAt: number; instanceId: string };
      expect(saved).toMatchObject({ url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/\?token=/), pid: expect.any(Number), startedAt: expect.any(Number), instanceId: expect.stringMatching(/^[A-Za-z0-9_-]+$/) });
      expect(new URL(saved.url).origin).toBe(new URL(urls[0]!).origin);
      expect(children.map(({ child }) => child.pid)).toContain(saved.pid);
      expect(statSync(discovery).mode & 0o777).toBe(0o600);
    } finally {
      for (const { child } of children) {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGINT");
      }
      await Promise.all(children.map(({ exited }) => exited));
      for (const { lines } of children) lines.close();
    }
    expect(existsSync(path.join(home, "server.json"))).toBe(false);
    expect(children.map(({ stderr }) => stderr())).toEqual(["", ""]);
  });
});

describe("theoria run", () => {
  it("rejects a non-Claude researcher at startup before a paid run can reach the web-tool error", async () => {
    writeFileSync(
      path.join(home, "settings.json"),
      JSON.stringify({
        roles: {
          researcher: { provider: "openai-compatible", model: "remote", baseUrl: "https://example.test/v1" },
        },
      }),
    );

    const { code, stderr } = await theoria("", "run", "--brief", "b", "--mode", "research", "--tier", "quick", "--use-defaults");

    expect(code).toBe(1);
    expect(stderr).toContain("researcher role needs search");
    expect(stderr).not.toContain("offers no web tools");
  });

  it("with --use-defaults asks nothing and prints the report and usage line", async () => {
    const { code, stdout, stderr } = await theoria("", "run", "--brief", "Should a small team adopt pnpm workspaces?", "--mode", "research", "--tier", "deep", "--use-defaults", ...REPLAY);

    expect(code).toBe(0);
    expect(stderr).not.toContain("number or answer");
    expect(stdout).toContain("# Research report: should a small team adopt pnpm workspaces?");
    expect(stdout.trimEnd().split("\n").at(-1)).toBe("usage: 73350 in, 3110 out, $0.5962 est, 350.7s");
  });

  it("without --tier runs at the tier intake proposes and prints it as proposed", async () => {
    // Intake proposes quick; the recorded quick round is round-1's lead with its first assignment and that researcher.
    const replay = ["m1-intake.json", "m1-scope.json", "m1-research/quick-round.json", "m1-write.json"].map((name) => path.join(FIXTURES, name)).flatMap((file) => ["--replay", file]);
    const { code, stderr } = await theoria("", "run", "--brief", "b", "--mode", "research", "--use-defaults", ...replay);

    expect(code).toBe(0);
    expect(stderr).toContain("tier: quick (proposed)");
    const store = new RunStore(path.join(home, "runs.sqlite"));
    expect(store.listRuns()[0]?.tier).toBe("quick");
    store.close();
  });

  it("lists each question's choices numbered on stderr and reads a number or free text", async () => {
    const { code, stderr } = await theoria("3\nonly for tests\n", "run", "--brief", "b", "--mode", "research", "--tier", "deep", ...REPLAY);

    expect(code).toBe(0);
    expect(stderr).toContain("1. How many packages will the monorepo hold in its first year?\n   1) one\n   2) two to five (default)\n   3) six or more\n   number or answer [2] ");
    expect(stderr).toContain("tier: deep");
    const store = new RunStore(path.join(home, "runs.sqlite"));
    expect(store.listRuns()[0]?.plan?.answers.map((a) => a.answer)).toEqual(["six or more", "only for tests"]);
    store.close();
  });

  it("takes the default for an empty answer line", async () => {
    const { code } = await theoria("\n\n", "run", "--brief", "b", "--mode", "research", "--tier", "deep", ...REPLAY);

    expect(code).toBe(0);
    const store = new RunStore(path.join(home, "runs.sqlite"));
    expect(store.listRuns()[0]?.plan?.answers.map((a) => a.answer)).toEqual(["two to five", "no"]);
    store.close();
  });

  it("fails with a message when stdin ends before every question is answered", async () => {
    const { code, stderr } = await theoria("twelve\n", "run", "--brief", "b", "--mode", "research", ...REPLAY);
    expect(code).toBe(1);
    expect(stderr).toContain("stdin closed before every question was answered");
  });

  it("with --brief as a URL runs on the page's text", async () => {
    const pages = createServer((_request, response) => response.end("<p>Should a small team adopt <em>pnpm</em> workspaces?</p>"));
    await new Promise<void>((resolve) => pages.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${(pages.address() as AddressInfo).port}`;
    try {
      const { code } = await theoria("", "run", "--brief", `${origin}/brief`, "--mode", "research", "--tier", "deep", "--use-defaults", ...REPLAY);
      expect(code).toBe(0);
      const store = new RunStore(path.join(home, "runs.sqlite"));
      const run = store.listRuns()[0];
      store.close();
      expect(run?.brief).toBe(`Brief from ${origin}/brief:\n\nShould a small team adopt pnpm workspaces?`);
    } finally {
      pages.close();
    }
  });

  it("refuses an old tier letter with the usage line naming all four tiers", async () => {
    const { code, stderr } = await theoria("", "run", "--brief", "x", "--mode", "research", "--tier", "M", ...REPLAY);
    expect(code).toBe(2);
    expect(stderr).toContain("--tier must be quick, standard, deep or exhaustive");
    expect(stderr).toContain("[--tier quick|standard|deep|exhaustive]");
  });

  it("refuses a bad mode with a message and exit code 2", async () => {
    const { code, stderr } = await theoria("", "run", "--brief", "x", "--mode", "guess", ...REPLAY);
    expect(code).toBe(2);
    expect(stderr).toContain("--mode must be research or decision");
  });
});

describe("theoria resume and runs", () => {
  /** A `running` row a dead process left after SCOPE, in the test's data directory. */
  function orphanedAfterScope(store: RunStore): string {
    const intake = readRecordedCompletions(path.join(FIXTURES, "m1-intake.json"))[0]?.output as Intake;
    const scope = readRecordedCompletions(path.join(FIXTURES, "m1-scope.json"))[0]?.output as Scope;
    const run = store.createRun({ brief: "Should a small team adopt pnpm workspaces?\n\nMore of the brief.", mode: "research", tier: "quick" });
    store.setPlan(run.id, "quick", {
      answers: intake.questions.map((question) => ({ question: question.question, answer: question.default, default_taken: true })),
      tree: intake.tree,
    });
    store.setScope(run.id, scope);
    return run.id;
  }

  it("lists each run's id, status, time and the brief's first line, newest first", async () => {
    const store = new RunStore(path.join(home, "runs.sqlite"));
    const orphan = orphanedAfterScope(store);
    // A later millisecond, so the order is a fact of the rows and not of insertion.
    await new Promise((resolve) => setTimeout(resolve, 5));
    const parked = store.createRun({ brief: "parked at Clarify", mode: "research", tier: "standard" });
    store.finishRun(parked.id, { status: "failed" });
    store.close();

    const { code, stdout } = await theoria("", "runs");

    expect(code).toBe(0);
    const lines = stdout.trimEnd().split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(new RegExp(`^${parked.id}  failed   \\d{4}-\\d{2}-\\d{2}T[0-9:.]+Z  parked at Clarify$`));
    expect(lines[1]).toMatch(new RegExp(`^${orphan}  running  \\d{4}-\\d{2}-\\d{2}T[0-9:.]+Z  Should a small team adopt pnpm workspaces\\?$`));
  });

  it("resumes an interrupted run from its scope and prints the report and usage line", async () => {
    const store = new RunStore(path.join(home, "runs.sqlite"));
    const orphan = orphanedAfterScope(store);
    store.close();
    const { code, stdout, stderr } = await theoria("", "resume", orphan, "--replay", path.join(FIXTURES, "m1-research/quick-round.json"), "--replay", path.join(FIXTURES, "m1-write.json"));

    expect(code, stderr).toBe(0);
    expect(stdout).toContain("# Research report: should a small team adopt pnpm workspaces?");
    expect(stdout.trimEnd().split("\n").at(-1)).toMatch(/^usage: \d+ in, \d+ out, \$[\d.]+ est, [\d.]+s$/);
    const reopened = new RunStore(path.join(home, "runs.sqlite"));
    expect(reopened.getRun(orphan)?.status).toBe("done");
    reopened.close();
  });

  it("marks a run with no plan failed and says so", async () => {
    const store = new RunStore(path.join(home, "runs.sqlite"));
    const parked = store.createRun({ brief: "parked", mode: "research", tier: "standard" });
    store.close();

    const { code, stderr } = await theoria("", "resume", parked.id, "--replay", path.join(FIXTURES, "m1-write.json"));

    expect(code).toBe(1);
    expect(stderr).toBe(`theoria: run ${parked.id} was interrupted at Clarify, before its plan was confirmed; marked failed\n`);
    const reopened = new RunStore(path.join(home, "runs.sqlite"));
    expect(reopened.getRun(parked.id)?.status).toBe("failed");
    reopened.close();
  });

  it("refuses resume without a run id", async () => {
    const { code, stderr } = await theoria("", "resume");
    expect(code).toBe(2);
    expect(stderr).toContain("usage: theoria resume <run id>");
  });
});

describe("theoria calibrate", () => {
  const calibrationFixtures = path.join(FIXTURES, "m1-calibration");

  it("refuses a run-only tier option", async () => {
    const { code, stderr } = await theoria(
      "",
      "calibrate",
      "--briefs",
      path.join(calibrationFixtures, "briefs.md"),
      "--out",
      home,
      "--replay",
      calibrationFixtures,
      "--tier",
      "deep",
    );

    expect(code).toBe(2);
    expect(stderr).toContain("Unknown option '--tier'");
  });

  it("walks Quick through Exhaustive by changing sub-questions, researchers, rounds, claims, tools and ceiling one notch at a time", async () => {
    const out = path.join(home, "calibration");
    const { code, stderr } = await theoria(
      "",
      "calibrate",
      "--briefs",
      path.join(calibrationFixtures, "briefs.md"),
      "--out",
      out,
      "--replay",
      calibrationFixtures,
    );

    expect(code, stderr).toBe(0);
    const rows = readFileSync(path.join(out, "calibration.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(rows.map(({ subQuestions, researchers, rounds, claims, searches, fetches, tokenCeiling }) => [subQuestions, researchers, rounds, claims, searches, fetches, tokenCeiling])).toEqual([
      [3, 1, 1, 4, 4, 2, 300_000],
      [8, 1, 1, 4, 4, 2, 300_000],
      [8, 3, 1, 4, 4, 2, 300_000],
      [8, 3, 1, 16, 4, 2, 300_000],
      [8, 3, 1, 16, 15, 10, 300_000],
      [8, 3, 1, 16, 15, 10, 1_200_000],
      [8, 4, 1, 16, 15, 10, 1_200_000],
      [8, 4, 2, 16, 15, 10, 1_200_000],
      [8, 4, 2, 16, 40, 30, 1_200_000],
      [8, 4, 2, 16, 40, 30, 2_500_000],
      [8, 4, 3, 16, 40, 30, 2_500_000],
      [8, 4, 3, 16, 100, 70, 2_500_000],
      [8, 4, 3, 16, 100, 70, 5_000_000],
    ]);
    expect(rows.every((row) => row.grade === "" && row.stopReason === "novelty" && row.verified === 0)).toBe(true);
    expect(rows.map((row) => row.tier)).toEqual([
      "quick", "quick", "quick", "quick", "quick", "standard", "quick", "quick", "quick", "deep", "quick", "quick", "exhaustive",
    ]);
    expect(rows.every((row) => typeof row.reportPath === "string" && existsSync(path.join(out, String(row.reportPath))))).toBe(true);
  });

  it("with --mode decision runs every step as a decision run and writes the rendered record", async () => {
    const out = path.join(home, "decision");
    const { code, stderr } = await theoria(
      "",
      "calibrate",
      "--briefs",
      path.join(calibrationFixtures, "briefs.md"),
      "--out",
      out,
      "--mode",
      "decision",
      "--replay",
      path.join(FIXTURES, "m4-decision/calibration"),
    );

    expect(code, stderr).toBe(0);
    const rows = readFileSync(path.join(out, "calibration.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(rows).toHaveLength(13);
    expect(rows.map((row) => row.tier)).toEqual([
      "quick", "quick", "quick", "quick", "quick", "standard", "quick", "quick", "quick", "deep", "quick", "quick", "exhaustive",
    ]);
    const report = readFileSync(path.join(out, "brief-01-step-01.md"), "utf8");
    expect(report).toContain("# Recommendation");
    expect(report).not.toContain("## Evidence matrix");
    expect(report).toContain("## What would change the answer");
  });

  it("with --resume preserves reports and rows for steps already recorded", async () => {
    const out = path.join(home, "resume");
    const args = [
      "calibrate",
      "--briefs",
      path.join(calibrationFixtures, "briefs.md"),
      "--out",
      out,
      "--replay",
      calibrationFixtures,
    ];
    expect((await theoria("", ...args)).code).toBe(0);
    const report = path.join(out, "brief-01-step-01.md");
    const jsonl = path.join(out, "calibration.jsonl");
    writeFileSync(report, "the maintainer's grade notes\n");
    const rows = readFileSync(jsonl, "utf8").trim().split("\n");
    rows[0] = JSON.stringify({ ...(JSON.parse(rows[0] ?? "{}") as object), grade: 4 });
    writeFileSync(jsonl, `${rows.join("\n")}\n`);

    expect((await theoria("", ...args, "--resume")).code).toBe(0);
    expect(readFileSync(report, "utf8")).toBe("the maintainer's grade notes\n");
    expect(readFileSync(jsonl, "utf8").trim().split("\n")).toHaveLength(13);
  });

  it("refuses a live calibration unless THEORIA_LIVE_MODEL=1 is set", async () => {
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== "THEORIA_LIVE_MODEL"));
    const child = promisify(execFile)(process.execPath, [MAIN, "calibrate", "--briefs", "briefs.md", "--out", home], { env });
    const failure = await child.then(
      () => undefined,
      (error: unknown) => error as { code: number; stderr: string },
    );
    expect(failure?.code).toBe(1);
    expect(failure?.stderr).toBe("theoria: calibrate requires THEORIA_LIVE_MODEL=1 for a live run\n");
  });
});
