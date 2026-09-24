import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type { publicFetch as PublicFetch } from "@theoria/providers";
import { expect, it, vi } from "vitest";
import { calibrate } from "./calibrate.ts";

let origin: string;

vi.mock("@theoria/providers", async (importOriginal) => {
  const actual = await importOriginal<{ publicFetch: typeof PublicFetch }>();
  return {
    ...actual,
    publicFetch: (input: string | URL | Request, init: RequestInit = {}) =>
      actual.publicFetch(input, init, (url, _address, requestInit) => fetch(`${origin}${url.pathname}`, requestInit)),
  };
});

it("writes every flagged claim to flagged.jsonl (fails if the append is removed)", async () => {
  const temporary = mkdtempSync(path.join(os.tmpdir(), "theoria-calibrate-test-"));
  const pages = createServer((_request, response) => response.end("<p>Local calibration evidence supports this actual result.</p>"));
  await new Promise<void>((resolve) => pages.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(pages.address() as AddressInfo).port}`;
  const fixtures = path.resolve(import.meta.dirname, "../../../fixtures/m1-calibration");
  const replayDir = path.join(temporary, "replay");
  mkdirSync(replayDir);
  const replay = JSON.parse(readFileSync(path.join(fixtures, "replay.json"), "utf8")) as { output: unknown }[];
  replay[3]!.output = {
    claims: [{
      text: "The local evidence supports the result.",
      url: "https://1.1.1.1/evidence",
      quote: "Local calibration evidence supports this expected result.",
      confidence: 0.8,
      sub_question: 1,
      load_bearing: true,
      primary: true,
    }],
  };
  writeFileSync(path.join(replayDir, "replay.json"), JSON.stringify(replay));
  const out = path.join(temporary, "out");

  try {
    await calibrate({
      briefsFile: path.join(fixtures, "briefs.md"),
      outDir: out,
      mode: "research",
      resume: false,
      settings: {},
      replayDir,
      signal: new AbortController().signal,
    });
    const flagged = readFileSync(path.join(out, "flagged.jsonl"), "utf8").trim().split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(flagged).toEqual(Array.from({ length: 13 }, (_, index) => ({
      reportPath: `brief-01-step-${String(index + 1).padStart(2, "0")}.md`,
      url: "https://1.1.1.1/evidence",
      quote: "Local calibration evidence supports this expected result.",
      nearest: "local calibration evidence supports this actual result.",
    })));
    expect(statSync(out).mode & 0o777).toBe(0o700);
    for (const file of ["calibration.jsonl", "flagged.jsonl", "brief-01-step-01.md"]) {
      expect(statSync(path.join(out, file)).mode & 0o777).toBe(0o600);
    }
  } finally {
    pages.closeAllConnections();
    await new Promise<void>((resolve, reject) => pages.close((error) => error ? reject(error) : resolve()));
    rmSync(temporary, { recursive: true, force: true });
  }
});
