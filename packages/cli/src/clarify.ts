import readline from "node:readline";
import type { Intake } from "@theoria/core";

/**
 * Prints each question with its choices numbered and reads one line per question: a choice's number picks it, an
 * empty line takes the default, anything else is the answer itself.
 */
export async function askOnStdin(intake: Intake, stderr: NodeJS.WritableStream): Promise<string[]> {
  if (intake.questions.length === 0) return [];
  const rl = readline.createInterface({ input: process.stdin, terminal: false });
  // The async iterator buffers lines that arrive before they are asked for, which piped input does; `rl.question`
  // drops them and then hangs on a closed stdin.
  const lines = rl[Symbol.asyncIterator]();
  try {
    const answers: string[] = [];
    for (const [i, q] of intake.questions.entries()) {
      stderr.write(`${i + 1}. ${q.question}\n`);
      q.choices.forEach((choice, n) => stderr.write(`   ${n + 1}) ${choice}${choice === q.default ? " (default)" : ""}\n`));
      stderr.write(`   number or answer [${q.choices.indexOf(q.default) + 1}] `);
      const { value, done } = await lines.next();
      if (done) throw new Error("stdin closed before every question was answered; pass --use-defaults to skip them");
      if (!process.stdin.isTTY) stderr.write("\n");
      const answer = value.trim();
      const picked = /^\d+$/.test(answer) ? q.choices[Number(answer) - 1] : undefined;
      answers.push(answer === "" ? q.default : picked ?? answer);
    }
    return answers;
  } finally {
    rl.close();
  }
}

export function useDefaults(intake: Intake): string[] {
  return intake.questions.map((q) => q.default);
}
