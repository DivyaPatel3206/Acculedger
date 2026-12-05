/**
 * Insights (design spec): one sentence above everything, the trend that matters most this period.
 * Pure. Picks the largest relative change among the figures the person may see; says nothing when there is no base.
 */
export type Trend = { what: "sales" | "cash" | "purchases"; now: bigint; before: bigint };
const NAME = { sales: "Sales", cash: "Money received", purchases: "Purchases" } as const;

export function headline(trends: Trend[], words: (p: bigint) => string): string | null {
  const scored = trends.filter((t) => t.before > 0n).map((t) => ({ t, pct: Number(((t.now - t.before) * 1000n) / t.before) / 10 }));
  if (!scored.length) return trends.some((t) => t.now > 0n) ? null : "No sales, purchases or payments were recorded in this period.";
  // Sales and cash first when the changes are close: they matter most to a shop owner.
  const rank = { sales: 0, cash: 1, purchases: 2 } as const;
  scored.sort((a, b) => Math.abs(b.pct) - Math.abs(a.pct) || rank[a.t.what] - rank[b.t.what]);
  const { t, pct } = scored[0];
  const r = Math.round(Math.abs(pct));
  if (r < 3) return `${NAME[t.what]} held steady at ${words(t.now)}, about the same as the period before.`;
  return `${NAME[t.what]} ${pct > 0 ? "rose" : "fell"} ${r}% to ${words(t.now)}, from ${words(t.before)} in the period before.`;
}
