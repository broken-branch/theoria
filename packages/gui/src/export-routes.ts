import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { AudienceSchema, buildExport, type RunStore } from "@theoria/core";
import { z } from "zod";
import { reportHtml, writePdf } from "./report-html.ts";

export const ExportSchema = z.object({
  audience: AudienceSchema,
  delivery: z.enum(["copy", "save"]),
  format: z.enum(["txt", "markdown", "pdf"]).default("markdown"),
  path: z.string().optional(),
});

export async function exportRun(
  store: RunStore,
  runId: string,
  requestExport: z.infer<typeof ExportSchema>,
): Promise<{ status: number; body: unknown }> {
  const row = store.getRun(runId);
  if (!row || row.status !== "done") return { status: 409, body: { error: "run is not ready to export" } };
  const artifacts = buildExport(row, store.listCalls(runId), store.listEvents(runId));
  const bundle = `${JSON.stringify(artifacts.bundle, null, 2)}\n`;
  const human = requestExport.format === "txt" ? artifacts.text : artifacts.markdown;
  if (requestExport.delivery === "copy") {
    return { status: 200, body: { copied: requestExport.audience === "human" ? human : bundle } };
  }
  if (!requestExport.path?.trim()) return { status: 400, body: { error: "a save path is required" } };
  const entered = requestExport.path.startsWith("~/")
    ? path.join(os.homedir(), requestExport.path.slice(2))
    : path.resolve(requestExport.path);
  const base = entered.replace(/\.(?:txt|md|pdf|json)$/i, "");
  const written: string[] = [];
  const write = (file: string, content: string) => {
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(file, content, { encoding: "utf8", mode: 0o600 });
    chmodSync(file, 0o600);
    written.push(file);
  };
  try {
    if (requestExport.audience !== "ai") {
      if (requestExport.format === "pdf") {
        await writePdf(reportHtml(artifacts.markdown), `${base}.pdf`);
        written.push(`${base}.pdf`);
      } else {
        write(`${base}.${requestExport.format === "txt" ? "txt" : "md"}`, human);
      }
    }
    if (requestExport.audience !== "human") {
      write(`${base}.json`, bundle);
      write(`${base}.llms.md`, artifacts.llms);
    }
  } catch (cause) {
    const { code, path: file } = cause as NodeJS.ErrnoException;
    if (!code) throw cause;
    return { status: 400, body: { error: `cannot write ${file ?? base}: ${code}` } };
  }
  return { status: 200, body: { written } };
}
