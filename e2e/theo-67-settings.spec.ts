import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { RunStore } from "../packages/core/src/index.ts";
import { serve } from "../packages/gui/src/serve.ts";
import { ReplayModelClient } from "../packages/providers/src/index.ts";
import { open } from "./open.ts";

test.use({ colorScheme: "light" });

test("choose a vendor and listed model, save the settings file, and switch themes", async ({ page }) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "theoria-settings-e2e-"));
  const store = new RunStore(path.join(dir, "runs.sqlite"));
  const endpoint = createServer((_request, response) => response.end(JSON.stringify({ data: [{ id: "local-model" }] })));
  await new Promise<void>((resolve) => endpoint.listen(0, "127.0.0.1", resolve));
  const file = path.join(dir, "settings.json");
  const gui = await serve({ port: 0, store, client: new ReplayModelClient([]), settingsFile: file, providerChecks: async () => [
    { name: "claude", ok: true, detail: "logged in", models: ["claude-opus-5"] },
    { name: "codex", ok: false, fix: "codex login", models: [] },
    { name: "gemini", ok: false, fix: "run gemini, then /auth", models: [] },
  ] });
  try {
    await open(page, gui);
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("combobox", { name: "Every role AI vendor" }).selectOption("openai-compatible");
    await page.getByRole("textbox", { name: "Every role base URL" }).fill(`http://127.0.0.1:${(endpoint.address() as AddressInfo).port}/v1`);
    await expect(page.getByRole("combobox", { name: "Every role model" }).locator("option", { hasText: "local-model" })).toHaveCount(1);
    await page.getByRole("combobox", { name: "Every role model" }).selectOption("local-model");
    await page.getByLabel("SearXNG URL").fill("http://127.0.0.1:8080");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await page.getByRole("button", { name: "Dark", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page.getByRole("button", { name: "Save settings" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
    const writer = JSON.parse(readFileSync(file, "utf8")).roles.writer;
    expect(writer).toMatchObject({ provider: "openai-compatible", model: "local-model" });
    expect(writer).not.toHaveProperty("effort");
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await expect(page.getByRole("combobox", { name: "Every role model" })).toHaveValue("local-model");
    await expect(page.locator("#role-pickers input[type=checkbox]:checked")).toHaveCount(0);
  } finally {
    await gui.close();
    store.close();
    await new Promise<void>((resolve) => endpoint.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a configured model remains selectable when its provider list is empty", async ({ page }) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "theoria-settings-saved-"));
  const file = path.join(dir, "settings.json");
  writeFileSync(file, JSON.stringify({ roles: Object.fromEntries(["intake", "scope", "lead", "researcher", "writer", "critic"].map((role) => [role, { provider: "codex", model: "saved-model" }])) }));
  const store = new RunStore(path.join(dir, "runs.sqlite"));
  const gui = await serve({ port: 0, store, client: new ReplayModelClient([]), settingsFile: file, providerChecks: async () => [
    { name: "claude", ok: true, detail: "logged in", models: [] },
    { name: "codex", ok: true, detail: "logged in", models: [] },
    { name: "gemini", ok: false, fix: "not logged in", models: [] },
  ] });
  try {
    await open(page, gui);
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await expect(page.getByRole("combobox", { name: "Every role model" })).toHaveValue("saved-model");
    await page.getByRole("combobox", { name: "Every role effort" }).selectOption("high");
    await page.getByRole("button", { name: "Save settings" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
    expect(JSON.parse(readFileSync(file, "utf8")).roles.writer).toMatchObject({ model: "saved-model", effort: "high" });
  } finally { await gui.close(); store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test("Codex uses the adapter default and an unlisted compatible model can be typed", async ({ page }) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "theoria-settings-default-"));
  const file = path.join(dir, "settings.json");
  const store = new RunStore(path.join(dir, "runs.sqlite"));
  const gui = await serve({ port: 0, store, client: new ReplayModelClient([]), settingsFile: file, providerChecks: async () => [
    { name: "claude", ok: true, detail: "logged in", models: ["claude-opus-5-5"] },
    { name: "codex", ok: true, detail: "logged in", models: ["other-model"] },
    { name: "gemini", ok: false, fix: "not logged in", models: [] },
  ] });
  try {
    await open(page, gui);
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("combobox", { name: "Every role AI vendor" }).selectOption("codex");
    await expect(page.getByRole("combobox", { name: "Every role model" })).toHaveValue("gpt-6-luna");
    await page.getByRole("combobox", { name: "Every role AI vendor" }).selectOption("openai-compatible");
    await page.getByRole("textbox", { name: "Every role base URL" }).fill("http://127.0.0.1:1/v1");
    await page.getByRole("textbox", { name: "Every role model" }).fill("unlisted-model");
    await page.getByLabel("SearXNG URL").fill("http://127.0.0.1:8080");
    await page.getByRole("button", { name: "Save settings" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
    expect(JSON.parse(readFileSync(file, "utf8")).roles.writer.model).toBe("unlisted-model");
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "Every role model" })).toHaveValue("unlisted-model");
  } finally { await gui.close(); store.close(); rmSync(dir, { recursive: true, force: true }); }
});
