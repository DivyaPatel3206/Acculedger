/**
 * Pure aggregation used by the dashboards. Every figure names what it measures. Inputs are rows already scoped to one
 * organization by the service layer (and RLS).
 */
import { CHART, KEY_BY_CODE, isDebitNormal, type AccountKey } from "./chart";

export type AccountMovement = { code: string; debitPaise: bigint; creditPaise: bigint };
export type Balances = Record<AccountKey, bigint>;

/** Natural-sign balance per system account (debit-normal: Dr − Cr; credit-normal: Cr − Dr). Unknown codes ignored. */
export function balances(rows: readonly AccountMovement[]): Balances {
  const out = Object.fromEntries(Object.keys(CHART).map((k) => [k, 0n])) as Balances;
  for (const r of rows) {
    const k = KEY_BY_CODE[r.code];
    if (!k) continue;
    out[k] += isDebitNormal(k) ? r.debitPaise - r.creditPaise : r.creditPaise - r.debitPaise;
  }
  return out;
}

export type ProfitAndLoss = {
  grossSalesPaise: bigint; salesCreditNotesPaise: bigint; netSalesPaise: bigint;
  grossPurchasesPaise: bigint; purchaseCreditNotesPaise: bigint; netPurchasesPaise: bigint;
  incomePaise: bigint; expensesPaise: bigint; profitPaise: bigint;
};
/** Accrual basis, excluding GST. Purchases are expensed when recorded (no inventory valuation / COGS). */
export function profitAndLoss(b: Balances): ProfitAndLoss {
  const netSales = b.SALES - b.SALES_RETURNS, netPurch = b.PURCHASES - b.PURCHASE_RETURNS;
  return {
    grossSalesPaise: b.SALES, salesCreditNotesPaise: b.SALES_RETURNS, netSalesPaise: netSales,
    grossPurchasesPaise: b.PURCHASES, purchaseCreditNotesPaise: b.PURCHASE_RETURNS, netPurchasesPaise: netPurch,
    incomePaise: netSales, expensesPaise: netPurch, profitPaise: netSales - netPurch,
  };
}
export function gstHeads(b: Balances) {
  return {
    output: { cgstPaise: b.OUTPUT_CGST, sgstPaise: b.OUTPUT_SGST, igstPaise: b.OUTPUT_IGST },
    input: { cgstPaise: b.INPUT_CGST, sgstPaise: b.INPUT_SGST, igstPaise: b.INPUT_IGST },
  };
}

export type OpenItem = { id: string; totalPaise: bigint; paidPaise: bigint; creditedPaise: bigint; issueDate: Date; dueDate: Date | null };
export type Ageing = { outstandingPaise: bigint; overduePaise: bigint; overdueCount: number; buckets: { label: string; paise: bigint }[] };
const DAY = 86_400_000;
/** Outstanding = total − credit notes − recorded payments. Overdue = outstanding past the due date (no due date = not overdue). */
export function ageing(items: readonly OpenItem[], asOf: Date): Ageing {
  const buckets = [{ label: "Not due", paise: 0n }, { label: "1–30 days", paise: 0n }, { label: "31–60 days", paise: 0n }, { label: "61–90 days", paise: 0n }, { label: "90+ days", paise: 0n }];
  let out = 0n, overdue = 0n, n = 0;
  const today = Date.UTC(asOf.getUTCFullYear(), asOf.getUTCMonth(), asOf.getUTCDate());
  for (const i of items) {
    const open = i.totalPaise - i.paidPaise - i.creditedPaise;
    if (open <= 0n) continue;
    out += open;
    const late = i.dueDate ? Math.floor((today - i.dueDate.getTime()) / DAY) : 0;
    const idx = late <= 0 ? 0 : late <= 30 ? 1 : late <= 60 ? 2 : late <= 90 ? 3 : 4;
    buckets[idx].paise += open;
    if (idx > 0) { overdue += open; n++; }
  }
  return { outstandingPaise: out, overduePaise: overdue, overdueCount: n, buckets };
}

export const monthKey = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
/** Last n calendar months ending with asOf's month, oldest first. */
export function monthRange(asOf: Date, n: number): string[] {
  return Array.from({ length: n }, (_, i) => monthKey(new Date(Date.UTC(asOf.getUTCFullYear(), asOf.getUTCMonth() - (n - 1 - i), 1))));
}
/** Sums values into month buckets for the given months; rows outside the range are ignored. */
export function byMonth<T>(rows: readonly T[], months: readonly string[], date: (r: T) => Date, value: (r: T) => bigint): bigint[] {
  const idx = new Map(months.map((m, i) => [m, i]));
  const out = months.map(() => 0n);
  for (const r of rows) { const i = idx.get(monthKey(date(r))); if (i !== undefined) out[i] += value(r); }
  return out;
}
/** Top n groups by value, with the rest summed into "Other". */
export function topGroups(rows: readonly { key: string; label: string; value: bigint }[], n: number) {
  const m = new Map<string, { label: string; value: bigint }>();
  for (const r of rows) { const g = m.get(r.key) ?? { label: r.label, value: 0n }; g.value += r.value; m.set(r.key, g); }
  const sorted = [...m.values()].sort((a, b) => (b.value > a.value ? 1 : b.value < a.value ? -1 : a.label.localeCompare(b.label)));
  const head = sorted.slice(0, n), rest = sorted.slice(n).reduce((a, g) => a + g.value, 0n);
  return rest > 0n ? [...head, { label: "Other", value: rest }] : head;
}
