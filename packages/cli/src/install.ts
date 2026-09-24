import { execFile } from "node:child_process";
import { accessSync, chmodSync, constants, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const APP_NAME = "Theoria";
const COMMENT = "Research and decisions, verified and cited";
const EXEC = "theoria open --app";

export function commandOnPath(command: string, pathValue = process.env.PATH): boolean {
  for (const directory of (pathValue ?? "").split(path.delimiter)) {
    if (!directory) continue;
    try {
      accessSync(path.join(directory, command), constants.X_OK);
      return true;
    } catch {
      // Try the next PATH entry.
    }
  }
  return false;
}

export function launcherPaths(home = os.homedir()): { desktop: string; icon: string; iconTheme: string } {
  const iconTheme = path.join(home, ".local/share/icons/hicolor");
  return {
    desktop: path.join(home, ".local/share/applications/Theoria.desktop"),
    icon: path.join(iconTheme, "256x256/apps/theoria.png"),
    iconTheme,
  };
}

function iconSource(): string {
  const candidates = [
    path.resolve(import.meta.dirname, "../../../packaging/icon.png"),
    path.resolve(import.meta.dirname, "../../packaging/icon.png"),
  ];
  const found = candidates.find(existsSync);
  if (!found) throw new Error("packaging/icon.png is missing from this installation");
  return found;
}

/** Matches Omarchy's desktop_string_escape for freedesktop Desktop Entry string values. */
function desktopStringEscape(value: string): string {
  let escaped = value.replaceAll("\\", "\\\\").replaceAll("\t", "\\t").replaceAll("\r", "\\r").replaceAll("\n", "\\n");
  if (escaped.startsWith(" ")) escaped = `\\s${escaped.slice(1)}`;
  return escaped;
}

function desktopEntry(): string {
  return [
    "[Desktop Entry]",
    "Version=1.0",
    `Name=${desktopStringEscape(APP_NAME)}`,
    `Comment=${desktopStringEscape(COMMENT)}`,
    `Exec=${desktopStringEscape(EXEC)}`,
    "Terminal=false",
    "Type=Application",
    "Icon=theoria",
    "StartupNotify=true",
    "",
  ].join("\n");
}

async function updateIconCache(iconTheme: string, pathValue: string | undefined): Promise<void> {
  if (!commandOnPath("gtk-update-icon-cache", pathValue)) return;
  try {
    await promisify(execFile)("gtk-update-icon-cache", [iconTheme], { env: { ...process.env, PATH: pathValue } });
  } catch {
    // A stale or incomplete icon theme cache must not make installation fail.
  }
}

export async function installLauncher(home = os.homedir(), pathValue = process.env.PATH): Promise<void> {
  const paths = launcherPaths(home);
  const source = iconSource();
  if (commandOnPath("omarchy-webapp-install", pathValue)) {
    await promisify(execFile)("omarchy-webapp-install", [APP_NAME, "http://127.0.0.1", source, EXEC], {
      env: { ...process.env, HOME: home, PATH: pathValue },
    });
    const desktop = readFileSync(paths.desktop, "utf8").replace(/^Comment=.*$/m, `Comment=${desktopStringEscape(COMMENT)}`);
    writeFileSync(paths.desktop, desktop);
    return;
  }

  mkdirSync(path.dirname(paths.desktop), { recursive: true });
  mkdirSync(path.dirname(paths.icon), { recursive: true });
  writeFileSync(paths.desktop, desktopEntry());
  chmodSync(paths.desktop, 0o755);
  copyFileSync(source, paths.icon);
  await updateIconCache(paths.iconTheme, pathValue);
}

export async function uninstallLauncher(home = os.homedir(), pathValue = process.env.PATH): Promise<void> {
  const paths = launcherPaths(home);
  rmSync(paths.desktop, { force: true });
  rmSync(paths.icon, { force: true });
  await updateIconCache(paths.iconTheme, pathValue);
}
