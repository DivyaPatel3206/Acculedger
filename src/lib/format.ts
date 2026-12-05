/** Display helpers. Money is integer paise (bigint or number); never floats in storage. */
export function inr(paise: bigint | number | string | null | undefined): string {
  if (paise === null || paise === undefined) return "—";
  const p = BigInt(paise), neg = p < 0n, a = neg ? -p : p;
  const r = (a / 100n).toString();
  const last3 = r.slice(-3), rest = r.slice(0, -3);
  const grouped = rest ? `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ",")},${last3}` : last3;
  return `${neg ? "−" : ""}₹${grouped}.${(a % 100n).toString().padStart(2, "0")}`;
}
/** Whole rupees for headline figures (paise stay in tables and bills): ₹6,42,850. Rounds half up. */
export function inrWhole(paise: bigint | number | string | null | undefined): string {
  if (paise === null || paise === undefined) return "—";
  const p = BigInt(paise), neg = p < 0n, a = neg ? -p : p;
  return inr((neg ? -1n : 1n) * ((a + 50n) / 100n) * 100n).replace(/\.00$/, "");
}
export const shortDate = (d: Date | string | null | undefined) =>
  d ? new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }) : "—";
export const monthLabel = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-IN", { month: "short", year: "2-digit", timeZone: "UTC" });
export const humanize = (s: string) => s.toLowerCase().replaceAll("_", " ");
/** Compact rupees for axis ticks and small tiles: ₹950, ₹12.5k, ₹3.2L, ₹1.4Cr (Indian units). */
export function inrCompact(paise: bigint | number | string): string {
  const r = Number(BigInt(paise)) / 100, a = Math.abs(r), s = r < 0 ? "−" : "";
  const f = (v: number) => (v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1).replace(/\.0$/, "") : v.toFixed(2).replace(/\.?0+$/, ""));
  if (a >= 1e7) return `${s}₹${f(a / 1e7)}Cr`;
  if (a >= 1e5) return `${s}₹${f(a / 1e5)}L`;
  if (a >= 1e3) return `${s}₹${f(a / 1e3)}k`;
  return `${s}₹${Math.round(a)}`;
}
/** Rupees for sentences, in Indian units spelled out: ₹950, ₹12,500, ₹1.18 lakh, ₹2.4 crore (design spec voice). */
export function inrWords(paise: bigint | number | string): string {
  const r = Number(BigInt(paise)) / 100, a = Math.abs(r), s = r < 0 ? "−" : "";
  const f = (v: number) => (v >= 10 ? v.toFixed(1) : v.toFixed(2)).replace(/\.?0+$/, "");
  if (a >= 1e7) return `${s}₹${f(a / 1e7)} crore`;
  if (a >= 1e5) return `${s}₹${f(a / 1e5)} lakh`;
  return `${s}₹${Math.round(a).toLocaleString("en-IN")}`;
}
