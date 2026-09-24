import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { browserCommand } from "./launcher.ts";

const URL = "http://127.0.0.1:4321/open/one-time-code";

describe("browserCommand", () => {
  it.each([
    ["linux", { file: "xdg-open", args: [URL] }],
    ["darwin", { file: "open", args: [URL] }],
    ["win32", { file: "cmd", args: ["/c", "start", "", URL] }],
  ] as const)("opens the system browser on %s", (platform, command) => {
    expect(browserCommand(URL, platform, false, "/data")).toEqual(command);
  });

  it("with --app on Linux uses omarchy-launch-webapp when it is on PATH", () => {
    const bin = mkdtempSync(path.join(os.tmpdir(), "theoria-launcher-"));
    const launcher = path.join(bin, "omarchy-launch-webapp");
    writeFileSync(launcher, "#!/bin/sh\n");
    chmodSync(launcher, 0o755);

    expect(browserCommand(URL, "linux", true, "/data", bin)).toEqual({ file: "omarchy-launch-webapp", args: [URL] });
    rmSync(bin, { recursive: true, force: true });
  });

  it("with --app uses Playwright's Chromium when the Omarchy launcher is not on PATH", () => {
    const { file, args } = browserCommand(URL, "linux", true, "/data", "");

    expect(file).toMatch(/chrom/);
    expect(args).toEqual([`--app=${URL}`, "--user-data-dir=/data/chromium"]);
  });
});
