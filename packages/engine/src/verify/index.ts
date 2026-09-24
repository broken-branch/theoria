import type { Verification } from "@theoria/core";
import { fetchPage, PageFetchError, publicFetch } from "@theoria/providers";
import type { LedgerClaim } from "../ledger.ts";

export { fetchPage, PageFetchError } from "@theoria/providers";

interface PresentClaim extends LedgerClaim {
  verification: "verified";
  originalConfidence: number;
}

export interface MissingQuoteClaim extends LedgerClaim {
  verification: "quote-missing";
  originalConfidence: number;
  nearest: string;
}

export type VerifiedClaim = PresentClaim | MissingQuoteClaim;

export interface DroppedClaim extends LedgerClaim {
  verification: "unreachable";
}

export interface VerificationResult {
  claims: VerifiedClaim[];
  dropped: DroppedClaim[];
  counts: { verified: number; flagged: number; dropped: number };
  elapsedMs: number;
}

export interface VerifyOptions {
  signal: AbortSignal;
  timeoutMs?: number;
  fetch?: typeof globalThis.fetch;
}

/** Removes verifier-only diagnostics before a result crosses the run-store boundary. */
export function verificationRecord(verification: VerificationResult): Verification {
  return {
    ...verification.counts,
    elapsedMs: verification.elapsedMs,
    claims: verification.claims.map((claim) => {
      if (claim.verification === "verified") return claim;
      const { nearest: _nearest, ...stored } = claim;
      void _nearest;
      return stored;
    }),
    droppedClaims: verification.dropped,
  };
}

const CONCURRENCY = 6;
export const FETCH_TIMEOUT_MS = 10_000;

/**
 * Both sides pass through the same normalisation, so typography (curly quotes, dashes, non-breaking and zero-width
 * spaces, case; NFKC also turns an ellipsis into "...") cannot separate a copied span from its page. A paraphrase
 * still fails: the quote must appear whole (0008).
 */
function normalise(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/[\u200B-\u200D\u2060\uFEFF]/g, " ")
    .replace(/`/g, "")
    .replace(/\|/g, " ")
    .replace(/\s+/g, " ")
    .replace(/\s+([.,;:!?)])/g, "$1")
    .replace(/\(\s+/g, "(")
    .trim();
}

function nearestQuotePrefix(page: string, quote: string): string {
  const words = quote.split(" ");
  if (words.length < 3) return "";

  let low = 3;
  let high = words.length;
  let matched = "";
  let start = -1;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const prefix = words.slice(0, middle).join(" ");
    const index = page.indexOf(prefix);
    if (index === -1) {
      high = middle - 1;
    } else {
      matched = prefix;
      start = index;
      low = middle + 1;
    }
  }
  if (start === -1) return "";

  const windowStart = Math.max(0, start - 60);
  const windowEnd = Math.min(page.length, start + matched.length + 60, windowStart + 320);
  return page.slice(windowStart, windowEnd);
}


/** Fetches each distinct URL once, with bounded parallelism, then checks whole-quote inclusion after normalising both sides. */
export async function verifyClaims(claims: readonly LedgerClaim[], options: VerifyOptions): Promise<VerificationResult> {
  const started = performance.now();
  const fetcher = options.fetch ?? publicFetch;
  const timeoutMs = options.timeoutMs ?? FETCH_TIMEOUT_MS;
  const urls = [...new Set(claims.map((claim) => claim.url))];
  const pages = new Map<string, string | undefined>();
  let next = 0;

  async function worker(): Promise<void> {
    while (next < urls.length) {
      const url = urls[next++];
      if (url === undefined) continue;
      try {
        pages.set(url, normalise(await fetchPage(url, fetcher, options.signal, timeoutMs)));
      } catch (error) {
        if (!(error instanceof PageFetchError)) throw error;
        pages.set(url, undefined);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, urls.length) }, worker));

  const kept: VerifiedClaim[] = [];
  const dropped: DroppedClaim[] = [];
  for (const claim of claims) {
    const page = pages.get(claim.url);
    if (page === undefined) {
      dropped.push({ ...claim, verification: "unreachable" });
    } else if (page.includes(normalise(claim.quote))) {
      kept.push({ ...claim, verification: "verified", originalConfidence: claim.confidence });
    } else {
      const quote = normalise(claim.quote);
      kept.push({
        ...claim,
        confidence: claim.confidence / 2,
        verification: "quote-missing",
        originalConfidence: claim.confidence,
        nearest: nearestQuotePrefix(page, quote),
      });
    }
  }

  return {
    claims: kept,
    dropped,
    counts: {
      verified: kept.filter((claim) => claim.verification === "verified").length,
      flagged: kept.filter((claim) => claim.verification === "quote-missing").length,
      dropped: dropped.length,
    },
    elapsedMs: Math.round(performance.now() - started),
  };
}
