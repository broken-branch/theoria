import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { expect, it } from "vitest";

const MAIN = path.resolve(import.meta.dirname, "main.ts");

it("starts the Settings screen when the settings file is invalid", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "theoria-cli-settings-"));
  const file = path.join(home, "settings.json");
  writeFileSync(file, JSON.stringify({ roles: { writer: { provider: "invalid" } } }));
  const child = spawn(process.execPath, [MAIN, "open", "--port", "0"], {
    env: { ...process.env, THEORIA_HOME: home, THEORIA_NO_BROWSER: "1" },
  });
  const lines = createInterface({ input: child.stdout });
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
  const exited = once(child, "exit");
  try {
    const line = await Promise.race([
      once(lines, "line").then(([value]) => value as string),
      exited.then(() => { throw new Error(`theoria open exited before serving: ${stderr}`); }),
    ]);
    const opened = await fetch(line, { redirect: "manual" });
    expect(opened.status).toBe(303);
    const cookie = opened.headers.get("set-cookie")?.split(";", 1)[0] ?? "";
    const page = await fetch(new URL("/", line), { headers: { cookie } });
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('id="settings-open"');
    const settings = await fetch(new URL("/api/settings", line), { headers: { cookie } });
    expect(settings.status).toBe(400);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGINT");
    await exited;
    lines.close();
    rmSync(home, { recursive: true, force: true });
  }
});
