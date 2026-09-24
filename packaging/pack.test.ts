import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, it } from "vitest";
import { ROOT } from "./build.ts";
import { pack } from "./pack.ts";

const run = promisify(execFile);
const FIXTURES = path.join(ROOT, "fixtures");
const REPLAY = ["m1-intake", "m1-scope", "m1-research/round-1", "m1-research/round-2", "m1-research/escalation", "m1-write"].flatMap(
  (name) => ["--replay", path.join(FIXTURES, `${name}.json`)],
);
let tmp: string;
let installed: string;

beforeAll(async () => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "theoria-pack-test-"));
  const tarball = pack(tmp);
  // An install without the registry: the tarball unpacked as `node_modules/theoria`, its dependencies
  // linked from the workspace's copies.
  const modules = path.join(tmp, "app/node_modules");
  mkdirSync(modules, { recursive: true });
  await run("tar", ["xzf", tarball, "-C", modules]);
  installed = path.join(modules, "theoria");
  renameSync(path.join(modules, "package"), installed);
  const manifest = JSON.parse(readFileSync(path.join(installed, "package.json"), "utf8")) as { dependencies: Record<string, string> };
  for (const dep of Object.keys(manifest.dependencies)) {
    const target = ["cli", "gui", "providers"].map((pkg) => path.join(ROOT, "packages", pkg, "node_modules", dep)).find((dir) => hasManifest(dir));
    if (target === undefined) throw new Error(`${dep}: no workspace copy to link`);
    mkdirSync(path.dirname(path.join(modules, dep)), { recursive: true });
    symlinkSync(target, path.join(modules, dep));
  }
}, 120_000);
afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

function hasManifest(dir: string): boolean {
  try {
    return readFileSync(path.join(dir, "package.json")).length > 0;
  } catch {
    return false;
  }
}

it("the packed theoria runs a replay from its bin under dist/", async () => {
  const manifest = JSON.parse(readFileSync(path.join(installed, "package.json"), "utf8")) as {
    bin: { theoria: string };
    repository: { type: string; url: string };
    homepage: string;
    bugs: string;
  };
  expect(manifest.bin.theoria).toBe("./dist/cli/main.js");
  expect(manifest.repository).toEqual({ type: "git", url: "git+https://github.com/broken-branch/theoria.git" });
  expect(manifest.homepage).toBe("https://github.com/broken-branch/theoria#readme");
  expect(manifest.bugs).toBe("https://github.com/broken-branch/theoria/issues");
  expect(readFileSync(path.join(installed, "packaging/icon.svg"), "utf8")).toContain("#a9dbc9");
  expect(readFileSync(path.join(installed, "packaging/icon.png")).subarray(1, 4).toString()).toBe("PNG");

  const { stdout } = await run(
    process.execPath,
    [path.join(installed, manifest.bin.theoria), "run", "--brief", "Should a small team adopt pnpm workspaces?", "--mode", "research", "--tier", "deep", "--use-defaults", ...REPLAY],
    { env: { ...process.env, THEORIA_HOME: path.join(tmp, "home") } },
  );

  expect(stdout).toContain("# Research report: should a small team adopt pnpm workspaces?");
  expect(stdout.trimEnd().split("\n").at(-1)).toBe("usage: 73350 in, 3110 out, $0.5962 est, 350.7s");
}, 60_000);
