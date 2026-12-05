/** HSN reuse (Day 9). Pure: two product texts are "the same product" when they match after normalising case,
 *  spacing and punctuation. Deliberately strict: "Cotton yarn 40s" and "Cotton yarn 60s" are different products. */
export function normaliseDescription(s: string): string {
  return s.toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

export type Decision = { description: string; codeId: string; decidedAt: Date };
/** Latest human decision per normalised text. */
export function rememberedCodes(decisions: readonly Decision[]): Map<string, string> {
  const latest = new Map<string, Decision>();
  for (const d of decisions) {
    const k = normaliseDescription(d.description);
    if (!k) continue;
    const cur = latest.get(k);
    if (!cur || d.decidedAt > cur.decidedAt) latest.set(k, d);
  }
  return new Map([...latest].map(([k, d]) => [k, d.codeId]));
}
