import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { RunStore } from "@theoria/core";
import { ReplayModelClient, readRecordedCompletions, type CompleteRequest, type ModelClient } from "@theoria/providers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { serve, type GuiServer } from "./serve.ts";

const dirs: string[] = [];
const servers: GuiServer[] = [];
const INTAKE = path.resolve(import.meta.dirname, "../../../fixtures/m1-intake.json");

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(servers.splice(0).map((server) => server.close()));
  dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});

function store(): RunStore {
  const dir = mkdtempSync(path.join(os.tmpdir(), "theoria-gui-"));
  dirs.push(dir);
  return new RunStore(path.join(dir, "runs.sqlite"));
}

/** A loopback page for a URL brief, as the verifier tests serve one for a citation. */
async function pageServer(): Promise<{ server: Server; origin: string }> {
  const server = createServer((request, response) => {
    if (request.url === "/brief") response.end("<html><body><h1>The brief</h1><p>Should a small team adopt pnpm workspaces?</p></body></html>");
    else response.writeHead(404).end("not found");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

function apiUrl(server: GuiServer, pathname: string): URL {
  const url = new URL(server.url);
  url.pathname = pathname;
  return url;
}

async function openSession(server: GuiServer, body: { run?: string; brief?: string } = {}) {
  const minted = await fetch(apiUrl(server, "/api/open"), { method: "POST", body: JSON.stringify(body) });
  const { url } = await minted.json() as { url: string };
  const opened = await fetch(url, { redirect: "manual" });
  return { minted, url, opened, cookie: opened.headers.get("set-cookie")?.split(";", 1)[0] ?? "" };
}

describe("serve", () => {
  it("serves a session cookie, rejects missing or wrong credentials, and refuses a foreign origin", async () => {
    const runStore = store();
    const server = await serve({ port: 0, store: runStore, client: new ReplayModelClient([]) });
    servers.push(server);
    const { cookie } = await openSession(server);
    const root = new URL("/", server.url);

    expect((await fetch(root, { headers: { cookie } })).status).toBe(200);
    expect((await fetch(root)).status).toBe(401);
    expect((await fetch(root, { headers: { cookie: "theoria_session=wrong" } })).status).toBe(401);
    expect((await fetch(root, { headers: { cookie, origin: "http://example.test" } })).status).toBe(403);
    runStore.close();
  });

  it("mints same-origin one-time URLs only for authorized, valid targets", async () => {
    const runStore = store();
    const server = await serve({ port: 0, store: runStore, client: new ReplayModelClient([]) });
    servers.push(server);

    const opened = await openSession(server);
    expect(await (await fetch(new URL("/api/status", server.url))).json()).toEqual({ instanceId: server.instanceId });
    expect(opened.minted.status).toBe(200);
    expect(opened.url).toMatch(new RegExp(`^${new URL(server.url).origin.replaceAll(".", "\\.")}\\/open\\/[A-Za-z0-9_-]+$`));
    expect(opened.url).not.toContain("token=");
    expect((await fetch(new URL("/api/open", server.url), { method: "POST", body: "{}" })).status).toBe(401);
    expect((await fetch(apiUrl(server, "/api/open"), { method: "POST", body: JSON.stringify({ run: "unknown" }) })).status).toBe(404);
    runStore.close();
  });

  it("sets the session cookie and redirects each open target, consuming the code", async () => {
    const runStore = store();
    const run = runStore.createRun({ brief: "existing", mode: "research", tier: "quick" });
    const server = await serve({ port: 0, store: runStore, client: new ReplayModelClient([]) });
    servers.push(server);

    for (const [body, location] of [
      [{}, "/"],
      [{ run: run.id }, `/?run=${run.id}`],
      [{ brief: "  choose this  " }, "/?brief=choose+this"],
    ] as const) {
      const opened = await openSession(server, body);
      expect(opened.opened.status).toBe(303);
      expect(opened.opened.headers.get("location")).toBe(location);
      expect(opened.opened.headers.get("set-cookie")).toMatch(/^theoria_session=[A-Za-z0-9_-]+; HttpOnly; SameSite=Strict; Path=\/$/);
      const used = await fetch(opened.url, { redirect: "manual" });
      expect(used.status).toBe(404);
      expect(await used.text()).toContain("theoria open");
    }
    runStore.close();
  });

  it("expires an open code after 60 seconds", async () => {
    const runStore = store();
    const server = await serve({ port: 0, store: runStore, client: new ReplayModelClient([]) });
    servers.push(server);
    const minted = await fetch(apiUrl(server, "/api/open"), { method: "POST", body: "{}" });
    const { url } = await minted.json() as { url: string };

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.advanceTimersByTime(60_000);
    expect((await fetch(url, { redirect: "manual" })).status).toBe(404);
    runStore.close();
  });

  it("serves page resources without token query strings", async () => {
    const runStore = store();
    const server = await serve({ port: 0, store: runStore, client: new ReplayModelClient([]) });
    servers.push(server);
    const { cookie } = await openSession(server);
    const headers = { cookie };

    expect(await (await fetch(new URL("/", server.url), { headers })).text()).not.toContain("token=");
    expect(await (await fetch(new URL("/app.js", server.url), { headers })).text()).not.toContain("token=");
    runStore.close();
  });

  it("reports recent runs while idle and the stage plus card wait for an active run", async () => {
    const runStore = store();
    const earlier = runStore.createRun({
      brief: `${"Earlier research ".repeat(6)}more\nsecond line`,
      mode: "research",
      tier: "quick",
    });
    runStore.finishRun(earlier.id, { status: "done", report: "# Earlier" });
    const fixtures = path.resolve(import.meta.dirname, "../../../fixtures");
    const client = new ReplayModelClient([
      ...readRecordedCompletions(path.join(fixtures, "m4-decision/intake.json")),
      ...readRecordedCompletions(path.join(fixtures, "m1-scope.json")),
      ...readRecordedCompletions(path.join(fixtures, "m1-research/round-1.json")),
    ]);
    const server = await serve({ port: 0, store: runStore, client, fetch: () => Promise.resolve(new Response("no quote here")) });
    servers.push(server);

    const idle = await (await fetch(apiUrl(server, "/api/status"))).json() as {
      run: unknown;
      recent: { id: string; brief: string; status: string; finishedAt?: number }[];
    };
    expect(idle.run).toBeNull();
    expect(idle.recent).toEqual([{
      id: earlier.id,
      brief: earlier.brief.split("\n", 1)[0]!.slice(0, 80),
      mode: "research",
      tier: "quick",
      status: "done",
      startedAt: earlier.created_at,
      finishedAt: expect.any(Number),
    }]);

    const created = await fetch(apiUrl(server, "/api/runs"), {
      method: "POST",
      body: JSON.stringify({ brief: "Choose a package manager", mode: "decision", audience: "human" }),
    });
    const proposal = await created.json() as { id: string; proposal: { questions: { default: string }[]; tree: string[] } };
    await fetch(apiUrl(server, `/api/runs/${proposal.id}/confirm`), {
      method: "POST",
      body: JSON.stringify({
        answers: proposal.proposal.questions.map((question) => question.default),
        tree: proposal.proposal.tree,
        tier: "standard",
      }),
    });

    await vi.waitFor(async () => {
      const status = await (await fetch(apiUrl(server, "/api/status"))).json() as {
        run: { id: string; stage: string; waiting: string; spend: { tokens: number; tokenCeiling: number } } | null;
      };
      expect(status.run).toMatchObject({
        id: proposal.id,
        stage: "decision",
        waiting: "card",
        spend: { tokens: expect.any(Number), tokenCeiling: 1_200_000 },
      });
    });
    runStore.close();
  });

  it("refuses four Quick sub-questions; changing the Quick cap to four turns this red", async () => {
    const runStore = store();
    const client = new ReplayModelClient(readRecordedCompletions(INTAKE));
    const server = await serve({ port: 0, store: runStore, client });
    servers.push(server);
    const created = await fetch(apiUrl(server, "/api/runs"), {
      method: "POST",
      body: JSON.stringify({ brief: "brief", mode: "research", audience: "human" }),
    });
    const proposal = await created.json() as { id: string; proposal: { questions: { default: string }[] } };
    const response = await fetch(apiUrl(server, `/api/runs/${proposal.id}/confirm`), {
      method: "POST",
      body: JSON.stringify({
        answers: proposal.proposal.questions.map((question) => question.default),
        tree: ["one", "two", "three", "four"],
        tier: "quick",
      }),
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Quick researches at most 3 sub-questions: remove 1 or pick Standard" });
    runStore.close();
  });

  it("writes up without another decision when Stop was pressed during the final round", async () => {
    const runStore = store();
    const replay = new ReplayModelClient([
      ...readRecordedCompletions(INTAKE),
      ...readRecordedCompletions(path.resolve(import.meta.dirname, "../../../fixtures/m1-scope.json")),
      ...readRecordedCompletions(path.resolve(import.meta.dirname, "../../../fixtures/m1-research/quick-round.json")),
      ...readRecordedCompletions(path.resolve(import.meta.dirname, "../../../fixtures/m1-write.json")),
    ]);
    let researcherStarted!: () => void;
    let releaseResearcher!: () => void;
    const started = new Promise<void>((resolve) => { researcherStarted = resolve; });
    const released = new Promise<void>((resolve) => { releaseResearcher = resolve; });
    const client = {
      events: replay.events,
      async complete(request: CompleteRequest<unknown>) {
        if (request.role === "researcher") {
          researcherStarted();
          await released;
        }
        return replay.complete(request as CompleteRequest<never> & { schema?: undefined });
      },
    } as ModelClient;
    const server = await serve({ port: 0, store: runStore, client });
    servers.push(server);

    const created = await fetch(apiUrl(server, "/api/runs"), {
      method: "POST",
      body: JSON.stringify({ brief: "brief", mode: "research", audience: "human" }),
    });
    const proposal = await created.json() as { id: string; proposal: { questions: { default: string }[]; tree: string[] } };
    await fetch(apiUrl(server, `/api/runs/${proposal.id}/confirm`), {
      method: "POST",
      body: JSON.stringify({
        answers: proposal.proposal.questions.map((question) => question.default),
        tree: proposal.proposal.tree,
        tier: "quick",
      }),
    });
    await started;
    await fetch(apiUrl(server, `/api/runs/${proposal.id}/stop`), { method: "POST" });
    releaseResearcher();

    await vi.waitFor(() => expect(runStore.getRun(proposal.id)?.status).toBe("done"));
    expect(runStore.getRun(proposal.id)?.research?.stopReason).toBe("rounds");
    const response = await fetch(apiUrl(server, `/api/runs/${proposal.id}/decide`), {
      method: "POST",
      body: JSON.stringify({ decision: "spend" }),
    });
    expect(response.status).toBe(409);
    runStore.close();
  });

  it("answers a card only with one of its options", async () => {
    const runStore = store();
    const fixtures = path.resolve(import.meta.dirname, "../../../fixtures");
    // Hand-derived from fixtures/m1-research: the quick round is its first lead and researcher; no page serves its quote.
    const client = new ReplayModelClient([
      ...readRecordedCompletions(path.join(fixtures, "m4-decision/intake.json")),
      ...readRecordedCompletions(path.join(fixtures, "m1-scope.json")),
      ...readRecordedCompletions(path.join(fixtures, "m1-research/quick-round.json")),
      ...readRecordedCompletions(path.join(fixtures, "m4-decision/write.json")),
    ]);
    const server = await serve({ port: 0, store: runStore, client, fetch: () => Promise.resolve(new Response("no quote here")) });
    servers.push(server);

    const created = await fetch(apiUrl(server, "/api/runs"), {
      method: "POST",
      body: JSON.stringify({ brief: "brief", mode: "decision", audience: "human", stakes: "high" }),
    });
    const proposal = await created.json() as { id: string; proposal: { questions: { default: string }[]; tree: string[] } };
    expect(runStore.getRun(proposal.id)?.stakes).toBe("high");
    await fetch(apiUrl(server, `/api/runs/${proposal.id}/confirm`), {
      method: "POST",
      body: JSON.stringify({ answers: proposal.proposal.questions.map((question) => question.default), tree: proposal.proposal.tree, tier: "quick" }),
    });
    const decide = async (decision: string) => {
      const response = await fetch(apiUrl(server, `/api/runs/${proposal.id}/decide`), { method: "POST", body: JSON.stringify({ decision }) });
      return { status: response.status, body: await response.json() as { error?: string } };
    };
    const waitForCard = () => vi.waitFor(async () => expect((await decide("not an option")).status).toBe(400));

    await waitForCard();
    expect((await decide("Adopt yarn")).body).toEqual({ error: '"Adopt yarn" is not one of the card\'s options' });
    expect((await decide("Do nothing")).status).toBe(202);
    await vi.waitFor(() => expect(runStore.getRun(proposal.id)?.status).toBe("done"));
    runStore.close();
  });

  it("after Stop writes up the budget fork alone and still puts a decision card to the user", async () => {
    const runStore = store();
    const fixtures = path.resolve(import.meta.dirname, "../../../fixtures");
    // The stakes replay above, stopped during its only researcher: the budget fork is answered for the user, the stakes card is not.
    const replay = new ReplayModelClient([
      ...readRecordedCompletions(path.join(fixtures, "m4-decision/intake.json")),
      ...readRecordedCompletions(path.join(fixtures, "m1-scope.json")),
      ...readRecordedCompletions(path.join(fixtures, "m1-research/quick-round.json")),
      ...readRecordedCompletions(path.join(fixtures, "m4-decision/write.json")),
    ]);
    let researcherStarted!: () => void;
    let releaseResearcher!: () => void;
    const started = new Promise<void>((resolve) => { researcherStarted = resolve; });
    const released = new Promise<void>((resolve) => { releaseResearcher = resolve; });
    const client = {
      events: replay.events,
      async complete(request: CompleteRequest<unknown>) {
        if (request.role === "researcher") {
          researcherStarted();
          await released;
        }
        return replay.complete(request as CompleteRequest<never> & { schema?: undefined });
      },
    } as ModelClient;
    const server = await serve({ port: 0, store: runStore, client, fetch: () => Promise.resolve(new Response("no quote here")) });
    servers.push(server);

    const created = await fetch(apiUrl(server, "/api/runs"), {
      method: "POST",
      body: JSON.stringify({ brief: "brief", mode: "decision", audience: "human", stakes: "high" }),
    });
    const proposal = await created.json() as { id: string; proposal: { questions: { default: string }[]; tree: string[] } };
    await fetch(apiUrl(server, `/api/runs/${proposal.id}/confirm`), {
      method: "POST",
      body: JSON.stringify({ answers: proposal.proposal.questions.map((question) => question.default), tree: proposal.proposal.tree, tier: "quick" }),
    });
    await started;
    await fetch(apiUrl(server, `/api/runs/${proposal.id}/stop`), { method: "POST" });
    releaseResearcher();
    const decide = (decision: string) => fetch(apiUrl(server, `/api/runs/${proposal.id}/decide`), { method: "POST", body: JSON.stringify({ decision }) });

    await vi.waitFor(async () => expect((await decide("not an option")).status).toBe(400));
    expect((await decide("Do nothing")).status).toBe(202);
    await vi.waitFor(() => expect(runStore.getRun(proposal.id)?.status).toBe("done"));
    runStore.close();
  });

  it("reconstructs claim verification in the event stream for a completed run", async () => {
    const runStore = store();
    const run = runStore.createRun({ brief: "brief", mode: "research", tier: "quick" });
    runStore.setScope(run.id, {
      northStar: "Answer the brief",
      subQuestions: [{ question: "What is supported?", sufficiency: "One primary source" }],
    });
    runStore.setResearch(run.id, { stopReason: "rounds", rounds: [], openQuestions: [1], contradicted: [] });
    runStore.setVerification(run.id, {
      verified: 1,
      flagged: 0,
      dropped: 0,
      elapsedMs: 1,
      claims: [{
        text: "The claim",
        url: "https://example.com/source",
        quote: "Supporting quote",
        confidence: 0.9,
        sub_question: 1,
        load_bearing: true,
        primary: true,
        verification: "verified",
        priorRun: "earlier-run",
      }],
      droppedClaims: [],
    });
    runStore.finishRun(run.id, { status: "done", report: "# Report" });
    const server = await serve({ port: 0, store: runStore, client: new ReplayModelClient([]) });
    servers.push(server);

    const response = await fetch(apiUrl(server, `/runs/${run.id}/events`));
    const reader = response.body!.getReader();
    const { value } = await reader.read();
    await reader.cancel();
    const message = new TextDecoder().decode(value).split("\n").find((line) => line.startsWith("data: "))!;
    const event = JSON.parse(message.slice("data: ".length)) as {
      progress: { audience: string; questions: { claims?: number; known?: { run: string; claims: number } }[]; review: { claims: { verification: string; priorRun?: string }[] } };
    };

    expect(event.progress.audience).toBe("human");
    expect(event.progress.questions[0]).toMatchObject({ claims: 1, known: { run: "earlier-run", claims: 1 } });
    expect(event.progress.review.claims[0]).toMatchObject({ verification: "verified", priorRun: "earlier-run" });
    runStore.close();
  });

  it("rejects a request without the per-launch token", async () => {
    const runStore = store();
    const server = await serve({ port: 0, store: runStore, client: new ReplayModelClient([]) });
    servers.push(server);
    const url = new URL(server.url);

    const response = await fetch(`${url.origin}/`);

    expect(response.status).toBe(401);
    runStore.close();
  });

  it("takes a URL as the brief, storing the page's text and the URL it came from", async () => {
    const runStore = store();
    const pages = await pageServer();
    const server = await serve({ port: 0, store: runStore, client: new ReplayModelClient(readRecordedCompletions(INTAKE)) });
    servers.push(server);
    try {
      const created = await fetch(apiUrl(server, "/api/runs"), {
        method: "POST",
        body: JSON.stringify({ brief: `${pages.origin}/brief`, mode: "research", audience: "human" }),
      });
      expect(created.status).toBe(201);
      const { id } = await created.json() as { id: string };
      const row = runStore.getRun(id);
      expect(row?.brief).toBe(`Brief from ${pages.origin}/brief:\n\nThe brief Should a small team adopt pnpm workspaces?`);
    } finally {
      pages.server.close();
      runStore.close();
    }
  });

  it("refuses a URL brief it cannot fetch as a user error naming the URL and the status", async () => {
    const runStore = store();
    const pages = await pageServer();
    const server = await serve({ port: 0, store: runStore, client: new ReplayModelClient([]) });
    servers.push(server);
    try {
      const response = await fetch(apiUrl(server, "/api/runs"), {
        method: "POST",
        body: JSON.stringify({ brief: `${pages.origin}/missing`, mode: "research", audience: "human" }),
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: `could not fetch ${pages.origin}/missing: 404` });
      expect(runStore.listRuns()).toHaveLength(0);
    } finally {
      pages.server.close();
      runStore.close();
    }
  });

  it("returns user errors as 400 and logs system errors once before returning 500", async () => {
    const runStore = store();
    const server = await serve({ port: 0, store: runStore, client: new ReplayModelClient([]) });
    servers.push(server);
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    const userError = await fetch(apiUrl(server, "/api/runs"), { method: "POST", body: "{" });
    expect(userError.status).toBe(400);
    expect(stderr).not.toHaveBeenCalled();

    const systemError = await fetch(apiUrl(server, "/api/runs"), {
      method: "POST",
      body: JSON.stringify({ brief: "brief", mode: "research", audience: "human" }),
    });
    expect(systemError.status).toBe(500);
    expect(await systemError.json()).toEqual({ error: "internal error" });
    expect(stderr).toHaveBeenCalledOnce();
    expect(stderr).toHaveBeenCalledWith(expect.stringMatching(/^theoria GUI: .*\n$/));

    stderr.mockRestore();
    runStore.close();
  });

  it("marks an interrupted run with no plan failed when Resume is asked, and says it was parked at Clarify", async () => {
    const runStore = store();
    const parked = runStore.createRun({ brief: "parked", mode: "research", tier: "standard" });
    const server = await serve({ port: 0, store: runStore, client: new ReplayModelClient([]) });
    servers.push(server);

    expect(await (await fetch(apiUrl(server, "/api/runs/interrupted"))).json()).toEqual([
      { id: parked.id, brief: "parked", createdAt: parked.created_at },
    ]);
    const resumed = await fetch(apiUrl(server, `/api/runs/${parked.id}/resume`), { method: "POST", body: "{}" });
    expect(resumed.status).toBe(409);
    expect(await resumed.json()).toEqual({ error: expect.stringContaining("interrupted at Clarify") });
    expect(runStore.getRun(parked.id)?.status).toBe("failed");
    expect(await (await fetch(apiUrl(server, "/api/runs/interrupted"))).json()).toEqual([]);
    runStore.close();
  });
});
