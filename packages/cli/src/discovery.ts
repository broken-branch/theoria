import { readFile } from "node:fs/promises";

interface Discovery { url: string; pid: number; instanceId: string }

async function savedDiscovery(file: string): Promise<{ raw: string; saved: Discovery } | undefined> {
  try {
    const raw = await readFile(file, "utf8");
    const saved: unknown = JSON.parse(raw);
    if (!saved || typeof saved !== "object") return undefined;
    const candidate = saved as Partial<Discovery>;
    if (typeof candidate.url !== "string" || typeof candidate.pid !== "number" || typeof candidate.instanceId !== "string") return undefined;
    const url = new URL(candidate.url);
    if (url.protocol !== "http:" || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || url.username || url.password || !url.searchParams.has("token")) return undefined;
    return { raw, saved: candidate as Discovery };
  } catch { return undefined; }
}

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
}

export async function reusableServer(file: string, request: typeof fetch = fetch): Promise<string | undefined> {
  const discovery = await savedDiscovery(file);
  if (!discovery || !alive(discovery.saved.pid)) return undefined;
  try {
    const status = new URL("/api/status", discovery.saved.url);
    const response = await request(status, { signal: AbortSignal.timeout(1_000) });
    if (response.status !== 200) return undefined;
    const identity = (await response.json()) as { instanceId?: unknown };
    if (identity.instanceId !== discovery.saved.instanceId) return undefined;
    const token = new URL(discovery.saved.url).searchParams.get("token")!;
    const detail = await request(status, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(1_000) });
    if (detail.status !== 200) return undefined;
    const current = (await detail.json()) as { instanceId?: unknown; recent?: unknown; run?: { id?: unknown } | null };
    if (current.instanceId !== discovery.saved.instanceId || !Array.isArray(current.recent)) return undefined;
    const open = new URL("/api/open", discovery.saved.url);
    const opened = await request(open, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(typeof current.run?.id === "string" ? { run: current.run.id } : {}),
      signal: AbortSignal.timeout(1_000),
    });
    if (opened.status !== 200) return undefined;
    const result = (await opened.json()) as { url?: unknown };
    return typeof result.url === "string" ? result.url : undefined;
  } catch { return undefined; }
}

export async function winnerAfterCollision(file: string, probe: (file: string) => Promise<string | undefined> = reusableServer): Promise<string | undefined> {
  let first = await savedDiscovery(file);
  if (!first) return undefined;
  for (let attempt = 0; attempt < 3; attempt++) {
    const winner = await probe(file);
    if (winner) return winner;
    const current = await savedDiscovery(file);
    if (!current || !alive(current.saved.pid)) return undefined;
    if (current.raw !== first.raw) {
      first = current;
      attempt = -1;
      continue;
    }
    if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return undefined;
}
