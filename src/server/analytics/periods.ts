/** Date ranges and data-quality checks for analytics. Pure. Dates are YYYY-MM-DD in the business time zone. */
export type RangePreset = "30d" | "90d" | "6m" | "fy" | "custom";
export type DateRange = { from: string; to: string; preset: RangePreset; label: string };

const pad = (n: number) => String(n).padStart(2, "0");
const addDays = (s: string, n: number) => new Date(Date.parse(`${s}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const ISO = /^\d{4}-\d{2}-\d{2}$/;

export function resolveRange(preset: string | undefined, today: string, custom?: { from?: string; to?: string }): DateRange {
  const [y, m] = today.split("-").map(Number);
  switch (preset) {
    case "30d": return { from: addDays(today, -29), to: today, preset, label: "Last 30 days" };
    case "90d": return { from: addDays(today, -89), to: today, preset, label: "Last 90 days" };
    case "fy": { const fy = m >= 4 ? y : y - 1; return { from: `${fy}-04-01`, to: today, preset, label: `FY ${fy}-${String(fy + 1).slice(2)} to date` }; }
    case "custom": {
      const f = custom?.from, t = custom?.to;
      if (f && t && ISO.test(f) && ISO.test(t) && !Number.isNaN(Date.parse(f)) && !Number.isNaN(Date.parse(t)) && f <= t && t <= today && Date.parse(t) - Date.parse(f) <= 3 * 366 * 86_400_000)
        return { from: f, to: t, preset: "custom", label: `${f} to ${t}` };
      return resolveRange("6m", today); // invalid custom range falls back (the UI shows the applied range)
    }
    default: {
      const d = new Date(Date.UTC(y, m - 6, 1));
      return { from: `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-01`, to: today, preset: "6m", label: "Last 6 months" };
    }
  }
}
/** Same-length range immediately before `r`, for comparisons. */
export function previousRange(r: DateRange): { from: string; to: string } {
  const days = Math.round((Date.parse(r.to) - Date.parse(r.from)) / 86_400_000) + 1;
  return { from: addDays(r.from, -days), to: addDays(r.from, -1) };
}
/** Month keys from `from` to `to` inclusive. */
export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  let [y, m] = from.split("-").map(Number);
  const [ty, tm] = to.split("-").map(Number);
  while (y < ty || (y === ty && m <= tm)) { out.push(`${y}-${pad(m)}`); m++; if (m > 12) { m = 1; y++; } }
  return out;
}
/** Complete months before the current one: forecasts never train on a partial month. */
export function completeMonths(today: string, n: number): { months: string[]; from: string; to: string } {
  const [y, m] = today.split("-").map(Number);
  const end = new Date(Date.UTC(y, m - 1, 0)), start = new Date(Date.UTC(y, m - 1 - n, 1));
  const from = start.toISOString().slice(0, 10), to = end.toISOString().slice(0, 10);
  return { months: monthsBetween(from, to), from, to };
}

export type QualityIssue = { code: string; message: string; severity: "info" | "warning" };
export function dataQuality(i: {
  salesInvoices: number; purchaseInvoices: number; payments: number; monthsWithActivity: number; monthsInRange: number;
  unlinkedItems: number; reviewRequired: number; unreconciledPayments: number; draftInvoices: number; inventoryTracked: boolean;
}): QualityIssue[] {
  const q: QualityIssue[] = [];
  if (i.salesInvoices === 0 && i.purchaseInvoices === 0) q.push({ code: "NO_DATA", severity: "warning", message: "No issued invoices in this period, so there is nothing to analyse yet." });
  else if (i.salesInvoices + i.purchaseInvoices < 5) q.push({ code: "FEW_RECORDS", severity: "warning", message: `Only ${i.salesInvoices + i.purchaseInvoices} invoices in this period; figures are not a reliable trend.` });
  if (i.monthsInRange > 1 && i.monthsWithActivity < i.monthsInRange) q.push({ code: "GAPS", severity: "info", message: `${i.monthsInRange - i.monthsWithActivity} of ${i.monthsInRange} months have no recorded invoices. Missing months may be unrecorded rather than zero.` });
  if (i.payments === 0 && i.salesInvoices > 0) q.push({ code: "NO_PAYMENTS", severity: "info", message: "No payments recorded in this period; cash figures will be zero until receipts are recorded." });
  if (i.unlinkedItems > 0) q.push({ code: "UNLINKED_ITEMS", severity: "info", message: `${i.unlinkedItems} invoice lines are not linked to a product, so product rankings group them by description.` });
  if (i.reviewRequired > 0) q.push({ code: "TAX_REVIEW", severity: "warning", message: `${i.reviewRequired} invoices are flagged for tax review; GST figures may change.` });
  if (i.unreconciledPayments > 0) q.push({ code: "RECONCILIATION", severity: "warning", message: `${i.unreconciledPayments} payments need reconciliation review.` });
  if (i.draftInvoices > 0) q.push({ code: "DRAFTS", severity: "info", message: `${i.draftInvoices} draft invoices are not counted until issued.` });
  if (!i.inventoryTracked) q.push({ code: "NO_INVENTORY", severity: "info", message: "Inventory is not tracked in AccuLedger, so stock levels and stock-based insights are unavailable." });
  return q;
}
