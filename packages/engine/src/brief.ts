import { FETCH_TIMEOUT_MS, fetchPage } from "./verify/index.ts";

const URL_BRIEF = /^https?:\/\/\S+$/;
const MAX_PAGE_CHARS = 20_000;

/** The brief URL is the user's own choice, so it retains the unrestricted fetch path. */
export async function resolveBrief(
  brief: string,
  options: { signal: AbortSignal; fetch?: typeof globalThis.fetch | undefined },
): Promise<{ brief: string }> {
  const url = brief.trim();
  if (!URL_BRIEF.test(url)) return { brief };
  const text = await fetchPage(url, options.fetch ?? globalThis.fetch, options.signal, FETCH_TIMEOUT_MS);
  return { brief: `Brief from ${url}:\n\n${text.slice(0, MAX_PAGE_CHARS)}` };
}
