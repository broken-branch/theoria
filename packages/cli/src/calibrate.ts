import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { RunStore, TierSchema, type Mode, type Settings, type Tier } from "@theoria/core";
import { headlessAnswer, runBrief, TIERS, type TierKnobs } from "@theoria/engine";
import { ReplayModelClient, readRecordedCompletions, type ModelClient } from "@theoria/providers";
import { z } from "zod";
import { useDefaults } from "./clarify.ts";
import { dataDir, liveClient } from "./clients.ts";

const CalibrationRowSchema = z.object({
  brief: z.string(),
  tier: TierSchema,
  subQuestions: z.number().int(),
  researchers: z.number().int(),
  rounds: z.number().int(),
  claims: z.number().int(),
  searches: z.number().int(),
  fetches: z.number().int(),
  tokenCeiling: z.number().int(),
  inputTokens: z.number().int(),
  outputTokens: z.number().int(),
  costUsdEstimate: z.number(),
  wallClockMs: z.number().int(),
  stopReason: z.string(),
  verified: z.number().int(),
  flagged: z.number().int(),
  dropped: z.number().int(),
  reportPath: z.string(),
  grade: z.string(),
});
type CalibrationRow = z.infer<typeof CalibrationRowSchema>;
const ResumeRowSchema = CalibrationRowSchema.pick({
  brief: true,
  subQuestions: true,
  researchers: true,
  rounds: true,
  claims: true,
  searches: true,
  fetches: true,
  tokenCeiling: true,
});
type ResumeRow = z.infer<typeof ResumeRowSchema>;

/** Quick, then Standard, Deep and Exhaustive one changed notch at a time, always in the owner's fixed order. */
export function calibrationSteps(): TierKnobs[] {
  const current = { ...TIERS.quick };
  const steps = [{ ...current }];
  for (const target of [TIERS.standard, TIERS.deep, TIERS.exhaustive]) {
    for (const notch of [["subQuestions"], ["researchers"], ["rounds"], ["claims"], ["searches", "fetches"], ["tokenCeiling"]] as const) {
      // A notch two tiers share is not a step: it would rerun the previous one.
      if (notch.every((knob) => current[knob] === target[knob])) continue;
      for (const knob of notch) current[knob] = target[knob];
      steps.push({ ...current });
    }
  }
  return steps;
}

function readBriefs(file: string): string[] {
  const briefs = [...readFileSync(file, "utf8").matchAll(/^##[ \t]+(.+?)\s*$/gm)].map((match) => match[1]?.trim() ?? "");
  if (briefs.length === 0) throw new Error(`no briefs found in ${file}; each brief must be a ## heading`);
  return briefs;
}

function readRows(file: string): ResumeRow[] {
  try {
    return readFileSync(file, "utf8")
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line, index) => {
        try {
          return ResumeRowSchema.parse(JSON.parse(line));
        } catch (error) {
          throw new Error(`${file}:${index + 1}: ${error instanceof Error ? error.message : String(error)}`, {
            cause: error,
          });
        }
      });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

function stepKey(brief: string, knobs: TierKnobs): string {
  return JSON.stringify([brief, knobs.subQuestions, knobs.researchers, knobs.rounds, knobs.claims, knobs.searches, knobs.fetches, knobs.tokenCeiling]);
}

function tierFor(knobs: TierKnobs): Tier {
  return (Object.entries(TIERS) as [Tier, TierKnobs][]).find(([, named]) => stepKey("", named) === stepKey("", knobs))?.[0] ?? "quick";
}

function replayRecordings(directory: string) {
  const files = readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
    .map((entry) => path.join(directory, entry.name))
    .sort();
  if (files.length === 0) throw new Error(`replay: no JSON fixtures found in ${directory}`);
  return files.flatMap(readRecordedCompletions);
}

export async function calibrate(input: {
  briefsFile: string;
  outDir: string;
  mode: Mode;
  resume: boolean;
  settings: Settings;
  replayDir?: string | undefined;
  signal: AbortSignal;
}): Promise<void> {
  const briefs = readBriefs(input.briefsFile);
  mkdirSync(input.outDir, { recursive: true, mode: 0o700 });
  const jsonl = path.join(input.outDir, "calibration.jsonl");
  const flaggedJsonl = path.join(input.outDir, "flagged.jsonl");
  const completed = new Set((input.resume ? readRows(jsonl) : []).map((row) => stepKey(row.brief, row)));
  if (!input.resume) {
    writeFileSync(jsonl, "", { mode: 0o600 });
    writeFileSync(flaggedJsonl, "", { mode: 0o600 });
  }
  for (const file of [jsonl, flaggedJsonl]) if (existsSync(file)) chmodSync(file, 0o600);
  const recordings = input.replayDir ? replayRecordings(input.replayDir) : undefined;

  for (const [briefIndex, brief] of briefs.entries()) {
    for (const [stepIndex, knobs] of calibrationSteps().entries()) {
      if (completed.has(stepKey(brief, knobs))) continue;
      const tier = tierFor(knobs);
      const client: ModelClient = recordings ? new ReplayModelClient(recordings) : liveClient(input.settings, dataDir());
      // Each step's run is thrown away once its row is written: an in-memory store spares it the files and fsyncs
      // of a durable one, which made a step's wall clock (and its row's wallClockMs) depend on the disk.
      const store = new RunStore(RunStore.MEMORY);
      const started = Date.now();
      try {
        const result = await runBrief(
          { brief, mode: input.mode, tier, knobs },
          {
            client,
            store,
            signal: input.signal,
            confirm: async (proposal) => ({ answers: useDefaults(proposal), tree: proposal.tree, tier: proposal.tier, criteria: proposal.criteria }),
            decide: (card) => Promise.resolve(headlessAnswer(card)),
          },
        );
        const reportPath = `brief-${String(briefIndex + 1).padStart(2, "0")}-step-${String(stepIndex + 1).padStart(2, "0")}.md`;
        writeFileSync(path.join(input.outDir, reportPath), result.report, { mode: 0o600 });
        chmodSync(path.join(input.outDir, reportPath), 0o600);
        for (const { url, quote, nearest } of result.flaggedClaims) {
          appendFileSync(flaggedJsonl, `${JSON.stringify({ reportPath, url, quote, nearest })}\n`, { mode: 0o600 });
        }
        const row: CalibrationRow = {
          brief,
          tier,
          ...knobs,
          inputTokens: result.usage.inputTokens,
          outputTokens: result.usage.outputTokens,
          costUsdEstimate: result.usage.costUsdEstimate,
          wallClockMs: Date.now() - started,
          stopReason: result.stopReason,
          ...result.verification,
          reportPath,
          grade: "",
        };
        appendFileSync(jsonl, `${JSON.stringify(row)}\n`, { mode: 0o600 });
      } finally {
        store.close();
      }
    }
  }
}
