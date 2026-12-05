/**
 * Rule-based recommendations. Pure. Every recommendation is built from verified figures (the Observation and
 * Evidence) and, where relevant, a statistical forecast. The suggested action is rule text; an optional LLM may
 * rephrase it later but can never add numbers. Nothing here promises an outcome, and every item needs a human
 * decision (requiresApproval) — the system never acts on a recommendation by itself.
 */
import type { ForecastResult } from "./forecast";

export type Evidence = { label: string; value: string; metric?: string; href?: string; recordType?: string; recordId?: string };
export type Rec = {
  kind: string; title: string; observation: string; evidence: Evidence[]; forecast: { metric: string; method: string; points: { period: string; value: number; lower: number; upper: number }[] } | null;
  recommendation: string; limitations: string[]; fingerprint: string; severity: "high" | "medium" | "low";
};
export type RecInput = {
  period: { from: string; to: string };
  inr: (paise: bigint | number) => string;
  sales: { netPaise: bigint; previousNetPaise: bigint; invoiceCount: number } | null;
  receivables: { outstandingPaise: bigint; overduePaise: bigint; overdueCount: number; topOverdue: { id: string; label: string; paise: bigint; daysOverdue: number }[] } | null;
  payables: { outstandingPaise: bigint; overduePaise: bigint; overdueCount: number; topOverdue: { id: string; label: string; paise: bigint; daysOverdue: number }[] } | null;
  customers: { key: string; label: string; value: bigint }[] | null;
  products: { key: string; label: string; current: bigint; previous: bigint }[] | null;
  collection: { averageDaysToCollect: number | null; sample: number } | null;
  taxReviewCount: number | null;
  bouncedCheques: number | null;
  salesForecast: ForecastResult | null;
};
const LIMIT_BASE = "Based only on records in AccuLedger for this period; it cannot see orders, contracts, market conditions or unrecorded transactions.";
const pctOf = (a: bigint, b: bigint) => (b === 0n ? 0 : Number((a * 10000n) / b) / 100);

export function recommend(i: RecInput): Rec[] {
  const out: Rec[] = [];
  const per = `${i.period.from}..${i.period.to}`;
  const r = i.receivables;
  if (r && r.outstandingPaise > 0n && r.overduePaise > 0n) {
    const share = pctOf(r.overduePaise, r.outstandingPaise);
    if (share >= 20 || r.overdueCount >= 5) out.push({
      kind: "COLLECTIONS", severity: share >= 40 ? "high" : "medium", fingerprint: `COLLECTIONS:${per}`,
      title: "Overdue receivables need follow-up",
      observation: `${r.overdueCount} sales invoices are overdue, totalling ${i.inr(r.overduePaise)} (${share}% of ${i.inr(r.outstandingPaise)} outstanding).`,
      evidence: [
        { label: "Overdue receivables", value: i.inr(r.overduePaise), metric: "receivables.overdue", href: "/sales" },
        ...r.topOverdue.slice(0, 3).map((t) => ({ label: `${t.label} (${t.daysOverdue} days overdue)`, value: i.inr(t.paise), recordType: "invoice", recordId: t.id, href: `/passport/${t.id}` })),
      ],
      forecast: null,
      recommendation: "Review the oldest overdue invoices first and contact those customers; consider enabling automatic reminders. Decide on any credit-limit or payment-term change yourself.",
      limitations: [LIMIT_BASE, "Overdue status uses the due date on each invoice; disputed amounts are included until resolved."],
    });
  }
  const p = i.payables;
  if (p && p.overduePaise > 0n) out.push({
    kind: "PAYABLES", severity: p.overdueCount >= 3 ? "medium" : "low", fingerprint: `PAYABLES:${per}`,
    title: "Supplier invoices are past due",
    observation: `${p.overdueCount} purchase invoices are past due, totalling ${i.inr(p.overduePaise)}.`,
    evidence: [{ label: "Overdue payables", value: i.inr(p.overduePaise), metric: "payables.overdue", href: "/purchases" }, ...p.topOverdue.slice(0, 3).map((t) => ({ label: `${t.label} (${t.daysOverdue} days)`, value: i.inr(t.paise), recordType: "invoice", recordId: t.id, href: `/purchases?invoice=${t.id}` }))],
    forecast: null,
    recommendation: "Check whether these are disputed or awaiting goods; otherwise plan payment dates with the suppliers. Payments are made by you from the Payables page, not by the assistant.",
    limitations: [LIMIT_BASE, "Bank balances are not known, so affordability is not assessed."],
  });
  const c = i.customers;
  if (c && c.length >= 2) {
    const total = c.reduce((s, x) => s + x.value, 0n), top = c[0];
    const share = pctOf(top.value, total);
    if (total > 0n && share >= 40) out.push({
      kind: "CONCENTRATION", severity: share >= 60 ? "high" : "medium", fingerprint: `CONCENTRATION:${top.key}:${per}`,
      title: "Sales depend heavily on one customer",
      observation: `${top.label} accounts for ${share}% of sales (${i.inr(top.value)} of ${i.inr(total)}) in this period.`,
      evidence: c.slice(0, 3).map((x) => ({ label: x.label, value: i.inr(x.value), metric: "sales.by_customer" })),
      forecast: null,
      recommendation: "Consider whether this concentration is a risk for your business and whether to broaden your customer base. This is a judgement for you; no change is made automatically.",
      limitations: [LIMIT_BASE, "Share is computed over the top customers listed for the period (taxable value)."],
    });
  }
  for (const prod of (i.products ?? []).filter((x) => x.previous > 0n && x.current < x.previous).slice(0, 5)) {
    const drop = pctOf(prod.previous - prod.current, prod.previous);
    if (drop < 30 || prod.previous < 100_000n) continue; // ignore tiny bases (< ₹1,000)
    out.push({
      kind: "PRODUCT_DECLINE", severity: drop >= 60 ? "medium" : "low", fingerprint: `PRODUCT_DECLINE:${prod.key}:${per}`,
      title: `Sales of ${prod.label} fell`,
      observation: `${prod.label} sales fell ${drop}% compared with the previous period (${i.inr(prod.current)} vs ${i.inr(prod.previous)}).`,
      evidence: [{ label: "This period", value: i.inr(prod.current), metric: "sales.by_product" }, { label: "Previous period", value: i.inr(prod.previous), metric: "sales.by_product" }],
      forecast: null,
      recommendation: "Look into the cause (pricing, availability, customer demand) before deciding on stock, pricing or promotion changes.",
      limitations: [LIMIT_BASE, "Inventory is not tracked, so stock-outs cannot be ruled out."],
    });
    if (out.filter((x) => x.kind === "PRODUCT_DECLINE").length >= 2) break;
  }
  const col = i.collection;
  if (col && col.averageDaysToCollect != null && col.sample >= 5 && col.averageDaysToCollect > 45) out.push({
    kind: "COLLECTION_SPEED", severity: "medium", fingerprint: `COLLECTION_SPEED:${per}`,
    title: "Customers take long to pay",
    observation: `Paid sales invoices took on average ${Math.round(col.averageDaysToCollect)} days from issue to payment (${col.sample} invoices).`,
    evidence: [{ label: "Average days to collect", value: `${Math.round(col.averageDaysToCollect)} days`, metric: "payments.days_to_collect" }],
    forecast: null,
    recommendation: "Review your payment terms and reminder timing; offering online payment links may help. Any change in terms is your decision.",
    limitations: [LIMIT_BASE, "Only fully paid invoices with a recorded payment date are included."],
  });
  if (i.taxReviewCount && i.taxReviewCount > 0) out.push({
    kind: "TAX_REVIEW", severity: "medium", fingerprint: `TAX_REVIEW:${per}`,
    title: "Invoices need a GST review",
    observation: `${i.taxReviewCount} invoices are flagged for tax review.`,
    evidence: [{ label: "Flagged invoices", value: String(i.taxReviewCount), metric: "gst.review_required", href: "/gst-reports" }],
    forecast: null,
    recommendation: "Have the flagged invoices checked by your accountant or a GST practitioner before filing. AccuLedger does not file returns.",
    limitations: ["GST figures in AccuLedger are indicative and need qualified review."],
  });
  if (i.bouncedCheques && i.bouncedCheques > 0) out.push({
    kind: "BOUNCED_CHEQUES", severity: "medium", fingerprint: `BOUNCED_CHEQUES:${per}`,
    title: "Cheques bounced in this period",
    observation: `${i.bouncedCheques} received cheques were marked as bounced.`,
    evidence: [{ label: "Bounced cheques", value: String(i.bouncedCheques), metric: "payments.bounced", href: "/payments" }],
    forecast: null,
    recommendation: "Follow up with the customers concerned and consider asking for electronic payment in future.",
    limitations: [LIMIT_BASE],
  });
  const s = i.sales, f = i.salesForecast;
  if (s && s.previousNetPaise > 0n && s.netPaise < s.previousNetPaise) {
    const drop = pctOf(s.previousNetPaise - s.netPaise, s.previousNetPaise);
    if (drop >= 15) out.push({
      kind: "SALES_DECLINE", severity: drop >= 35 ? "high" : "medium", fingerprint: `SALES_DECLINE:${per}`,
      title: "Sales are lower than the previous period",
      observation: `Net sales were ${i.inr(s.netPaise)}, ${drop}% lower than ${i.inr(s.previousNetPaise)} in the previous period of the same length.`,
      evidence: [{ label: "Net sales (this period)", value: i.inr(s.netPaise), metric: "sales.net", href: "/sales" }, { label: "Net sales (previous period)", value: i.inr(s.previousNetPaise), metric: "sales.net" }],
      forecast: f?.status === "OK" ? { metric: "sales", method: f.method, points: f.points } : null,
      recommendation: "Compare which customers and products changed (see the rankings) before deciding on any pricing, marketing or purchasing change.",
      limitations: [LIMIT_BASE, ...(f?.status === "OK" ? ["The forecast is a statistical estimate with the range shown; it is not a target or a promise."] : [])],
    });
  }
  const sev = { high: 0, medium: 1, low: 2 };
  return out.sort((a, b) => sev[a.severity] - sev[b.severity]);
}
