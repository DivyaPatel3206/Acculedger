import Link from "next/link";
import { getCurrentActor } from "@/server/auth/session";
import { can } from "@/server/security/permissions";
import { getInsights, latePaymentRisk } from "@/server/analytics/analytics.service";
import { label as methodLabel, type Method } from "@/server/analytics/forecast";
import { METRIC_LABEL } from "@/server/analytics/queries";
import { CompareBars, MonthlyBars, RankedBars, Stat } from "@/components/charts";
import { ForecastChart } from "@/components/insights/forecast-chart";
import { DecideButtons, GenerateRecommendationsButton, RunForecastButton } from "@/components/insights/insight-actions";
import { humanize, inr, inrWords, shortDate } from "@/lib/format";
import { headline, type Trend } from "@/lib/headline";
import { FilterRow, GoldenSplit, Layer, Needs, PageHeader, type Need } from "@/components/page-layout";

const PRESETS = [["30d", "Last 30 days"], ["90d", "Last 90 days"], ["6m", "Last 6 months"], ["fy", "Financial year"], ["custom", "Custom"]] as const;
const sec = "rounded-xl border border-[var(--line)] bg-[var(--surface-0)] p-4 md:p-6";
const delta = (a: bigint, b: bigint) => (b === 0n ? "no data in the previous period" : `${a >= b ? "+" : "−"}${Math.abs(Math.round(Number(((a - b) * 1000n) / b)) / 10)}% vs previous period`);
type Ev = { label: string; value: string; href?: string; recordType?: string };
type Fp = { period: string; value: number; lower: number; upper: number };

export default async function InsightsPage({ searchParams }: { searchParams: Promise<{ preset?: string; from?: string; to?: string }> }) {
  const s = await getCurrentActor();
  const orgId = s?.actor.membership?.orgId;
  if (!s || !orgId || !can(s.actor, "reports:read", { orgId })) return <PageHeader title="Insights" sub="Your role does not include reports." />;
  const sp = await searchParams;
  const [v, risk] = await Promise.all([getInsights(s.actor, orgId, sp), can(s.actor, "receivables:read", { orgId }) ? latePaymentRisk(s.actor, orgId) : Promise.resolve(null)]);
  const canGenerate = s.actor.persona !== "AUDITOR";
  const range = { preset: v.range.preset, from: v.range.from, to: v.range.to };
  const trends: Trend[] = [
    ...(v.sales ? [{ what: "sales" as const, now: v.sales.net, before: v.sales.previousNet }] : []),
    ...(v.cash ? [{ what: "cash" as const, now: v.cash.inPaise, before: v.cash.previousInPaise }] : []),
    ...(v.purchases ? [{ what: "purchases" as const, now: v.purchases.net, before: v.purchases.previousNet }] : []),
  ];
  const line = headline(trends, inrWords);
  const high = risk?.rows.filter((r) => r.band === "HIGH") ?? [];
  const needs: Need[] = high.slice(0, 5).map((r) => ({ tone: "warn" as const, title: `${r.party ?? "A customer"} may pay ${r.number} late`, line: `${inr(r.outstandingPaise)} due ${shortDate(r.dueDate)} · ${Math.round(r.probability * 100)}% chance · ${r.reasons[0] ?? ""}`, href: r.href, action: "Open bill" }));
  const presetHref = (k: string) => `/insights?preset=${k}`;
  return (
    <div className="space-y-gr-5">
      <PageHeader kicker="Research / Financial insights" title="Insights" sub={`${v.range.label}: ${shortDate(v.range.from)} – ${shortDate(v.range.to)}`} action={{ label: "Ask the assistant", href: "/assistant" }} />
      <FilterRow label="Period" options={PRESETS.filter(([k]) => k !== "custom").map(([k, l]) => ({ label: l, href: presetHref(k), active: v.range.preset === k }))} />
      <details className="text-[0.875rem]" open={v.range.preset === "custom"}>
        <summary className="inline-flex min-h-11 cursor-pointer items-center font-medium text-[var(--brand)] sm:min-h-8">Choose dates</summary>
        <form className="mt-2 flex flex-wrap items-end gap-3" method="get">
          <input type="hidden" name="preset" value="custom" />
          <label className="text-[0.8125rem]">From<input type="date" name="from" defaultValue={v.range.from} max={v.today} className="mt-1 block" /></label>
          <label className="text-[0.8125rem]">To<input type="date" name="to" defaultValue={v.range.to} max={v.today} className="mt-1 block" /></label>
          <button className="min-h-11 bg-[var(--brand)] px-4 font-medium text-[var(--on-brand)] sm:min-h-10" type="submit">Show</button>
        </form>
      </details>

      {/* Research note: the period's headline (61.8%) beside what needs you and data quality (38.2%). */}
      <GoldenSplit sideLabel="What needs you and data quality"
        main={
          <Layer id="Where you stand">
            <p className="editorial border-t-2 border-[var(--ink)] pt-gr-3 text-[1.5rem] leading-8 sm:text-[1.75rem] sm:leading-[2.25rem]">{line ?? "There is not enough history yet to compare with the period before."}</p>
          </Layer>
        }
        side={<>
          {risk && (
            <Layer id="needs-h" title="What needs you" sub="Customers whose open bills look likely to be paid late, from how they paid before.">
              <Needs needs={needs} clearLine="No open bill looks likely to be paid late." />
            </Layer>
          )}
          {v.quality.length > 0 && (
            <section className="rule" aria-label="Data quality"><h2 className="mb-2 font-semibold">Data quality</h2>
              <ul className="space-y-1 text-sm">{v.quality.map((q) => <li key={q.code} className={q.severity === "warning" ? "text-[var(--warn-ink)]" : "text-[var(--muted)]"}>{q.severity === "warning" ? "⚠ " : "ℹ "}{q.message}</li>)}</ul>
            </section>
          )}
        </>}
      />

      <Layer id="fig-h" title="Figures and charts" sub="Each chart says above it what it shows.">
      <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {v.sales && <Stat label="Sales (billed)" value={inr(v.sales.net)} note={`Excl. GST · ${delta(v.sales.net, v.sales.previousNet)}`} />}
        {v.cash && <Stat label="Payments received" value={inr(v.cash.inPaise)} note={`${v.cash.inCount} payments · ${delta(v.cash.inPaise, v.cash.previousInPaise)}`} />}
        {v.purchases && <Stat label="Purchases (recorded)" value={inr(v.purchases.net)} note={`Excl. GST · ${delta(v.purchases.net, v.purchases.previousNet)}`} />}
        {v.cash && <Stat label="Payments made" value={inr(v.cash.outPaise)} note={`${v.cash.outCount} payments to suppliers`} />}
        {v.receivables && <Stat label="Money to collect" value={inr(v.receivables.outstandingPaise)} note={`${inr(v.receivables.overduePaise)} overdue on ${v.receivables.overdueCount} invoices (today)`} />}
        {v.payables && <Stat label="Money to pay" value={inr(v.payables.outstandingPaise)} note={`${inr(v.payables.overduePaise)} past due on ${v.payables.overdueCount} invoices (today)`} />}
        {v.gst && <Stat label="GST on your sales" value={inr(v.gst.outputPaise)} note="Collected on invoices; indicative" />}
        {v.gst && <Stat label="GST you may claim back" value={inr(v.gst.inputPaise)} note="Input tax credit; eligibility not checked" />}
      </ul>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {v.series.sales && v.series.purchases && <MonthlyBars title="Sales vs purchases" months={v.chartMonths} series={[{ name: "Net sales", values: v.series.sales }, { name: "Net purchases", values: v.series.purchases }]} caption={`${v.definitions.sales} Monthly, from posted journals.`} />}
        {v.series.sales && !v.series.purchases && <MonthlyBars title="Monthly revenue" months={v.chartMonths} series={[{ name: "Net sales", values: v.series.sales }]} caption={v.definitions.sales} />}
        {v.series.cash_collected && v.series.cash_paid && <MonthlyBars title="Cash flow" months={v.chartMonths} series={[{ name: "Received", values: v.series.cash_collected }, { name: "Paid", values: v.series.cash_paid }]} caption={v.definitions.cash} />}
        {v.series.output_gst && v.series.input_gst && <MonthlyBars title="GST trend" months={v.chartMonths} series={[{ name: "Output GST", values: v.series.output_gst }, { name: "Input GST", values: v.series.input_gst }]} caption={v.definitions.gst} />}
        {v.receivables && v.payables && <CompareBars title="Money to collect vs money to pay (today)" a={{ name: "Customers owe you", value: v.receivables.outstandingPaise }} b={{ name: "You owe suppliers", value: v.payables.outstandingPaise }} caption={`${v.definitions.receivables} ${v.definitions.payables}`} />}
        {v.products && <RankedBars title="Product performance" rows={v.products.map((p) => ({ label: p.label, value: p.value }))} caption="Taxable sales value by product in the period. Lines without a linked product are grouped by description." />}
        {v.customers && <RankedBars title="Customer performance" rows={v.customers.map((p) => ({ label: p.label, value: p.value }))} caption="Taxable value of issued sales invoices by customer." />}
        {v.suppliers && <RankedBars title="Supplier purchases" rows={v.suppliers.map((p) => ({ label: p.label, value: p.value }))} caption="Taxable value of recorded purchase invoices by supplier." />}
        {v.collection && (
          <section className={sec}><h2 className="font-medium">Payment collection</h2>
            <p className="mb-2 text-xs text-[var(--muted)]">Fully paid sales invoices issued in the period; days from issue to the settling payment.</p>
            {v.collection.sample === 0 ? <p className="text-sm text-[var(--muted)]">No fully paid invoices in this period yet.</p> : (
              <ul className="grid grid-cols-2 gap-2 text-sm">
                <li><p className="text-[var(--muted)]">Average days to collect</p><p className="text-xl font-semibold tabular-nums">{Math.round(v.collection.averageDaysToCollect ?? 0)}</p></li>
                <li><p className="text-[var(--muted)]">Paid by due date</p><p className="text-xl font-semibold tabular-nums">{v.collection.onTimeShare == null ? "—" : `${v.collection.onTimeShare}%`}</p></li>
                <li className="col-span-2 text-xs text-[var(--muted)]">Based on {v.collection.sample} invoices.{v.cash?.inByMethod.length ? ` Received by method: ${v.cash.inByMethod.map((m) => `${humanize(m.method)} ${inr(m.paise)}`).join(", ")}.` : ""}</li>
              </ul>
            )}
          </section>
        )}
      </div>

      </Layer>

      <section className="space-y-3" aria-labelledby="fc">
        <h2 id="fc" className="rule text-[1rem] font-semibold">Forecasts</h2>
        <p className="text-sm text-[var(--muted)]">Statistical estimates from complete months only (naive baseline, moving average, exponential smoothing, linear trend; the method with the lowest backtest error is used only if it beats the baseline). Not generated by AI, not a target, not a guarantee.</p>
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {(["sales", "purchases", "cash_collected"] as const).filter((m) => can(s.actor, m === "purchases" ? "purchases:read" : m === "cash_collected" ? "payments:read" : "sales:read", { orgId })).map((m) => {
            const f = v.forecasts.find((x) => x.metric === m);
            const pts = (f?.points ?? []) as Fp[], warnings = (f?.warnings ?? []) as string[], limits = (f?.limitations ?? []) as string[];
            const ev = f?.evaluations.find((e) => e.method === f.method), base = f?.evaluations.find((e) => e.isBaseline);
            return (
              <article key={m} className={sec}>
                <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2"><h3 className="font-medium">{METRIC_LABEL[m]}</h3>{canGenerate && <RunForecastButton metric={m} label={f ? "Recalculate" : "Calculate forecast"} />}</div>
                {!f ? <p className="text-sm text-[var(--muted)]">No forecast calculated yet.</p> : f.status !== "OK" ? (
                  <p className="text-sm text-[var(--warn-ink)]">A reliable forecast cannot be produced yet. {f.selectionReason}</p>
                ) : (
                  <div className="space-y-2 text-sm">
                    <ForecastChart title={`${METRIC_LABEL[m]} — next ${f.horizon} months`} history={f.history as { period: string; value: number }[]} points={pts} level={f.intervalLevel == null ? null : Number(f.intervalLevel)} />
                    <ul className="text-sm">{pts.map((p) => <li key={p.period}><b>{p.period}</b>: about {inr(p.value)} <span className="text-[var(--muted)]">(range {inr(p.lower)} – {inr(p.upper)})</span></li>)}</ul>
                    <p className="text-xs text-[var(--muted)]">Method: {methodLabel(f.method as Method)} · history {f.historyPoints} months ({f.historyStart ? shortDate(f.historyStart) : "—"} – {f.historyEnd ? shortDate(f.historyEnd) : "—"}) · {f.selectionReason}</p>
                    {ev && base && <p className="text-xs text-[var(--muted)]">Backtest on {ev.holdoutPeriods} held-out months: MAE {ev.mae == null ? "—" : inr(Math.round(ev.mae))}{ev.mape != null ? ` (MAPE ${ev.mape}%)` : ""} vs naive baseline MAE {base.mae == null ? "—" : inr(Math.round(base.mae))}.{ev.mase != null ? ` MASE ${ev.mase} (below 1 beats repeating last month).` : ""}</p>}
                    {warnings.length > 0 && <ul className="text-xs text-[var(--warn-ink)]">{warnings.map((w) => <li key={w}>⚠ {w}</li>)}</ul>}
                    <details className="text-xs text-[var(--muted)]"><summary className="cursor-pointer">Limitations</summary><ul className="list-disc pl-4">{limits.map((l) => <li key={l}>{l}</li>)}</ul></details>
                    <p className="text-xs text-[var(--muted)]">Calculated {shortDate(f.createdAt)}.</p>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      </section>

      {risk && (
        <section id="late-payment" className={`${sec} scroll-mt-24`} aria-labelledby="lp">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 id="lp" className="text-[1.125rem] font-semibold">Who may pay late</h2>
            <span className="text-xs text-[var(--muted)]">{risk.method === "logistic_regression" ? "Learned model" : "Customer history"} · {risk.trainedOn} past invoices with a known outcome{risk.lateShare != null ? ` · ${Math.round(risk.lateShare * 100)}% were late` : ""}</span>
          </div>
          <p className="mt-1 text-sm text-[var(--muted)]">{risk.selectionReason}</p>
          {risk.rows.length === 0 ? (
            <p className="mt-3 text-sm text-[var(--muted)]">No open sales invoices that are not yet due.</p>
          ) : (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full min-w-[640px] text-sm">
                <thead><tr className="border-b border-[var(--line)] text-left"><th className="py-2 pr-3">Invoice</th><th className="pr-3">Customer</th><th className="pr-3">Due</th><th className="pr-3 text-right">Outstanding</th><th className="pr-3">Risk</th><th>Why</th></tr></thead>
                <tbody className="divide-y divide-[var(--line)]">
                  {risk.rows.slice(0, 25).map((r) => (
                    <tr key={r.id}>
                      <td className="py-2 pr-3"><Link className="font-medium text-[var(--brand)]" href={r.href}>{r.number}</Link></td>
                      <td className="pr-3">{r.party}</td>
                      <td className="pr-3 text-[var(--muted)]">{shortDate(r.dueDate)}</td>
                      <td className="pr-3 text-right tabular-nums">{inr(r.outstandingPaise)}</td>
                      <td className="pr-3 whitespace-nowrap">
                        <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${r.band === "HIGH" ? "bg-[var(--warn-bg)] text-[var(--warn-ink)]" : r.band === "MEDIUM" ? "bg-[var(--surface-1)] text-[var(--ink)]" : "bg-[var(--ok-bg)] text-[var(--ok-ink)]"}`}>
                          {r.band === "HIGH" ? "▲ High" : r.band === "MEDIUM" ? "● Medium" : "▼ Low"} · {Math.round(r.probability * 100)}%
                        </span>
                      </td>
                      <td className="text-xs text-[var(--muted)]">{r.reasons.join("; ")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {risk.rows.length > 25 && <p className="mt-2 text-xs text-[var(--muted)]">Showing the 25 highest of {risk.rows.length}.</p>}
            </div>
          )}
          {risk.holdout && <p className="mt-3 text-xs text-[var(--muted)]">Checked on the {risk.holdout.n} most recent settled invoices: log-loss {risk.holdout.logLoss} (model) vs {risk.holdout.baselineLogLoss} (customer history){risk.holdout.auc != null ? `, AUC ${risk.holdout.auc}` : ""}. Lower log-loss is better.</p>}
          <ul className="mt-2 list-disc pl-4 text-xs text-[var(--muted)]">{risk.limitations.map((l) => <li key={l}>{l}</li>)}</ul>
        </section>
      )}

      <section id="recommendations" className="space-y-3" aria-labelledby="rc">
        <div className="rule flex flex-wrap items-baseline justify-between gap-2"><h2 id="rc" className="text-[1rem] font-semibold">Suggestions</h2>{canGenerate && <GenerateRecommendationsButton range={range} />}</div>
        <p className="text-sm text-[var(--muted)]">Each card separates verified facts (observation and evidence), the statistical forecast and the suggested action. Suggestions are not guarantees; nothing is done automatically — you decide.</p>
        {v.recommendations.length === 0 && <p className={`${sec} text-sm text-[var(--muted)]`}>No open recommendations. Generate them for the selected period.</p>}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {v.recommendations.map((r) => {
            const ev = r.evidence as Ev[], lim = r.limitations as string[], fc = r.forecast as { method: string; points: Fp[] } | null;
            return (
              <article key={r.id} className={sec}>
                <h3 className="font-semibold">{r.title}</h3>
                <dl className="mt-2 space-y-2 text-sm">
                  <div><dt className="text-xs font-medium uppercase text-[var(--muted)]">1 · Observation (recorded data)</dt><dd>{r.observation}</dd></div>
                  <div><dt className="text-xs font-medium uppercase text-[var(--muted)]">2 · Evidence</dt><dd><ul className="list-disc pl-4">{ev.map((e, i) => <li key={i}>{e.href ? <Link className="font-medium text-[var(--brand)] underline-offset-2 hover:underline" href={e.href}>{e.label}</Link> : e.label}: <span className="tabular-nums">{e.value}</span></li>)}</ul></dd></div>
                  <div><dt className="text-xs font-medium uppercase text-[var(--muted)]">3 · Forecast (statistical)</dt><dd>{fc?.points?.length ? `${methodLabel(fc.method as Method)}: ${fc.points.map((p) => `${p.period} about ${inr(p.value)} (${inr(p.lower)} – ${inr(p.upper)})`).join("; ")}` : "Not applicable or not enough data."}</dd></div>
                  <div><dt className="text-xs font-medium uppercase text-[var(--muted)]">4 · Suggested action ({r.recommendationSource === "LLM" ? "reworded by the local model" : "rule-based"})</dt><dd>{r.recommendation}</dd></div>
                  <div><dt className="text-xs font-medium uppercase text-[var(--muted)]">5 · Limitations</dt><dd><ul className="list-disc pl-4 text-[var(--muted)]">{lim.map((l) => <li key={l}>{l}</li>)}</ul></dd></div>
                </dl>
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--line)] pt-2 text-xs text-[var(--muted)]">
                  <span>Requires your decision · period {r.periodStart ? shortDate(r.periodStart) : "—"} – {r.periodEnd ? shortDate(r.periodEnd) : "—"}</span>
                  {canGenerate && <DecideButtons id={r.id} />}
                </div>
              </article>
            );
          })}
        </div>
      </section>
      <p className="text-xs text-[var(--muted)]">All figures are reproducible server-side queries (query version {v.queryVersion}). Cancelled, void and draft invoices, reversed and bounced payments are excluded. Inventory is not tracked.</p>
    </div>
  );
}
