/**
 * Calendar logic for the daily alerts job. Pure, so it can be unit-tested.
 *
 * Each periodic alert has a window of a few days instead of one exact day, so a missed or failed run catches up the
 * next day; the notification's dedup key (per month) still makes it arrive once.
 *
 * GST dates are the usual monthly due dates for regular (non-QRMP) filers: GSTR-1 by the 11th and GSTR-3B by the
 * 20th, for the previous month. Quarterly (QRMP) filers have different dates; the alert says "monthly filers".
 */
export type Periodic = "GSTR1_DUE" | "GSTR3B_DUE" | "MONTHLY_SUMMARY" | "GSTIN_RECHECK";

const WINDOWS: Record<Periodic, [number, number]> = {
  MONTHLY_SUMMARY: [1, 3], // first three days of the month, for the month just ended
  GSTIN_RECHECK: [1, 3],
  GSTR1_DUE: [8, 10], // a few days before the 11th
  GSTR3B_DUE: [17, 19], // a few days before the 20th
};

export function periodicDue(today: string): Periodic[] {
  const d = Number(today.slice(8, 10));
  return (Object.keys(WINDOWS) as Periodic[]).filter((k) => d >= WINDOWS[k][0] && d <= WINDOWS[k][1]);
}

/** The calendar month before `today` (YYYY-MM-DD) as { label: "2026-11", from: "2026-11-01", to: "2026-11-30" }. */
export function previousMonth(today: string) {
  const y = Number(today.slice(0, 4)), m = Number(today.slice(5, 7));
  const py = m === 1 ? y - 1 : y, pm = m === 1 ? 12 : m - 1;
  const last = new Date(Date.UTC(py, pm, 0)).getUTCDate();
  const label = `${py}-${String(pm).padStart(2, "0")}`;
  return { label, from: `${label}-01`, to: `${label}-${String(last).padStart(2, "0")}`, name: new Date(Date.UTC(py, pm - 1, 1)).toLocaleString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" }) };
}

export const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** Overdue alerts cover invoices that fell due in the last week, so the first run does not flood old debts. */
export const OVERDUE_LOOKBACK_DAYS = 7;
/** High late-payment risk is announced when the invoice falls due within this many days. */
export const RISK_LEAD_DAYS = 5;
