import "server-only";
import { inr, shortDate } from "@/lib/format";
import type { Tx } from "@/server/db/tenant";
import { can, type Action, type Actor } from "@/server/security/permissions";
import { recordAudit } from "@/server/services/audit.service";
import * as q from "@/server/analytics/queries";
import { completeMonths, previousRange } from "@/server/analytics/periods";
import { forecast as runForecast, label as methodLabel } from "@/server/analytics/forecast";
import { forecastHistory, buildRecommendations } from "@/server/analytics/analytics.service";
import type { Fact, RecordRef } from "./context";
import type { ToolCall, ToolName } from "./intent";
import { mask } from "./text";

/**
 * Read-only tools the assistant may run. They are chosen by deterministic intent detection from the user's
 * question (never by the model or by document text), each checks the actor's permissions itself, runs a fixed
 * parameterised query (no SQL from the model), and returns a Fact whose figures are exact database values.
 * No tool writes business data; the only writes are access-audit rows for sensitive tools.
 */
export type ToolCtx = { actor: Actor; orgId: string; today: string; tz: string };
type ToolOut = Omit<Fact, "id" | "tool">;
type Tool = { needs: Action[]; sensitive: boolean; run: (tx: Tx, c: ToolCtx, p: ToolCall["params"]) => Promise<ToolOut | null> };
export type ToolResult = { tool: ToolName; status: "OK" | "EMPTY" | "FORBIDDEN" | "ERROR"; fact: Fact | null; records: number };

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 80) : null);
const date = (v: unknown, fallback: string) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : fallback);
const pct = (a: bigint, b: bigint) => (b === 0n ? null : Math.round(Number(((a - b) * 1000n) / b)) / 10);
const change = (a: bigint, b: bigint, what: string) => { const p = pct(a, b); return p == null ? `no ${what} in the previous period to compare` : `${p >= 0 ? "up" : "down"} ${Math.abs(p)}% vs ${inr(b)} in the previous period of the same length`; };
const ref = (type: RecordRef["type"], id: string, label: string, href?: string): RecordRef => ({ type, id, label, href });
const period = (from: string, to: string) => `${shortDate(from)} – ${shortDate(to)}`;

const TOOLS: Record<ToolName, Tool> = {
  invoice_lookup: {
    needs: [], sensitive: true,
    async run(tx, c, p) {
      const number = str(p.number);
      if (!number) return null;
      const rows = await tx.invoice.findMany({
        where: { orgId: c.orgId, number: { equals: number, mode: "insensitive" } }, take: 5,
        select: { id: true, kind: true, number: true, status: true, issueDate: true, dueDate: true, buyerName: true, sellerName: true, totalPaise: true, paidPaise: true, creditedPaise: true, taxPaise: true, taxReviewRequired: true },
      });
      const allowed = rows.filter((r) => can(c.actor, r.kind === "SALES" ? "sales:read" : "purchases:read", { orgId: c.orgId }));
      if (!allowed.length) return rows.length ? { label: `Invoice ${number}`, text: "An invoice with this number exists but you do not have permission to view it.", numbers: [], records: [] } : null;
      return {
        label: `Invoice ${number}`,
        text: allowed.map((r) => {
          const open = r.totalPaise - r.paidPaise - r.creditedPaise;
          const late = r.dueDate && open > 0n && r.dueDate.toISOString().slice(0, 10) < c.today ? `, overdue since ${shortDate(r.dueDate)}` : "";
          return `${r.kind === "SALES" ? "Sales" : "Purchase"} invoice ${r.number} ${r.kind === "SALES" ? "to" : "from"} ${(r.kind === "SALES" ? r.buyerName : r.sellerName) ?? "unknown party"}, issued ${shortDate(r.issueDate)}${r.dueDate ? `, due ${shortDate(r.dueDate)}` : ""}; status ${r.status.toLowerCase().replace("_", " ")}${late}. Total ${inr(r.totalPaise)} (GST ${inr(r.taxPaise)}), paid ${inr(r.paidPaise)}, credit notes ${inr(r.creditedPaise)}, outstanding ${inr(open > 0n ? open : 0n)}.${r.taxReviewRequired ? " Flagged for tax review." : ""}`;
        }).join("\n"),
        numbers: [], records: allowed.map((r) => ref("invoice", r.id, r.number, `/${r.kind === "SALES" ? "sales" : "purchases"}?invoice=${r.id}`)),
      };
    },
  },
  payment_status: {
    needs: ["payments:read"], sensitive: false,
    async run(tx, c, p) {
      const number = str(p.number);
      if (!number) return null;
      const inv = await tx.invoice.findMany({ where: { orgId: c.orgId, number: { equals: number, mode: "insensitive" } }, select: { id: true, kind: true, number: true }, take: 5 });
      const ok = inv.filter((r) => can(c.actor, r.kind === "SALES" ? "sales:read" : "purchases:read", { orgId: c.orgId }));
      if (!ok.length) return null;
      const pays = await tx.payment.findMany({ where: { orgId: c.orgId, invoiceId: { in: ok.map((i) => i.id) } }, orderBy: { createdAt: "asc" }, select: { id: true, invoiceId: true, amountPaise: true, method: true, status: true, receivedAt: true, reversedAt: true, reversalReason: true } });
      const lines = pays.map((x) => `${inr(x.amountPaise)} by ${x.method.toLowerCase().replace("_", " ")}: ${x.status.toLowerCase().replace("_", " ")}${x.receivedAt ? ` on ${shortDate(x.receivedAt)}` : ""}${x.reversedAt ? ` (reversed${x.reversalReason ? `: ${x.reversalReason.slice(0, 80)}` : ""})` : ""}`);
      return { label: `Payments for invoice ${number}`, text: lines.length ? lines.join("; ") + "." : "No payments recorded for this invoice.", numbers: [], records: [...ok.map((r) => ref("invoice", r.id, r.number, `/${r.kind === "SALES" ? "sales" : "purchases"}?invoice=${r.id}`)), ...pays.map((x) => ref("payment", x.id, `${inr(x.amountPaise)} ${x.method}`, "/payments"))] };
    },
  },
  sales_summary: {
    needs: ["sales:read"], sensitive: false,
    async run(tx, c, p) {
      const from = date(p.from, c.today), to = date(p.to, c.today), prev = previousRange({ from, to, preset: "custom", label: "" });
      const [l, lp, st] = await Promise.all([q.ledgerPeriod(tx, c.orgId, from, to), q.ledgerPeriod(tx, c.orgId, prev.from, prev.to), q.invoiceStats(tx, c.orgId, from, to)]);
      const cash = can(c.actor, "payments:read", { orgId: c.orgId }) ? await q.cashFlow(tx, c.orgId, from, to, c.tz) : null;
      return {
        label: `Sales ${period(from, to)}`,
        text: `Net sales (taxable value, invoiced) ${inr(l.pl.netSalesPaise)} from ${st.sales} issued sales invoices: gross ${inr(l.pl.grossSalesPaise)} less credit notes ${inr(l.pl.salesCreditNotesPaise)}; ${change(l.pl.netSalesPaise, lp.pl.netSalesPaise, "sales")}.`
          + (cash ? ` Payments actually received in the same period: ${inr(cash.inPaise)} (${cash.inCount} payments) — invoiced sales are not the same as cash collected.` : "")
          + (st.voided ? ` ${st.voided} cancelled/void invoices are excluded.` : "") + (st.drafts ? ` ${st.drafts} drafts are not counted.` : ""),
        numbers: [], records: [ref("report", "sales", "Sales register", `/sales?from=${from}&to=${to}`)],
      };
    },
  },
  purchase_summary: {
    needs: ["purchases:read"], sensitive: false,
    async run(tx, c, p) {
      const from = date(p.from, c.today), to = date(p.to, c.today);
      const [l, st] = await Promise.all([q.ledgerPeriod(tx, c.orgId, from, to), q.invoiceStats(tx, c.orgId, from, to)]);
      const cash = can(c.actor, "payments:read", { orgId: c.orgId }) ? await q.cashFlow(tx, c.orgId, from, to, c.tz) : null;
      const top = can(c.actor, "parties:read", { orgId: c.orgId }) ? await q.topParties(tx, c.orgId, "PURCHASE", from, to, 3) : [];
      return {
        label: `Purchases ${period(from, to)}`,
        text: `Net purchases (taxable value, recorded) ${inr(l.pl.netPurchasesPaise)} from ${st.purchases} purchase invoices (credit notes ${inr(l.pl.purchaseCreditNotesPaise)}).`
          + (cash ? ` Payments made to suppliers in the period: ${inr(cash.outPaise)} (${cash.outCount}).` : "")
          + (top.length ? ` Largest suppliers: ${top.map((t) => `${t.label} ${inr(t.value)}`).join("; ")}.` : ""),
        numbers: [], records: [ref("report", "purchases", "Purchase register", `/purchases?from=${from}&to=${to}`), ...top.filter((t) => t.href).map((t) => ref("party", t.key, t.label, t.href))],
      };
    },
  },
  overdue_invoices: {
    needs: ["receivables:read", "sales:read"], sensitive: true,
    async run(tx, c) {
      const [tot, rows] = await Promise.all([q.openTotals(tx, c.orgId, "SALES", c.today), q.openInvoices(tx, c.orgId, "SALES", c.today, { overdueOnly: true, limit: 10 })]);
      if (!tot.overdueCount) return { label: "Overdue sales invoices", text: `No sales invoices are overdue as of ${shortDate(c.today)}. Total outstanding (not yet due): ${inr(tot.outstandingPaise)}.`, numbers: [], records: [] };
      return {
        label: "Overdue sales invoices",
        text: `${tot.overdueCount} sales invoices are overdue as of ${shortDate(c.today)}, totalling ${inr(tot.overduePaise)} (of ${inr(tot.outstandingPaise)} outstanding). Oldest first: ` + rows.map((r) => `${r.number} (${r.party}) ${inr(r.outstandingPaise)}, ${r.daysOverdue} days overdue`).join("; ") + (tot.overdueCount > rows.length ? `; and ${tot.overdueCount - rows.length} more.` : "."),
        numbers: [], records: rows.map((r) => ref("invoice", r.id, r.number, r.href)),
      };
    },
  },
  outstanding_customers: {
    needs: ["receivables:read", "parties:read"], sensitive: true,
    async run(tx, c) {
      const rows = await q.openInvoices(tx, c.orgId, "SALES", c.today, { limit: 500 });
      const by = new Map<string, { paise: bigint; overdue: bigint; n: number }>();
      for (const r of rows) { const g = by.get(r.party) ?? { paise: 0n, overdue: 0n, n: 0 }; g.paise += r.outstandingPaise; g.n++; if (r.daysOverdue > 0) g.overdue += r.outstandingPaise; by.set(r.party, g); }
      const top = [...by.entries()].sort((a, b) => (b[1].paise > a[1].paise ? 1 : -1)).slice(0, 10);
      if (!top.length) return { label: "Customers with outstanding payments", text: "No customer has an outstanding balance on issued invoices.", numbers: [], records: [] };
      return { label: "Customers with outstanding payments", text: top.map(([name, g]) => `${name}: ${inr(g.paise)} on ${g.n} invoices${g.overdue > 0n ? ` (${inr(g.overdue)} overdue)` : ""}`).join("; ") + (by.size > top.length ? `; ${by.size - top.length} more customers.` : "."), numbers: [], records: [ref("report", "receivables", "Receivables", "/sales")] };
    },
  },
  supplier_payables: {
    needs: ["payables:read", "parties:read"], sensitive: true,
    async run(tx, c) {
      const [tot, rows] = await Promise.all([q.openTotals(tx, c.orgId, "PURCHASE", c.today), q.openInvoices(tx, c.orgId, "PURCHASE", c.today, { limit: 500 })]);
      const late = rows.filter((r) => r.daysOverdue > 0).slice(0, 10);
      return {
        label: "Supplier payables",
        text: `Outstanding to suppliers: ${inr(tot.outstandingPaise)} on ${tot.count} purchase invoices; past due: ${inr(tot.overduePaise)} on ${tot.overdueCount}.` + (late.length ? ` Past-due invoices (oldest first): ${late.map((r) => `${r.number} (${r.party}) ${inr(r.outstandingPaise)}, ${r.daysOverdue} days`).join("; ")}.` : " None are past due.") + " This shows payments your business owes, not supplier delivery delays.",
        numbers: [], records: late.map((r) => ref("invoice", r.id, r.number, r.href)),
      };
    },
  },
  top_products: {
    needs: ["sales:read", "products:read"], sensitive: false,
    async run(tx, c, p) {
      const from = date(p.from, c.today), to = date(p.to, c.today);
      const rows = await q.topProducts(tx, c.orgId, "SALES", from, to, 8);
      if (!rows.length) return { label: `Top products ${period(from, to)}`, text: "No product sales recorded in this period.", numbers: [], records: [] };
      return { label: `Top products ${period(from, to)}`, text: "By taxable sales value: " + rows.map((r, i) => `${i + 1}. ${r.label} ${inr(r.value)} (${r.count} invoices)`).join("; ") + ".", numbers: [], records: rows.filter((r) => r.href).map((r) => ref("product", r.key, r.label, r.href)) };
    },
  },
  customer_trends: {
    needs: ["sales:read", "parties:read"], sensitive: false,
    async run(tx, c, p) {
      const from = date(p.from, c.today), to = date(p.to, c.today), prev = previousRange({ from, to, preset: "custom", label: "" });
      const [now, before] = await Promise.all([q.topParties(tx, c.orgId, "SALES", from, to, 8), q.topParties(tx, c.orgId, "SALES", prev.from, prev.to, 50)]);
      if (!now.length) return { label: `Customers ${period(from, to)}`, text: "No sales to customers recorded in this period.", numbers: [], records: [] };
      return { label: `Top customers ${period(from, to)}`, text: now.map((r) => { const b = before.find((x) => x.key === r.key); return `${r.label} ${inr(r.value)} (${r.count} invoices${b ? `; previous period ${inr(b.value)}` : "; none in the previous period"})`; }).join("; ") + ".", numbers: [], records: now.filter((r) => r.href).map((r) => ref("party", r.key, r.label, r.href)) };
    },
  },
  supplier_transactions: {
    needs: ["purchases:read", "parties:read"], sensitive: true,
    async run(tx, c, p) {
      const name = str(p.name);
      if (!name) return null;
      const from = date(p.from, completeMonths(c.today, 12).from), to = date(p.to, c.today);
      const inv = await tx.invoice.findMany({
        where: { orgId: c.orgId, kind: "PURCHASE", status: { in: [...q.LIVE] }, issueDate: { gte: new Date(`${from}T00:00:00Z`), lte: new Date(`${to}T00:00:00Z`) }, OR: [{ sellerName: { contains: name, mode: "insensitive" } }, { supplier: { name: { contains: name, mode: "insensitive" } } }] },
        orderBy: { issueDate: "desc" }, take: 15, select: { id: true, number: true, issueDate: true, totalPaise: true, paidPaise: true, creditedPaise: true, status: true, sellerName: true, supplier: { select: { name: true } } },
      });
      if (!inv.length) return { label: `Transactions with ${name}`, text: `No recorded purchase invoices from a supplier matching "${name}" between ${shortDate(from)} and ${shortDate(to)}.`, numbers: [], records: [] };
      const total = inv.reduce((s, r) => s + r.totalPaise, 0n);
      return { label: `Transactions with ${inv[0].supplier?.name ?? inv[0].sellerName ?? name}`, text: `${inv.length} purchase invoices${inv.length === 15 ? " (latest 15 shown)" : ""}, total ${inr(total)}: ` + inv.map((r) => `${r.number} on ${shortDate(r.issueDate)} ${inr(r.totalPaise)} (${r.status.toLowerCase().replace("_", " ")}, outstanding ${inr(r.totalPaise - r.paidPaise - r.creditedPaise)})`).join("; ") + ".", numbers: [], records: inv.map((r) => ref("invoice", r.id, r.number, `/purchases?invoice=${r.id}`)) };
    },
  },
  audit_alerts: {
    needs: ["reports:read"], sensitive: true,
    async run(tx, c, p) {
      const number = str(p.number);
      const inv = number ? await tx.invoice.findMany({ where: { orgId: c.orgId, number: { equals: number, mode: "insensitive" } }, select: { id: true, kind: true, number: true, taxReviewRequired: true, taxReviewNotes: true }, take: 3 }) : [];
      const visibleInv = inv.filter((r) => can(c.actor, r.kind === "SALES" ? "sales:read" : "purchases:read", { orgId: c.orgId }));
      const alerts = await tx.riskAlert.findMany({ where: { orgId: c.orgId, status: "OPEN", ...(visibleInv.length ? { entityId: { in: visibleInv.map((i) => i.id) } } : {}) }, orderBy: { createdAt: "desc" }, take: 10, select: { id: true, kind: true, severity: true, title: true, detail: true, createdAt: true } });
      const cases = can(c.actor, "disputes:read", { orgId: c.orgId }) ? await tx.discrepancyCase.findMany({ where: { OR: [{ sellerOrgId: c.orgId }, { buyerOrgId: c.orgId }], status: { in: ["OPEN", "AWAITING_BUYER"] } }, take: 10, select: { id: true, category: true, reason: true, status: true, createdAt: true } }) : [];
      const review = visibleInv.filter((i) => i.taxReviewRequired).map((i) => {
        const notes = Array.isArray(i.taxReviewNotes) ? (i.taxReviewNotes as unknown[]).map((n) => (typeof n === "string" ? n : (n as { message?: string })?.message ?? "")).filter(Boolean).slice(0, 3).join("; ") : "";
        return `Invoice ${i.number} is flagged for tax review${notes ? `: ${notes}` : ""}.`;
      });
      const lines = [...review, ...alerts.map((a) => `${a.severity} alert "${a.title}" (${shortDate(a.createdAt)}): ${a.detail.slice(0, 240)}`), ...(number ? [] : cases.map((k) => `Open dispute (${k.category.toLowerCase().replace("_", " ")}, ${k.status.toLowerCase().replace("_", " ")}): ${k.reason.slice(0, 160)}`))];
      if (!lines.length) return { label: number ? `Flags for invoice ${number}` : "Open alerts and disputes", text: number && !visibleInv.length ? `No invoice ${number} that you can view was found.` : "No open alerts, tax-review flags or disputes were found.", numbers: [], records: [] };
      return { label: number ? `Flags for invoice ${number}` : "Open alerts and disputes", text: lines.join("\n"), numbers: [], records: [...visibleInv.map((i) => ref("invoice", i.id, i.number, `/${i.kind === "SALES" ? "sales" : "purchases"}?invoice=${i.id}`)), ...alerts.map((a) => ref("alert", a.id, a.title, "/audit-intelligence")), ...cases.map((k) => ref("dispute", k.id, k.category, `/disputes/${k.id}`))] };
    },
  },
  gst_summary: {
    needs: ["gst:read"], sensitive: false,
    async run(tx, c, p) {
      const from = date(p.from, c.today), to = date(p.to, c.today);
      const [l, st] = await Promise.all([q.ledgerPeriod(tx, c.orgId, from, to), q.invoiceStats(tx, c.orgId, from, to)]);
      const o = l.gst.output, i = l.gst.input;
      return {
        label: `GST ${period(from, to)}`,
        text: `Output GST on sales ${inr(l.outputGstPaise)} (CGST ${inr(o.cgstPaise)}, SGST ${inr(o.sgstPaise)}, IGST ${inr(o.igstPaise)}). Input GST on purchases ${inr(l.inputGstPaise)} (CGST ${inr(i.cgstPaise)}, SGST ${inr(i.sgstPaise)}, IGST ${inr(i.igstPaise)}) — potential ITC; eligibility is not validated.`
          + (st.reviewRequired ? ` ${st.reviewRequired} invoices are flagged for tax review.` : "") + " Indicative figures from recorded invoices, not a GST return; have them reviewed before filing.",
        numbers: [], records: [ref("report", "gst", "GST report", "/gst-reports")],
      };
    },
  },
  sales_trend: {
    needs: ["sales:read"], sensitive: false,
    async run(tx, c, p) {
      const n = Math.max(3, Math.min(24, Number(p.months) || 12));
      const { months } = completeMonths(c.today, n - 1);
      const all = [...months, c.today.slice(0, 7)];
      const vals = await q.monthlySeries(tx, c.orgId, "sales", all, c.tz);
      const first = vals.findIndex((v) => v !== 0n);
      if (first < 0) return { label: "Monthly sales", text: "No sales recorded in the last months.", numbers: [], records: [] };
      const shown = all.slice(first).map((m, i) => `${m}${m === c.today.slice(0, 7) ? " (month to date)" : ""}: ${inr(vals[first + i])}`);
      const lastFull = vals.length >= 3 ? vals[vals.length - 2] : null, beforeFull = vals.length >= 3 ? vals[vals.length - 3] : null;
      return { label: "Monthly net sales", text: shown.join("; ") + "." + (lastFull != null && beforeFull != null ? ` Last complete month ${change(lastFull, beforeFull, "sales")}`.replace("previous period of the same length", "month before") + "." : ""), numbers: [], records: [ref("report", "insights", "Insights", "/insights")] };
    },
  },
  forecast: {
    needs: ["reports:read"], sensitive: false,
    async run(tx, c, p) {
      const metric = p.metric === "purchases" ? "purchases" : p.metric === "cash_collected" ? "cash_collected" : "sales";
      if (!can(c.actor, metric === "purchases" ? "purchases:read" : metric === "cash_collected" ? "payments:read" : "sales:read", { orgId: c.orgId })) return null;
      const h = Math.max(1, Math.min(6, Number(p.horizon) || 3));
      const r = runForecast(await forecastHistory(tx, c.orgId, metric, c.today), h);
      const name = q.METRIC_LABEL[metric];
      if (r.status !== "OK") return { label: `Forecast: ${name}`, text: `A forecast is not available: ${r.selectionReason}`, numbers: [], records: [] };
      const ev = r.evaluations.find((e) => e.method === r.method)!;
      return {
        label: `Forecast: ${name} (statistical estimate)`,
        text: `Method: ${methodLabel(r.method)} on ${r.history.length} complete months (${r.history[0].period} to ${r.history[r.history.length - 1].period}). ${r.selectionReason} `
          + r.points.map((x) => `${x.period}: about ${inr(x.value)} (${r.intervalLevel * 100}% range ${inr(x.lower)} to ${inr(x.upper)})`).join("; ") + `.`
          + (ev.mape != null ? ` Backtest mean absolute percentage error ${ev.mape}%.` : "") + (r.warnings.length ? ` Warnings: ${r.warnings.join(" ")}` : "") + " This is an estimate, not a guarantee.",
        numbers: [], records: [ref("forecast", metric, `Forecast ${metric}`, "/insights")],
      };
    },
  },
  recommendations: {
    needs: ["reports:read"], sensitive: false,
    async run(tx, c, p) {
      const stored = await tx.recommendation.findMany({ where: { orgId: c.orgId, status: "OPEN" }, orderBy: { createdAt: "desc" }, take: 5, select: { id: true, title: true, observation: true, recommendation: true } });
      // At least the last three complete months, so short questions ("this month") still have a comparison base.
      const min = completeMonths(c.today, 3).from, asked = date(p.from, min);
      const recs = stored.length ? stored.map((s) => ({ title: s.title, observation: s.observation, recommendation: s.recommendation }))
        : (await buildRecommendations(tx, c.actor, c.orgId, { from: asked < min ? asked : min, to: date(p.to, c.today), preset: "custom", label: "" })).slice(0, 5);
      if (!recs.length) return { label: "Recommendations", text: "No rule-based recommendation applies to the recorded data right now (no significant overdue balances, concentration, declines or review flags were found).", numbers: [], records: [] };
      return { label: "Rule-based recommendations (require your decision)", text: recs.map((r, i) => `${i + 1}. ${r.title}. Observation: ${r.observation} Suggested: ${r.recommendation}`).join("\n"), numbers: [], records: stored.map((s) => ref("recommendation", s.id, s.title, "/insights#recommendations")) };
    },
  },
};

/** Runs the planned tools. Each authorizes independently; a failed or forbidden tool never blocks the others. */
export async function runTools(tx: Tx, c: ToolCtx, calls: readonly ToolCall[]): Promise<ToolResult[]> {
  const out: ToolResult[] = [];
  for (const call of calls) {
    const t = TOOLS[call.tool];
    if (!t || !t.needs.every((a) => can(c.actor, a, { orgId: c.orgId }))) { out.push({ tool: call.tool, status: "FORBIDDEN", fact: null, records: 0 }); continue; }
    // A savepoint keeps a failing query from aborting the request's transaction (and the other tools).
    await tx.$executeRawUnsafe("SAVEPOINT assistant_tool");
    try {
      const r = await t.run(tx, c, call.params);
      await tx.$executeRawUnsafe("RELEASE SAVEPOINT assistant_tool");
      if (t.sensitive) await recordAudit(tx, { orgId: c.orgId, actor: c.actor, action: "assistant.tool_access", entityType: "assistant_tool", after: { tool: call.tool, params: call.params, records: r?.records.length ?? 0 } });
      if (!r) { out.push({ tool: call.tool, status: "EMPTY", fact: null, records: 0 }); continue; }
      out.push({ tool: call.tool, status: "OK", records: r.records.length, fact: { ...r, id: "", tool: call.tool, text: mask(r.text).text, label: mask(r.label).text } });
    } catch (e) {
      await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT assistant_tool");
      console.warn("assistant tool failed", { tool: call.tool, error: (e as Error).name });
      out.push({ tool: call.tool, status: "ERROR", fact: null, records: 0 });
    }
  }
  return out;
}
export const toolNeeds = (t: ToolName) => TOOLS[t].needs;
