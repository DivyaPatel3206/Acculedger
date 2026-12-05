/**
 * Moments worth remembering (design spec, Phase 3). Pure.
 * - The start checklist: add a customer, send a first bill, invite your accountant. It stays until done, then goes.
 * - "November is all clear": every bank entry of the month matches the books and no bill of the month needs a GST
 *   check. AccuLedger does not know whether a return was filed, so the sentence never says so.
 * - The monthly summary: three sentences, numbers first, not a report.
 */
export type ChecklistFacts = { customers: number | null; billsSent: number | null; accountants: number | null };
export type ChecklistItem = { key: "customer" | "send" | "accountant"; done: boolean; href: string };

export function startChecklist(f: ChecklistFacts): ChecklistItem[] | null {
  const items: ChecklistItem[] = [];
  if (f.customers !== null) items.push({ key: "customer", done: f.customers > 0, href: "/parties?show=customers#all-h" });
  if (f.billsSent !== null) items.push({ key: "send", done: f.billsSent > 0, href: "/sales?show=all#bills" });
  if (f.accountants !== null) items.push({ key: "accountant", done: f.accountants > 0, href: "/admin#mem" });
  return items.length && items.some((i) => !i.done) ? items : null;
}

export type MonthFacts = { month: string; bankLines: number; bankOpen: number; gstChecks: number };
export const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** "2026-11" → { label: "November 2026", name: "November" } when the month is all clear, else null. */
export function allClear(f: MonthFacts): { month: string; name: string; label: string; lines: number } | null {
  if (f.bankLines === 0 || f.bankOpen > 0 || f.gstChecks > 0) return null;
  const [y, m] = f.month.split("-").map(Number);
  return { month: f.month, name: MONTH_NAMES[m - 1], label: `${MONTH_NAMES[m - 1]} ${y}`, lines: f.bankLines };
}
/** One line to send the accountant: counts only, no amounts or party names. */
export const allClearShareText = (c: { label: string; lines: number }) => `${c.label} is all clear in AccuLedger: all ${c.lines} bank entries match the books and no bill needs a GST check.`;

export type SummaryFacts = { monthName: string; salesPaise: bigint; purchasesPaise: bigint; cashInPaise: bigint; cashOutPaise: bigint; owedToYouPaise: bigint; youOwePaise: bigint; gstPaise: bigint };
export function monthlySummary(f: SummaryFacts, words: (p: bigint) => string): [string, string, string] {
  const kept = f.salesPaise - f.purchasesPaise;
  return [
    `In ${f.monthName} you sold ${words(f.salesPaise)} and bought ${words(f.purchasesPaise)}, so ${kept >= 0n ? `you kept about ${words(kept)}` : `you spent ${words(-kept)} more than you sold`} before other costs.`,
    `${words(f.cashInPaise)} came into the bank and ${words(f.cashOutPaise)} went out.`,
    `Customers owe you ${words(f.owedToYouPaise)} and you owe suppliers ${words(f.youOwePaise)}; GST for ${f.monthName} is about ${words(f.gstPaise)}.`,
  ];
}
