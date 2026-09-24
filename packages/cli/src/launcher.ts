import path from "node:path";
import { chromium } from "playwright";
import { commandOnPath } from "./install.ts";

export type Command = { file: string; args: string[] };

/**
 * The system browser by platform, or with `app` Omarchy's web-app launcher on Linux when available and Playwright's
 * Chromium elsewhere. Playwright gets its own profile so it never contends with a Chromium already open.
 */
export function browserCommand(url: string, platform: NodeJS.Platform, app: boolean, dataDir: string, pathValue = process.env.PATH): Command {
  if (app && platform === "linux" && commandOnPath("omarchy-launch-webapp", pathValue)) {
    return { file: "omarchy-launch-webapp", args: [url] };
  }
  if (app) return { file: chromium.executablePath(), args: [`--app=${url}`, `--user-data-dir=${path.join(dataDir, "chromium")}`] };
  switch (platform) {
    case "darwin":
      return { file: "open", args: [url] };
    case "win32":
      return { file: "cmd", args: ["/c", "start", "", url] };
    default:
      return { file: "xdg-open", args: [url] };
  }
}
