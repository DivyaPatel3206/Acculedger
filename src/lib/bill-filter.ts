/** Bill list filters (Sales and Purchases): one row of choices, kept in the address. */
export const BILL_FILTERS = ["all", "open", "overdue", "paid", "month"] as const;
export type BillFilter = (typeof BILL_FILTERS)[number];
export const FILTER_LABEL: Record<BillFilter, string> = { all: "All", open: "Unpaid", overdue: "Overdue", paid: "Paid", month: "This month" };

export function parseBillFilter(v: string | string[] | undefined): BillFilter {
  const s = Array.isArray(v) ? v[0] : v;
  return (BILL_FILTERS as readonly string[]).includes(s ?? "") ? (s as BillFilter) : "all";
}
export function parsePage(v: string | string[] | undefined): number {
  const n = Number(Array.isArray(v) ? v[0] : v);
  return Number.isInteger(n) && n >= 1 && n <= 200 ? n : 1;
}
/** Statuses that still have money open on them. */
export const OPEN_STATUSES = ["ISSUED", "PARTIALLY_PAID"] as const;
export function monthStart(today: string): string { return `${today.slice(0, 7)}-01`; }
