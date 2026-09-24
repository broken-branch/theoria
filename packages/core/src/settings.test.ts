import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readSettings, writeSettings } from "./settings.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "theoria-settings-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("readSettings", () => {
  it("is the default settings when the file is absent", () => {
    expect(readSettings(path.join(dir, "settings.json"))).toEqual({});
  });

  it("rejects an unknown provider, naming the file", () => {
    const file = path.join(dir, "settings.json");
    writeFileSync(file, JSON.stringify({ roles: { critic: { provider: "other" } } }));
    expect(() => readSettings(file)).toThrow(new RegExp(`^${file}: .*roles\\.critic\\.provider`, "s"));
  });

  it("keeps the named roles' provider, model and effort and leaves the rest alone", () => {
    const file = path.join(dir, "settings.json");
    writeFileSync(file, JSON.stringify({ roles: { critic: { provider: "gemini" }, writer: { model: "claude-opus-5", effort: "max" } } }));
    expect(readSettings(file)).toEqual({ roles: { critic: { provider: "gemini" }, writer: { model: "claude-opus-5", effort: "max" } } });
  });

  it("rejects an openai-compatible role without a base URL and names the role", () => {
    const file = path.join(dir, "settings.json");
    writeFileSync(file, JSON.stringify({ roles: { writer: { provider: "openai-compatible", model: "local" } } }));

    expect(() => readSettings(file)).toThrow(/writer role needs baseUrl/);
  });

  it("rejects an openai-compatible role without a model and names the role", () => {
    const file = path.join(dir, "settings.json");
    writeFileSync(file, JSON.stringify({ roles: { writer: { provider: "openai-compatible", baseUrl: "https://example.test/v1" } } }));

    expect(() => readSettings(file)).toThrow(/writer role needs model/);
  });

  it("keeps an openai-compatible role's endpoint and named key variable", () => {
    const file = path.join(dir, "settings.json");
    const settings = {
      roles: {
        writer: {
          provider: "openai-compatible",
          model: "remote",
          baseUrl: "https://example.test/v1",
          apiKeyEnv: "REMOTE_API_KEY",
        },
      },
    };
    writeFileSync(file, JSON.stringify(settings));

    expect(readSettings(file)).toEqual(settings);
  });

  it.each(["claude", "codex", "gemini"])("accepts %s as a researcher", (provider) => {
    const file = path.join(dir, "settings.json");
    writeFileSync(file, JSON.stringify({ roles: { researcher: { provider } } }));

    expect(readSettings(file).roles?.researcher?.provider).toBe(provider);
  });

  it("requires search for an openai-compatible researcher and accepts either backend", () => {
    const file = path.join(dir, "settings.json");
    const researcher = { provider: "openai-compatible", model: "local", baseUrl: "http://127.0.0.1:11434/v1" };
    writeFileSync(file, JSON.stringify({ roles: { researcher } }));
    expect(() => readSettings(file)).toThrow(/researcher role needs search: configure searxng or brave/);
    for (const search of [
      { provider: "searxng", baseUrl: "http://127.0.0.1:8080" },
      { provider: "brave", apiKeyEnv: "BRAVE_API_KEY" },
    ]) {
      writeFileSync(file, JSON.stringify({ roles: { researcher }, search }));
      expect(readSettings(file).search).toEqual(search);
    }
  });

  it.each(["file:///tmp/model", "javascript:alert(1)", "ftp://example.test/v1"])(
    "rejects the non-HTTP base URL %s",
    (baseUrl) => {
      const file = path.join(dir, "settings.json");
      writeFileSync(file, JSON.stringify({ roles: { writer: { provider: "openai-compatible", model: "remote", baseUrl } } }));

      expect(() => readSettings(file)).toThrow(/baseUrl must use http or https/);
    },
  );

  it.each(["https://user@example.test/v1", "https://:secret@example.test/v1"])("rejects credentials embedded in the base URL %s", (baseUrl) => {
    const file = path.join(dir, "settings.json");
    writeFileSync(
      file,
      JSON.stringify({ roles: { writer: { provider: "openai-compatible", model: "remote", baseUrl } } }),
    );

    expect(() => readSettings(file)).toThrow(/baseUrl must not contain a username or password/);
  });

  it("requires HTTPS when a keyed endpoint is not loopback", () => {
    const file = path.join(dir, "settings.json");
    writeFileSync(
      file,
      JSON.stringify({
        roles: {
          writer: { provider: "openai-compatible", model: "remote", baseUrl: "http://example.test/v1", apiKeyEnv: "REMOTE_TOKEN" },
        },
      }),
    );

    expect(() => readSettings(file)).toThrow(/writer role needs https for baseUrl when apiKeyEnv is set/);
  });

  it("allows a keyed loopback endpoint and normalises its trailing slash", () => {
    const file = path.join(dir, "settings.json");
    writeFileSync(
      file,
      JSON.stringify({
        search: { provider: "searxng", baseUrl: "http://127.0.0.1:8080///" },
        roles: {
          writer: { provider: "openai-compatible", model: "local", baseUrl: "http://127.0.0.1:11434/v1///", apiKeyEnv: "LOCAL_TOKEN" },
        },
      }),
    );

    expect(readSettings(file).roles?.writer?.baseUrl).toBe("http://127.0.0.1:11434/v1");
    expect(readSettings(file).search).toEqual({ provider: "searxng", baseUrl: "http://127.0.0.1:8080" });
  });

  it("accepts a positive integer output cap and rejects zero or fractional caps", () => {
    const file = path.join(dir, "settings.json");
    const writer = { provider: "openai-compatible", model: "local", baseUrl: "http://127.0.0.1:11434/v1" };
    writeFileSync(file, JSON.stringify({ roles: { writer: { ...writer, maxOutputTokens: 2048 } } }));
    expect(readSettings(file).roles?.writer?.maxOutputTokens).toBe(2048);
    for (const maxOutputTokens of [0, 1.5]) {
      writeFileSync(file, JSON.stringify({ roles: { writer: { ...writer, maxOutputTokens } } }));
      expect(() => readSettings(file)).toThrow(/maxOutputTokens/);
    }
  });
});

describe("writeSettings", () => {
  it("names an existing file with invalid JSON when saving", () => {
    const file = path.join(dir, "settings.json");
    writeFileSync(file, "{bad json");
    expect(() => writeSettings(file, {})).toThrow(`${file}:`);
    expect(readFileSync(file, "utf8")).toBe("{bad json");
  });

  it("clears edited fields while preserving unknown fields and maxOutputTokens", () => {
    const file = path.join(dir, "settings.json");
    writeFileSync(file, JSON.stringify({
      future: "kept",
      search: { provider: "brave", apiKeyEnv: "OLD_BRAVE_KEY", extra: "kept" },
      roles: { writer: { provider: "openai-compatible", model: "old", baseUrl: "http://127.0.0.1:8080/v1", apiKeyEnv: "OLD_KEY", effort: "high", maxOutputTokens: 100, extra: "kept" } },
    }));

    writeSettings(file, {
      search: { provider: "searxng", baseUrl: "http://127.0.0.1:8080" },
      roles: { writer: { provider: "openai-compatible", model: "new", baseUrl: "http://127.0.0.1:8080/v1" } },
    });

    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
      future: "kept",
      search: { provider: "searxng", baseUrl: "http://127.0.0.1:8080", extra: "kept" },
      roles: { writer: { provider: "openai-compatible", model: "new", baseUrl: "http://127.0.0.1:8080/v1", maxOutputTokens: 100, extra: "kept" } },
    });
  });
});
