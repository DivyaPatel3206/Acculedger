/** GST rate is stored in basis points (1800 = 18%) and shown to people as a percent. */
export function bpToPercent(bp: number | null | undefined): string {
  if (bp === null || bp === undefined) return "";
  return (bp / 100).toString();
}
/** "18", "18%", "0.25" → 1800, 1800, 25. Null when not a percent between 0 and 100 with at most two decimals. */
export function percentToBp(input: string): number | null {
  const s = input.trim().replace(/%$/, "").trim();
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(s)) return null;
  const bp = Math.round(Number(s) * 100);
  return bp <= 10000 ? bp : null;
}
