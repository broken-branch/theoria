import { execFile } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const MAIN = path.resolve(import.meta.dirname, "main.ts");
let home: string;
let browsers: string;
let bin: string;

beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), "theoria-doctor-"));
  browsers = path.join(home, "browsers");
  bin = path.join(home, "bin");
  mkdirSync(bin);
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

/** A provider CLI on PATH whose status probe exits as a logged-in (0) or logged-out (1) one does. */
function stub(name: string, exit: number): void {
  const file = path.join(bin, name);
  writeFileSync(file, `#!/bin/sh\nexit ${exit}\n`);
  chmodSync(file, 0o755);
}

async function doctor(extraEnv: NodeJS.ProcessEnv = {}) {
  // Only the stubs: a real `claude` or `codex` on the host (often in /usr/bin) must not answer for, or instead of, the stub.
  const env = { ...process.env, HOME: home, THEORIA_HOME: home, PATH: bin, PLAYWRIGHT_BROWSERS_PATH: browsers, ...extraEnv };
  try {
    const { stdout } = await promisify(execFile)(process.execPath, [MAIN, "doctor"], { env });
    return { code: 0, stdout };
  } catch (err) {
    const failure = err as { code: number; stdout: string };
    return { code: failure.code, stdout: failure.stdout };
  }
}

/**
 * Where Playwright expects its Chromium under `PLAYWRIGHT_BROWSERS_PATH`, without launching anything. Playwright
 * reads the variable once, at import, so the path is re-rooted under the current test's directory.
 */
let importedBrowsers: string | undefined;
async function chromiumPath(): Promise<string> {
  importedBrowsers ??= browsers;
  process.env.PLAYWRIGHT_BROWSERS_PATH = importedBrowsers;
  const { chromium } = await import("playwright");
  return path.join(browsers, path.relative(importedBrowsers, chromium.executablePath()));
}

describe("theoria doctor", () => {
  it("reports invalid settings once and continues the other checks with defaults", async () => {
    writeFileSync(path.join(home, "settings.json"), JSON.stringify({ roles: { writer: { provider: "invalid" } } }));
    const { code, stdout } = await doctor();
    expect(code).toBe(1);
    expect(stdout.match(/^fix: settings — /gm)).toHaveLength(1);
    expect(stdout.split("\n").filter((line) => line.includes("roles.writer.provider"))).toHaveLength(1);
    expect(stdout).toContain("ok: node —");
    expect(stdout).toContain("fix: claude —");
    expect(stdout).toContain("ok: data —");
  });
  it("prints ok for every check and exits 0 when the browser is present and claude is logged in", async () => {
    const chromium = await chromiumPath();
    mkdirSync(path.dirname(chromium), { recursive: true });
    writeFileSync(chromium, "");
    mkdirSync(path.join(home, ".local/share/applications"), { recursive: true });
    mkdirSync(path.join(home, ".local/share/icons/hicolor/256x256/apps"), { recursive: true });
    writeFileSync(path.join(home, ".local/share/applications/Theoria.desktop"), "");
    writeFileSync(path.join(home, ".local/share/icons/hicolor/256x256/apps/theoria.png"), "");
    stub("claude", 0);

    const { code, stdout } = await doctor();

    expect(code).toBe(0);
    expect(stdout.trimEnd().split("\n")).toEqual([
      `ok: node — v${process.versions.node}`,
      `ok: browser — ${chromium}`,
      "ok: launcher — installed",
      "ok: claude — logged in",
      `ok: data — ${home} is writable`,
    ]);
  });

  it("warns about a missing launcher without failing: exits 0 on an otherwise healthy install; `!check.ok` in main.ts turns it red", async () => {
    const chromium = await chromiumPath();
    mkdirSync(path.dirname(chromium), { recursive: true });
    writeFileSync(chromium, "");
    stub("claude", 0);

    const { code, stdout } = await doctor();

    expect(stdout).toContain("warn: launcher — run theoria install");
    expect(code).toBe(0);
  });

  it("prints a fix with its command for a missing browser and a logged-out provider, and exits 1", async () => {
    stub("claude", 1);
    stub("codex", 1);
    writeFileSync(path.join(home, "settings.json"), JSON.stringify({ roles: { critic: { provider: "codex" } } }));

    const { code, stdout } = await doctor();

    expect(code).toBe(1);
    const lines = stdout.trimEnd().split("\n");
    expect(lines[0]).toBe(`ok: node — v${process.versions.node}`);
    expect(lines[1]).toMatch(/^fix: browser — Playwright's Chromium is missing: node \S+playwright\/cli\.js install chromium$/);
    expect(lines[2]).toBe("warn: launcher — run theoria install");
    expect(lines[3]).toBe("fix: claude — not logged in: claude auth login");
    expect(lines[4]).toBe("fix: codex — not logged in: codex login");
    expect(lines[5]).toBe(`ok: data — ${home} is writable`);
  });

  it("names the install when a provider is not on PATH", async () => {
    const { stdout } = await doctor();

    expect(stdout).toContain("fix: claude — claude is not on PATH: npm install -g @anthropic-ai/claude-code");
  });

  it("reports an openai-compatible endpoint when nothing is listening", async () => {
    stub("claude", 0);
    const unused = createServer();
    await new Promise<void>((resolve) => unused.listen(0, "127.0.0.1", resolve));
    const port = (unused.address() as AddressInfo).port;
    await new Promise<void>((resolve, reject) => unused.close((error) => (error ? reject(error) : resolve())));
    writeFileSync(
      path.join(home, "settings.json"),
      JSON.stringify({ roles: { writer: { provider: "openai-compatible", model: "local", baseUrl: `http://127.0.0.1:${port}/v1` } } }),
    );

    const { code, stdout } = await doctor();

    expect(code).toBe(1);
    expect(stdout).toContain(
      `fix: openai-compatible writer — http://127.0.0.1:${port}/v1/models is unreachable; check the URL and start the server`,
    );
  });

  it("checks an openai-compatible models endpoint and names an unset key variable", async () => {
    stub("claude", 0);
    const endpoint = createServer((_request, response) => response.end("{}"));
    await new Promise<void>((resolve) => endpoint.listen(0, "127.0.0.1", resolve));
    const port = (endpoint.address() as AddressInfo).port;
    writeFileSync(
      path.join(home, "settings.json"),
      JSON.stringify({
        roles: {
          writer: {
            provider: "openai-compatible",
            model: "remote",
            baseUrl: `http://127.0.0.1:${port}/v1`,
            apiKeyEnv: "MISSING_TEST_KEY",
          },
        },
      }),
    );
    try {
      const { code, stdout } = await doctor();

      expect(code).toBe(1);
      expect(stdout).toContain(`ok: openai-compatible writer — http://127.0.0.1:${port}/v1/models is reachable`);
      expect(stdout).toContain("fix: writer API key — MISSING_TEST_KEY is unset");
    } finally {
      await new Promise<void>((resolve, reject) => endpoint.close((error) => (error ? reject(error) : resolve())));
    }
  });

  it("checks Claude for roles left at the default when another role names a provider", async () => {
    stub("gemini", 0);
    mkdirSync(path.join(home, ".gemini"));
    writeFileSync(path.join(home, ".gemini", "oauth_creds.json"), "{}");
    expect((await doctor()).stdout).not.toContain("gemini");
    writeFileSync(path.join(home, "settings.json"), JSON.stringify({ roles: { critic: { provider: "gemini" } } }));

    const { stdout } = await doctor();

    expect(stdout).toContain("ok: gemini — logged in");
    expect(stdout).toContain("claude");
  });

  it.each(["codex", "gemini"])("warns that %s research caps are observed after provider events", async (provider) => {
    stub(provider, 0);
    if (provider === "gemini") {
      mkdirSync(path.join(home, ".gemini"));
      writeFileSync(path.join(home, ".gemini", "oauth_creds.json"), "{}");
    }
    writeFileSync(path.join(home, "settings.json"), JSON.stringify({ roles: { researcher: { provider } } }));

    const { stdout } = await doctor();

    expect(stdout).toContain("warn: researcher caps — Gemini checks the token ceiling after final stats; Codex checks token usage after a turn and stops after observing a web search over the tool cap");
  });

  it("reports a models endpoint authentication failure as a rejected key", async () => {
    const endpoint = createServer((_request, response) => {
      response.statusCode = 401;
      response.end("unauthorised");
    });
    await new Promise<void>((resolve) => endpoint.listen(0, "127.0.0.1", resolve));
    const port = (endpoint.address() as AddressInfo).port;
    writeFileSync(
      path.join(home, "settings.json"),
      JSON.stringify({
        roles: {
          writer: {
            provider: "openai-compatible",
            model: "remote",
            baseUrl: `http://127.0.0.1:${port}/v1`,
            apiKeyEnv: "THEORIA_TEST_KEY",
          },
        },
      }),
    );
    try {
      const { code, stdout } = await doctor({ THEORIA_TEST_KEY: "bad" });

      expect(code).toBe(1);
      expect(stdout).toContain("fix: openai-compatible writer — key rejected");
      expect(stdout).not.toContain("is reachable");
    } finally {
      await new Promise<void>((resolve, reject) => endpoint.close((error) => (error ? reject(error) : resolve())));
    }
  });

  it("reports a 404 models endpoint with the /v1 hint", async () => {
    const endpoint = createServer((_request, response) => { response.statusCode = 404; response.end("missing"); });
    await new Promise<void>((resolve) => endpoint.listen(0, "127.0.0.1", resolve));
    const port = (endpoint.address() as AddressInfo).port;
    writeFileSync(path.join(home, "settings.json"), JSON.stringify({ roles: { writer: { provider: "openai-compatible", model: "local", baseUrl: `http://127.0.0.1:${port}` } } }));
    try {
      const { code, stdout } = await doctor();
      expect(code).toBe(1);
      expect(stdout).toContain("returned 404; does baseUrl end in /v1?");
    } finally {
      await new Promise<void>((resolve) => endpoint.close(() => resolve()));
    }
  });

  it("reports a configured model missing from a successful list", async () => {
    const endpoint = createServer((_request, response) => response.end(JSON.stringify({ data: [{ id: "other" }] })));
    await new Promise<void>((resolve) => endpoint.listen(0, "127.0.0.1", resolve));
    const port = (endpoint.address() as AddressInfo).port;
    writeFileSync(path.join(home, "settings.json"), JSON.stringify({ roles: { writer: { provider: "openai-compatible", model: "local", baseUrl: `http://127.0.0.1:${port}/v1` } } }));
    try {
      const { stdout } = await doctor();
      expect(stdout).toContain(`local is not in http://127.0.0.1:${port}/v1/models`);
    } finally {
      await new Promise<void>((resolve) => endpoint.close(() => resolve()));
    }
  });

  it("warns that an Ollama endpoint needs a Modelfile context setting", async () => {
    writeFileSync(path.join(home, "settings.json"), JSON.stringify({ roles: { writer: { provider: "openai-compatible", model: "local", baseUrl: "http://127.0.0.1:11434/v1" } } }));
    const { stdout } = await doctor();
    expect(stdout).toContain("warn: openai-compatible writer context — Ollama /v1 cannot set num_ctx; raise num_ctx in the model's Modelfile for long prompts");
  });

  it("checks SearXNG JSON and explains research model tool support", async () => {
    const urls: string[] = [];
    const endpoint = createServer((request, response) => {
      urls.push(request.url ?? "");
      response.setHeader("content-type", "application/json");
      response.end(request.url?.startsWith("/search?") ? '{"results":[]}' : '{"data":[{"id":"local"}]}');
    });
    await new Promise<void>((resolve) => endpoint.listen(0, "127.0.0.1", resolve));
    const baseUrl = `http://127.0.0.1:${(endpoint.address() as AddressInfo).port}`;
    writeFileSync(path.join(home, "settings.json"), JSON.stringify({
      search: { provider: "searxng", baseUrl: `${baseUrl}///` },
      roles: { researcher: { provider: "openai-compatible", model: "local", baseUrl: `${baseUrl}/v1///` } },
    }));
    try {
      const { stdout } = await doctor();
      expect(stdout).toContain(`ok: search — ${baseUrl} is reachable`);
      expect(stdout).toContain("The model must support tool calling. Ollama: choose a tools-capable model; llama.cpp: start with --jinja");
      expect(urls).toEqual(["/v1/models", "/search?q=theoria&format=json"]);
    } finally {
      await new Promise<void>((resolve) => endpoint.close(() => resolve()));
    }
  });

  it("does not mark an oversized /models response reachable", async () => {
    const endpoint = createServer((_request, response) => response.end("x".repeat(2 * 1024 * 1024 + 1)));
    await new Promise<void>((resolve) => endpoint.listen(0, "127.0.0.1", resolve));
    const baseUrl = `http://127.0.0.1:${(endpoint.address() as AddressInfo).port}/v1`;
    writeFileSync(path.join(home, "settings.json"), JSON.stringify({
      roles: { writer: { provider: "openai-compatible", model: "local", baseUrl } },
    }));
    try {
      const { stdout } = await doctor();
      expect(stdout).toContain(`fix: openai-compatible writer — ${baseUrl}/models is unreachable`);
      expect(stdout).not.toContain(`ok: openai-compatible writer`);
    } finally {
      await new Promise<void>((resolve) => endpoint.close(() => resolve()));
    }
  });
});
