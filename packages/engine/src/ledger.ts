import type { Claim } from "@theoria/core";

/** A claim the loop holds: a researcher's, or one the prior-findings cache took from the done run `priorRun`. */
export type LedgerClaim = Claim & { priorRun?: string | undefined };

/** Case, punctuation and spacing do not make a claim new; the same rule fingerprints a sub-question for the cache. */
export function normalise(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

function host(url: string): string {
  return new URL(url).hostname.replace(/^www\./, "");
}

/** Every claim the researchers returned, deduped on (url, normalised text); the stop rules read it, never the model. */
export class Ledger {
  readonly claims: LedgerClaim[] = [];
  readonly #keys = new Set<string>();

  /** Adds what a researcher returned; `added` is how many were new to the ledger. */
  add(claims: readonly LedgerClaim[]): { returned: number; added: number } {
    let added = 0;
    for (const claim of claims) {
      const key = `${claim.url}\n${normalise(claim.text)}`;
      if (this.#keys.has(key)) continue;
      this.#keys.add(key);
      this.claims.push(claim);
      added++;
    }
    return { returned: claims.length, added };
  }

  forSubQuestion(index: number): LedgerClaim[] {
    return this.claims.filter((claim) => claim.sub_question === index);
  }

  /**
   * Proposal §3: a sub-question is sufficient when every load-bearing claim has two independent sources (distinct
   * hosts, same claim text) or one primary source. Nothing load-bearing yet means not sufficient.
   */
  sufficient(index: number): boolean {
    const groups = new Map<string, LedgerClaim[]>();
    for (const claim of this.forSubQuestion(index)) {
      if (!claim.load_bearing) continue;
      const key = normalise(claim.text);
      groups.set(key, [...(groups.get(key) ?? []), claim]);
    }
    if (groups.size === 0) return false;
    return [...groups.values()].every(
      (sources) => sources.some((claim) => claim.primary) || new Set(sources.map((claim) => host(claim.url))).size >= 2,
    );
  }
}
