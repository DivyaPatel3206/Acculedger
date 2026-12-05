import "server-only";
import type { Prisma } from "@prisma/client";
import { getEnv } from "@/lib/env";
import { inr } from "@/lib/format";
import { withTenant, type TenantContext, type Tx } from "@/server/db/tenant";
import { NotFoundDbError, RuleError } from "@/server/db/pg-errors";
import { assertCan, can, type Actor } from "@/server/security/permissions";
import { ctxFor } from "@/server/services/business-profile.service";
import { localDate } from "@/server/reminders/plan";
import { getLlm } from "@/server/llm";
import { significantNumbers } from "@/server/rag/validate";
import { logUsage } from "@/server/rag/usage";
import { completeMonths, dataQuality, monthsBetween, previousRange, resolveRange, type DateRange } from "./periods";
import { forecast as runMethod, type ForecastResult } from "./forecast";
import { recommend, type Rec } from "./recommend";
import { scoreOpenInvoices } from "./late-payment";
import * as q from "./queries";

const json = (v: unknown) => JSON.parse(JSON.stringify(v, (_, x) => (typeof x === "bigint" ? Number(x) : x))) as Prisma.InputJsonValue;
const today = () => localDate(new Date(), getEnv().APP_TIMEZONE);
const tz = () => getEnv().APP_TIMEZONE;

export type ForecastMetric = "sales" | "purchases" | "cash_collected";
const FORECAST_NEEDS: Record<ForecastMetric, "sales:read" | "purchases:read" | "payments:read"> = { sales: "sales:read", purchases: "purchases:read", cash_collected: "payments:read" };
export const FORECAST_METRICS = Object.keys(FORECAST_NEEDS) as ForecastMetric[];
const HISTORY_MONTHS = 24;

/** Forecast input: complete months only, starting at the first month with activity (a new business is not "zero"). */
export async function forecastHistory(tx: Tx, orgId: string, metric: ForecastMetric, asOf: string) {
  const { months } = completeMonths(asOf, HISTORY_MONTHS);
  const vals = await q.monthlySeries(tx, orgId, metric, months, tz());
  const first = vals.findIndex((v) => v !== 0n);
  return first < 0 ? [] : months.slice(first).map((period, i) => ({ period, value: Number(vals[first + i]) }));
}

/** Insights page data. Each section is included only if the actor may read it. */
export async function getInsights(actor: Actor, orgId: string, input: { preset?: string; from?: string; to?: string } = {}) {
  assertCan(actor, "reports:read", { orgId });
  const may = (a: Parameters<typeof can>[1]) => can(actor, a, { orgId });
  const t = today(), range = resolveRange(input.preset, t, { from: input.from, to: input.to }), prev = previousRange(range);
  const months = monthsBetween(range.from, range.to);
  const chartMonths = months.length >= 3 ? months : monthsBetween(completeMonths(t, 5).from, range.to);
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const [cur, before, stats] = await Promise.all([q.ledgerPeriod(tx, orgId, range.from, range.to), q.ledgerPeriod(tx, orgId, prev.from, prev.to), q.invoiceStats(tx, orgId, range.from, range.to)]);
    const cash = may("payments:read") ? await q.cashFlow(tx, orgId, range.from, range.to, tz()) : null;
    const cashPrev = may("payments:read") ? await q.cashFlow(tx, orgId, prev.from, prev.to, tz()) : null;
    const sales = may("sales:read") ? { net: cur.pl.netSalesPaise, gross: cur.pl.grossSalesPaise, creditNotes: cur.pl.salesCreditNotesPaise, previousNet: before.pl.netSalesPaise } : null;
    const purchases = may("purchases:read") ? { net: cur.pl.netPurchasesPaise, previousNet: before.pl.netPurchasesPaise } : null;
    const receivables = may("receivables:read") ? await q.openTotals(tx, orgId, "SALES", t) : null;
    const payables = may("payables:read") ? await q.openTotals(tx, orgId, "PURCHASE", t) : null;
    const gst = may("gst:read") ? { outputPaise: cur.outputGstPaise, inputPaise: cur.inputGstPaise, heads: cur.gst } : null;
    const series: Partial<Record<q.MonthlyMetric, bigint[]>> = {};
    if (sales) series.sales = await q.monthlySeries(tx, orgId, "sales", chartMonths, tz());
    if (purchases) series.purchases = await q.monthlySeries(tx, orgId, "purchases", chartMonths, tz());
    if (cash) { series.cash_collected = await q.monthlySeries(tx, orgId, "cash_collected", chartMonths, tz()); series.cash_paid = await q.monthlySeries(tx, orgId, "cash_paid", chartMonths, tz()); }
    if (gst) { series.output_gst = await q.monthlySeries(tx, orgId, "output_gst", chartMonths, tz()); series.input_gst = await q.monthlySeries(tx, orgId, "input_gst", chartMonths, tz()); }
    const products = sales && may("products:read") ? await q.topProducts(tx, orgId, "SALES", range.from, range.to) : null;
    const customers = sales && may("parties:read") ? await q.topParties(tx, orgId, "SALES", range.from, range.to) : null;
    const suppliers = purchases && may("parties:read") ? await q.topParties(tx, orgId, "PURCHASE", range.from, range.to) : null;
    const collection = sales && cash ? await q.collectionSpeed(tx, orgId, range.from, range.to, tz()) : null;
    const quality = dataQuality({
      salesInvoices: stats.sales, purchaseInvoices: stats.purchases, payments: (cash?.inCount ?? 0) + (cash?.outCount ?? 0), monthsWithActivity: stats.monthsWithActivity,
      monthsInRange: months.length, unlinkedItems: stats.unlinkedItems, reviewRequired: stats.reviewRequired, unreconciledPayments: stats.unreconciledPayments, draftInvoices: stats.drafts, inventoryTracked: false,
    });
    if (stats.voided > 0) quality.push({ code: "VOIDED", severity: "info", message: `${stats.voided} cancelled or void invoices in this period are excluded from all figures.` });
    const forecasts = await latestForecasts(tx, orgId, FORECAST_METRICS.filter((m) => may(FORECAST_NEEDS[m])));
    const recommendations = await tx.recommendation.findMany({ where: { orgId, status: "OPEN" }, orderBy: { createdAt: "desc" }, take: 12 });
    return {
      range, previous: prev, today: t, queryVersion: q.QUERY_VERSION, sales, purchases, cash: cash && { ...cash, previousInPaise: cashPrev!.inPaise },
      receivables, payables, gst, chartMonths, series, products, customers, suppliers, collection, quality, stats, forecasts, recommendations,
      definitions: DEFINITIONS,
    };
  });
}
export const DEFINITIONS = {
  sales: "Taxable value of issued sales invoices net of credit notes, from posted journals. Excludes GST, drafts, and cancelled/void invoices.",
  purchases: "Taxable value of recorded purchase invoices net of credit notes, from posted journals.",
  cash: "Payments actually received or made (captured online payments, recorded cash/UPI/bank receipts, cleared cheques), excluding reversed and bounced payments.",
  receivables: "Amount customers still owe on issued sales invoices (total − credit notes − payments). Overdue = past the due date.",
  payables: "Amount still owed to suppliers on recorded purchase invoices.",
  gst: "Output GST charged on sales and input GST on purchases (potential ITC, eligibility not validated). Indicative, not a return.",
};

async function latestForecasts(tx: Tx, orgId: string, metrics: ForecastMetric[]) {
  const out: NonNullable<Awaited<ReturnType<typeof tx.forecast.findFirst>>>[] = [];
  for (const m of metrics) {
    const f = await tx.forecast.findFirst({ where: { orgId, metric: m }, orderBy: { createdAt: "desc" }, include: { evaluations: true } });
    if (f) out.push(f);
  }
  return out;
}

/** Computes and stores a forecast (with backtest evaluations). The numbers come only from forecast.ts. */
export async function runForecast(actor: Actor, orgId: string, metric: ForecastMetric, horizon = 3) {
  assertCan(actor, "reports:read", { orgId });
  assertCan(actor, FORECAST_NEEDS[metric], { orgId });
  if (actor.persona === "AUDITOR") throw new RuleError("Auditors can view but not generate forecasts.", "42501");
  return runForecastIn(ctxFor(actor, orgId), actor.userId, orgId, metric, horizon);
}
/** Day 9: the forecast itself; the daily job calls it weekly as the system user. */
export async function runForecastIn(ctx: TenantContext, userId: string, orgId: string, metric: ForecastMetric, horizon = 3) {
  const t = today();
  return withTenant(ctx, async (tx) => {
    const history = await forecastHistory(tx, orgId, metric, t);
    const r = runMethod(history, horizon);
    return saveForecast(tx, orgId, userId, metric, r);
  });
}
export async function saveForecast(tx: Tx, orgId: string, userId: string, metric: string, r: ForecastResult) {
  return tx.forecast.create({
    data: {
      orgId, metric, method: r.method ?? "none", baselineMethod: r.baselineMethod, selectionReason: r.selectionReason, horizon: r.horizon,
      historyStart: r.history[0] ? new Date(`${r.history[0].period}-01T00:00:00Z`) : null,
      historyEnd: r.history.length ? new Date(`${r.history[r.history.length - 1].period}-01T00:00:00Z`) : null,
      historyPoints: r.history.length, history: json(r.history), points: json(r.points), intervalLevel: r.intervalLevel,
      warnings: json(r.warnings), limitations: json(r.limitations), status: r.status, queryVersion: q.QUERY_VERSION, createdBy: userId,
      evaluations: { create: r.evaluations.map((e) => ({ orgId, method: e.method, isBaseline: e.isBaseline, holdoutPeriods: e.holdoutPeriods, mae: e.mae, rmse: e.rmse, mape: e.mape, mase: e.mase })) },
    },
    include: { evaluations: true },
  });
}

/** Builds rule-based recommendations from verified figures and stores new ones (idempotent per period). */
export async function generateRecommendations(actor: Actor, orgId: string, input: { preset?: string; from?: string; to?: string } = {}, opts: { phrase?: boolean } = {}) {
  assertCan(actor, "reports:read", { orgId });
  if (actor.persona === "AUDITOR") throw new RuleError("Auditors can view but not generate recommendations.", "42501");
  const recs = await withTenant(ctxFor(actor, orgId), (tx) => buildRecommendations(tx, actor, orgId, resolveRange(input.preset, today(), input)));
  const phrased = opts.phrase === false ? recs.map((r) => ({ ...r, source: "RULE" as const, model: null })) : await phraseAll(actor, orgId, recs);
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    let created = 0, updated = 0;
    const period = resolveRange(input.preset, today(), input);
    for (const r of phrased) {
      const existing = await tx.recommendation.findUnique({ where: { orgId_fingerprint: { orgId, fingerprint: r.fingerprint } }, select: { id: true, status: true } });
      const data = {
        kind: r.kind, title: r.title, observation: r.observation, evidence: json(r.evidence), forecast: r.forecast ? json(r.forecast) : undefined,
        recommendation: r.recommendation, recommendationSource: r.source, limitations: json(r.limitations), model: r.model,
      };
      if (!existing) { await tx.recommendation.create({ data: { orgId, ...data, fingerprint: r.fingerprint, periodStart: new Date(`${period.from}T00:00:00Z`), periodEnd: new Date(`${period.to}T00:00:00Z`) } }); created++; }
      else if (existing.status === "OPEN") { await tx.recommendation.update({ where: { id: existing.id }, data }); updated++; }
    }
    return { created, updated, total: phrased.length };
  });
}
export async function buildRecommendations(tx: Tx, actor: Actor, orgId: string, range: DateRange): Promise<Rec[]> {
  const may = (a: Parameters<typeof can>[1]) => can(actor, a, { orgId });
  const t = today(), prev = previousRange(range);
  const [cur, before] = await Promise.all([q.ledgerPeriod(tx, orgId, range.from, range.to), q.ledgerPeriod(tx, orgId, prev.from, prev.to)]);
  const top = async (kind: "SALES" | "PURCHASE") => (await q.openInvoices(tx, orgId, kind, t, { overdueOnly: true, limit: 3 })).map((o) => ({ id: o.id, label: `${o.number} · ${o.party}`, paise: o.outstandingPaise, daysOverdue: o.daysOverdue }));
  const rec = may("receivables:read") ? { ...(await q.openTotals(tx, orgId, "SALES", t)), topOverdue: await top("SALES") } : null;
  const pay = may("payables:read") ? { ...(await q.openTotals(tx, orgId, "PURCHASE", t)), topOverdue: await top("PURCHASE") } : null;
  const prodNow = may("sales:read") && may("products:read") ? await q.topProducts(tx, orgId, "SALES", range.from, range.to, 20) : null;
  const prodPrev = prodNow ? await q.topProducts(tx, orgId, "SALES", prev.from, prev.to, 50) : null;
  const stats = await q.invoiceStats(tx, orgId, range.from, range.to);
  const history = may("sales:read") ? await forecastHistory(tx, orgId, "sales", t) : [];
  return recommend({
    period: range, inr,
    sales: may("sales:read") ? { netPaise: cur.pl.netSalesPaise, previousNetPaise: before.pl.netSalesPaise, invoiceCount: stats.sales } : null,
    receivables: rec && { outstandingPaise: rec.outstandingPaise, overduePaise: rec.overduePaise, overdueCount: rec.overdueCount, topOverdue: rec.topOverdue },
    payables: pay && { outstandingPaise: pay.outstandingPaise, overduePaise: pay.overduePaise, overdueCount: pay.overdueCount, topOverdue: pay.topOverdue },
    customers: may("sales:read") && may("parties:read") ? await q.topParties(tx, orgId, "SALES", range.from, range.to) : null,
    products: prodNow && prodPrev ? [...prodPrev].filter((p) => p.value > 0n).map((p) => ({ key: p.key, label: p.label, previous: p.value, current: prodNow.find((x) => x.key === p.key)?.value ?? 0n })) : null,
    collection: may("payments:read") && may("sales:read") ? await q.collectionSpeed(tx, orgId, range.from, range.to, tz()) : null,
    taxReviewCount: may("gst:read") ? stats.reviewRequired : null,
    bouncedCheques: may("payments:read") ? await q.bouncedCheques(tx, orgId, range.from, range.to) : null,
    salesForecast: history.length ? runMethod(history, 3) : null,
  });
}

/**
 * Optional: the configured model rewrites only the suggested-action sentence in plainer words. The rewrite is
 * rejected (rule text kept) if it adds any number, promises an outcome, or claims an action.
 */
async function phraseAll(actor: Actor, orgId: string, recs: Rec[]) {
  const { generator } = getLlm();
  const out: (Rec & { source: "RULE" | "LLM"; model: string | null })[] = [];
  for (const r of recs) {
    if (!generator) { out.push({ ...r, source: "RULE", model: null }); continue; }
    const t0 = Date.now();
    try {
      const { text, usage } = await generator.complete([
        { role: "system", content: "Rewrite the suggested action for a small Indian business owner in one or two plain sentences. Do not add numbers, facts, promises or guarantees. Keep that the owner decides. Reply with the sentence only." },
        { role: "user", content: `Observation (fact): ${r.observation}\nSuggested action: ${r.recommendation}` },
      ], { maxTokens: 120, temperature: 0.2 });
      const t = text.trim().replace(/^["']|["']$/g, "");
      const allowed = new Set(significantNumbers(r.observation + " " + r.recommendation));
      const ok = t.length > 10 && t.length < 400 && significantNumbers(t).every((n) => allowed.has(n)) && !/guarantee|assured|will (increase|grow|save|double)|risk-free|i have|i've/i.test(t);
      await withTenant(ctxFor(actor, orgId), (tx) => logUsage(tx, { orgId, userId: actor.userId, kind: "GENERATION", purpose: "RECOMMENDATION", provider: generator.provider, model: generator.model, usage, latencyMs: Date.now() - t0, status: ok ? "OK" : "INVALID_RESPONSE" }));
      out.push(ok ? { ...r, recommendation: t, source: "LLM", model: `${generator.provider}:${generator.model}` } : { ...r, source: "RULE", model: null });
    } catch (e) {
      await withTenant(ctxFor(actor, orgId), (tx) => logUsage(tx, { orgId, userId: actor.userId, kind: "GENERATION", purpose: "RECOMMENDATION", provider: generator.provider, model: generator.model, usage: null, latencyMs: Date.now() - t0, status: "ERROR", error: e }));
      out.push({ ...r, source: "RULE", model: null });
    }
  }
  return out;
}

/** A human records a decision about a recommendation. Nothing else changes: acting on it is up to them. */
export async function decideRecommendation(actor: Actor, orgId: string, id: string, decision: "ACKNOWLEDGED" | "DISMISSED") {
  assertCan(actor, "reports:read", { orgId });
  if (actor.persona === "AUDITOR") throw new RuleError("Auditors cannot change recommendations.", "42501");
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const r = await tx.recommendation.findFirst({ where: { id, orgId }, select: { id: true, status: true } });
    if (!r) throw new NotFoundDbError();
    if (r.status !== "OPEN") throw new RuleError("This recommendation was already decided.", "23514");
    return tx.recommendation.update({ where: { id }, data: { status: decision, decidedBy: actor.userId, decidedAt: new Date() } });
  });
}

/**
 * Late-payment risk for open, not-yet-due sales invoices of this organization, learned from its own history
 * (see late-payment.ts). Read-only; nothing is stored and no customer is labelled anywhere else.
 */
export async function latePaymentRisk(actor: Actor, orgId: string) {
  assertCan(actor, "receivables:read", { orgId });
  const t = today();
  const history = await withTenant(ctxFor(actor, orgId), (tx) => q.salesPaymentHistory(tx, orgId, t, tz()));
  const model = scoreOpenInvoices(history, t);
  const byId = new Map<string, (typeof history)[number]>(history.map((h) => [h.id, h]));
  const rows = model.scored
    .map((s) => {
      const h = byId.get(s.id)!;
      return { ...s, number: h.number, party: h.party, dueDate: h.dueDate!, outstandingPaise: h.outstandingPaise, href: `/passport/${h.id}` };
    })
    .sort((a, b) => b.probability - a.probability || a.dueDate.localeCompare(b.dueDate));
  const counts = { HIGH: 0, MEDIUM: 0, LOW: 0 };
  for (const r of rows) counts[r.band]++;
  const { scored: _s, ...meta } = model;
  return { today: t, ...meta, counts, rows };
}
