#!/usr/bin/env node
// `pnpm build`: every package's `src/` to its `dist/` (project references, `tsc -b`), then the GUI's static
// files, which tsc does not copy, beside the compiled server that reads them relative to itself.
import { execFileSync } from "node:child_process";
import { copyFileSync } from "node:fs";
import path from "node:path";

export const ROOT = path.resolve(import.meta.dirname, "..");
export const PACKAGES = ["core", "providers", "engine", "gui", "cli"] as const;
const GUI_ASSETS = ["index.html", "app.js", "settings.js", "running.js", "plan.js", "cards.js", "theme.js", "style.css"];

export function build(): void {
  execFileSync("pnpm", ["exec", "tsc", "-b", path.join(ROOT, "tsconfig.build.json")], { cwd: ROOT, stdio: "inherit" });
  for (const asset of GUI_ASSETS) {
    copyFileSync(path.join(ROOT, "packages/gui/src", asset), path.join(ROOT, "packages/gui/dist", asset));
  }
}

if (process.argv[1] === import.meta.filename) build();
