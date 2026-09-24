import { randomBytes } from "node:crypto";
import type { ServerResponse } from "node:http";
import { z } from "zod";

export const OpenSchema = z.object({
  run: z.string().optional(),
  brief: z.string().trim().max(4000).optional(),
}).refine(({ run, brief }) => run === undefined || brief === undefined, { message: "run and brief cannot both be set" });
export type OpenTarget = z.infer<typeof OpenSchema>;

export function openCodes(origin: string, session: string) {
  const codes = new Map<string, { target: string; expiresAt: number }>();

  const mint = (target: OpenTarget = {}): string => {
    const now = Date.now();
    for (const [code, pending] of codes) if (pending.expiresAt <= now) codes.delete(code);
    const destination = new URL("/", origin);
    if (target.run !== undefined) destination.searchParams.set("run", target.run);
    if (target.brief !== undefined) destination.searchParams.set("brief", target.brief);
    const code = randomBytes(24).toString("base64url");
    codes.set(code, { target: `${destination.pathname}${destination.search}`, expiresAt: now + 60_000 });
    return `${origin}/open/${code}`;
  };

  const redeem = (method: string | undefined, pathname: string, response: ServerResponse): boolean => {
    const match = /^\/open\/([^/]+)$/.exec(pathname);
    if (method !== "GET" || !match) return false;
    const code = match[1] ?? "";
    const pending = codes.get(code);
    codes.delete(code);
    if (!pending || pending.expiresAt <= Date.now()) {
      response.writeHead(404, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
      response.end("This link is invalid or expired. Run `theoria open` again.\n");
      return true;
    }
    response.writeHead(303, {
      location: pending.target,
      "set-cookie": `theoria_session=${session}; HttpOnly; SameSite=Strict; Path=/`,
      "cache-control": "no-store",
    });
    response.end();
    return true;
  };

  return { mint, redeem };
}
