#!/usr/bin/env node
// `pnpm tarball`: builds, then stages the `theoria` package for `npm pack` in a temporary directory. In the
// workspace `exports` and `bin` point at `src/` so Node runs the TypeScript directly; the published package
// has the CLI's `bin` at `dist/cli/main.js`, the four workspace packages compiled beside it under `dist/<name>/`
// and every `@theoria/<name>` import rewritten to the relative path — one package, no bundled dependencies,
// which `npm install -g` does not install correctly (their directories arrive empty) — and the runtime
// dependencies of all five packages declared once at the top.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { PACKAGES, ROOT, build } from "./build.ts";

type Manifest = { name: string; version: string; bin?: Record<string, string>; exports: { ".": string }; dependencies?: Record<string, string> };

const isTheoria = (dep: string) => dep.startsWith("@theoria/");
/** `./src/x.ts` in a workspace manifest is `./dist/<package>/x.js` in the published one. */
const toDist = (name: string, file: string) => file.replace(/^\.\/src\//, `./dist/${name}/`).replace(/\.ts$/, ".js");

function readManifest(name: (typeof PACKAGES)[number]): Manifest {
  return JSON.parse(readFileSync(path.join(ROOT, "packages", name, "package.json"), "utf8")) as Manifest;
}

function jsFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".js"))
    .map((file) => path.join(dir, file));
}

/** Builds, stages and packs; returns the tarball's path. */
export function pack(outDir: string): string {
  build();
  const stage = mkdtempSync(path.join(os.tmpdir(), "theoria-pack-"));
  try {
    const libraries = PACKAGES.filter((name) => name !== "cli");
    const entries = new Map(libraries.map((name) => [`@theoria/${name}`, path.join(stage, toDist(name, readManifest(name).exports["."]))]));
    const dependencies: Record<string, string> = {};
    for (const name of PACKAGES) {
      cpSync(path.join(ROOT, "packages", name, "dist"), path.join(stage, "dist", name), { recursive: true, filter: (file) => !file.endsWith(".d.ts") });
      for (const [dep, range] of Object.entries(readManifest(name).dependencies ?? {}).filter(([dep]) => !isTheoria(dep))) {
        if (dependencies[dep] !== undefined && dependencies[dep] !== range) throw new Error(`${dep}: ${dependencies[dep]} in one package, ${range} in ${name}`);
        dependencies[dep] = range;
      }
    }
    for (const file of jsFiles(path.join(stage, "dist"))) {
      const source = readFileSync(file, "utf8");
      const rewritten = source.replaceAll(/from "(@theoria\/[a-z]+)"/g, (_, specifier: string) => {
        const entry = entries.get(specifier);
        if (entry === undefined) throw new Error(`${file}: unknown ${specifier}`);
        return `from "./${path.relative(path.dirname(file), entry)}"`;
      });
      if (rewritten !== source) writeFileSync(file, rewritten);
    }
    mkdirSync(path.join(stage, "packaging"), { recursive: true });
    for (const asset of ["icon.svg", "icon.png"]) cpSync(path.join(ROOT, "packaging", asset), path.join(stage, "packaging", asset));
    const root = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")) as { engines: Record<string, string> };
    const cli = readManifest("cli");
    writeFileSync(
      path.join(stage, "package.json"),
      JSON.stringify(
        {
          name: cli.name,
          version: cli.version,
          description: "Local-first research and decision runs on the AI you already have — Claude, ChatGPT, Gemini, any OpenAI-compatible endpoint or a local model: a brief in, a cited, verified report out.",
          license: "MIT",
          repository: { type: "git", url: "git+https://github.com/broken-branch/theoria.git" },
          homepage: "https://github.com/broken-branch/theoria#readme",
          bugs: "https://github.com/broken-branch/theoria/issues",
          type: "module",
          bin: Object.fromEntries(Object.entries(cli.bin ?? {}).map(([k, v]) => [k, toDist("cli", v)])),
          engines: root.engines,
          dependencies,
        },
        null,
        2,
      ),
    );
    cpSync(path.join(ROOT, "README.md"), path.join(stage, "README.md"));
    cpSync(path.join(ROOT, "LICENSE"), path.join(stage, "LICENSE"));
    mkdirSync(outDir, { recursive: true });
    const tarball = execFileSync("npm", ["pack", "--pack-destination", outDir], { cwd: stage, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trim();
    return path.join(outDir, tarball);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

if (process.argv[1] === import.meta.filename) {
  const { values } = parseArgs({ options: { out: { type: "string", default: ROOT } } });
  process.stdout.write(`${pack(values.out)}\n`);
}
