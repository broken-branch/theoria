import type { Settings } from "@theoria/core";
import { z } from "zod";
import { readLimited } from "./page-fetch.ts";

type Result = { title: string; url: string; snippet: string };

/** Only title, URL and snippet reach the model. */
export async function webSearch(search: NonNullable<Settings["search"]>, query: string, signal: AbortSignal): Promise<Result[]> {
  const url = search.provider === "searxng"
    ? new URL(`${search.baseUrl}/search`)
    : new URL("https://api.search.brave.com/res/v1/web/search");
  url.searchParams.set("q", query);
  if (search.provider === "searxng") url.searchParams.set("format", "json");
  else url.searchParams.set("count", "10");
  const key = search.provider === "brave" ? process.env[search.apiKeyEnv] : undefined;
  if (search.provider === "brave" && !key) throw new Error(`${search.apiKeyEnv} is unset`);
  const response = await fetch(url, {
    headers: search.provider === "brave" ? { "X-Subscription-Token": key! } : {},
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  });
  const body = await readLimited(response);
  if (!response.ok) throw new Error(`${search.provider} search returned ${response.status}`);
  const data: unknown = JSON.parse(body);
  const items: unknown = search.provider === "searxng"
    ? z.object({ results: z.array(z.unknown()) }).parse(data).results
    : z.object({ web: z.object({ results: z.array(z.unknown()) }) }).parse(data).web.results;
  return (items as unknown[]).slice(0, 10).map((item) => {
    const value = z.object({ title: z.string(), url: z.string(), content: z.string().optional(), description: z.string().optional() }).parse(item);
    return { title: value.title, url: value.url, snippet: value.content ?? value.description ?? "" };
  });
}
