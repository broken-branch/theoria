import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";

const SCRIPT = path.resolve(import.meta.dirname, "../../../scripts/eval.ts");

it("node scripts/eval.ts prints one line per fixture set, with m1-research's counts", async () => {
  const { stdout } = await promisify(execFile)(process.execPath, [SCRIPT]);
  const lines = stdout.trimEnd().split("\n");
  expect(lines[0]).toBe("fixture                   claims  verified  flagged  dropped  rounds        stop  tools   tokens");
  expect(lines).toContainEqual(expect.stringMatching(/^m1-research\s+\d+\s+\d+\s+\d+\s+\d+\s+\d+\s+rounds\s+\d+\s+\d+$/));
  expect(lines.filter((line) => line.startsWith("m4-decision"))).toHaveLength(2);
}, 30_000);
