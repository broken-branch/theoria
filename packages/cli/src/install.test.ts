import { execFile } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const MAIN = path.resolve(import.meta.dirname, "main.ts");
const ICON = path.resolve(import.meta.dirname, "../../../packaging/icon.png");
const ENTRY = `[Desktop Entry]
Version=1.0
Name=Theoria
Comment=Research and decisions, verified and cited
Exec=theoria open --app
Terminal=false
Type=Application
Icon=theoria
StartupNotify=true
`;
let home: string;
let bin: string;

beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), "theoria-install-"));
  bin = path.join(home, "bin");
  mkdirSync(bin);
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function run(command: "install" | "uninstall", pathValue = bin): Promise<unknown> {
  return promisify(execFile)(process.execPath, [MAIN, command], { env: { ...process.env, HOME: home, PATH: pathValue } });
}

describe("theoria install and uninstall", () => {
  it("install writes the desktop entry and packaged icon under HOME", async () => {
    await run("install");

    expect(readFileSync(path.join(home, ".local/share/applications/Theoria.desktop"), "utf8")).toBe(ENTRY);
    expect(readFileSync(path.join(home, ".local/share/icons/hicolor/256x256/apps/theoria.png"))).toEqual(readFileSync(ICON));
  });

  it("install delegates desktop escaping and icon installation to Omarchy when its installer is on PATH", async () => {
    const installer = path.join(bin, "omarchy-webapp-install");
    writeFileSync(
      installer,
      `#!/bin/sh
/usr/bin/mkdir -p "$HOME/.local/share/applications" "$HOME/.local/share/icons/hicolor/256x256/apps"
/usr/bin/cp "$3" "$HOME/.local/share/icons/hicolor/256x256/apps/theoria.png"
/usr/bin/printf '%s\n' '[Desktop Entry]' 'Version=1.0' 'Name=Theoria' 'Comment=Theoria' "Exec=$4" 'Terminal=false' 'Type=Application' 'Icon=theoria' 'StartupNotify=true' > "$HOME/.local/share/applications/Theoria.desktop"
/usr/bin/printf '%s\n' "$1" "$2" "$3" "$4" > "$HOME/args"
`,
    );
    chmodSync(installer, 0o755);

    await run("install", `${bin}:/usr/bin:/bin`);

    expect(readFileSync(path.join(home, "args"), "utf8").trimEnd().split("\n")).toEqual(["Theoria", "http://127.0.0.1", ICON, "theoria open --app"]);
    expect(readFileSync(path.join(home, ".local/share/applications/Theoria.desktop"), "utf8")).toBe(ENTRY);
  });

  it("uninstall removes the desktop entry and icon", async () => {
    await run("install");

    await run("uninstall");

    expect(() => readFileSync(path.join(home, ".local/share/applications/Theoria.desktop"))).toThrow();
    expect(() => readFileSync(path.join(home, ".local/share/icons/hicolor/256x256/apps/theoria.png"))).toThrow();
  });
});
