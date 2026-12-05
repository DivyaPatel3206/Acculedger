/**
 * How good are HSN suggestions, measured against what people actually confirmed. Pure.
 *
 * Following the two-level framing of Lee et al. (arXiv:2111.01663, Korea Customs Service: 4-digit heading, then
 * 6-digit subheading), accuracy is reported at chapter (2), heading (4) and full-code level, plus top-k recall: did
 * the confirmed code appear anywhere in the retrieved candidates shown to the user? Low recall means retrieval misses
 * the right code (fix the master or search); high recall with low top-1 means ranking is the weak step.
 */
export type HsnDecision = { suggested: string | null; confirmed: string; candidates: readonly string[]; source: string };
export type Rate = { hits: number; of: number; rate: number | null };
export type HsnAccuracy = { decisions: number; exact: Rate; heading: Rate; chapter: Rate; candidateRecall: Rate; bySource: Record<string, { exact: Rate; heading: Rate }> };

const rate = (hits: number, of: number): Rate => ({ hits, of, rate: of ? Math.round((hits / of) * 1000) / 1000 : null });
const digits = (c: string) => c.replace(/\D/g, "");
const sameTo = (a: string | null, b: string, n: number) => !!a && digits(a).length >= n && digits(b).length >= n && digits(a).slice(0, n) === digits(b).slice(0, n);

export function hsnAccuracy(rows: readonly HsnDecision[]): HsnAccuracy {
  const withSuggestion = rows.filter((r) => r.suggested);
  const exact = withSuggestion.filter((r) => digits(r.suggested!) === digits(r.confirmed)).length;
  const heading = withSuggestion.filter((r) => sameTo(r.suggested, r.confirmed, 4)).length;
  const chapter = withSuggestion.filter((r) => sameTo(r.suggested, r.confirmed, 2)).length;
  const withCandidates = rows.filter((r) => r.candidates.length);
  const recall = withCandidates.filter((r) => r.candidates.some((c) => digits(c) === digits(r.confirmed))).length;
  const bySource: HsnAccuracy["bySource"] = {};
  for (const src of [...new Set(withSuggestion.map((r) => r.source))].sort()) {
    const g = withSuggestion.filter((r) => r.source === src);
    bySource[src] = { exact: rate(g.filter((r) => digits(r.suggested!) === digits(r.confirmed)).length, g.length), heading: rate(g.filter((r) => sameTo(r.suggested, r.confirmed, 4)).length, g.length) };
  }
  return { decisions: rows.length, exact: rate(exact, withSuggestion.length), heading: rate(heading, withSuggestion.length), chapter: rate(chapter, withSuggestion.length), candidateRecall: rate(recall, withCandidates.length), bySource };
}
