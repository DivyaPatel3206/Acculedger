import Link from "next/link";
import { Suspense, cache } from "react";
import { ArrowRight } from "lucide-react";
import { getCurrentActor } from "@/server/auth/session";
import { can } from "@/server/security/permissions";
import { attentionSummary, homeSummary, mainDashboard } from "@/server/dashboards/dashboard.service";
import { latePaymentRisk } from "@/server/analytics/analytics.service";
import { listJournals } from "@/server/accounting/ledger.service";
import { localDate } from "@/server/reminders/plan";
import { getEnv } from "@/lib/env";
import { CompareBars, MonthlyBars, Stat } from "@/components/charts";
import { HeroTrend } from "@/components/dashboard/hero-trend";
import { Bar, PanelSkeleton } from "@/components/skeleton";
import { AttentionItem, SummaryCard } from "@/components/ui/card";
import { AllClear } from "@/components/states";
import { DoneForYou } from "@/components/dashboard/done-for-you";
import { doneForYou } from "@/server/dashboards/done-for-you.service";
import { doneLines } from "@/lib/done-for-you";
import { getLocale, getT } from "@/i18n/server";
import { homeMoments } from "@/server/dashboards/moments.service";
import { allClearShareText } from "@/lib/moments";
import { AllClearMoment, StartChecklist } from "@/components/dashboard/moments";
import type { Actor } from "@/server/security/permissions";
import { humanize, inr, inrWhole, inrWords, shortDate } from "@/lib/format";

// Per-request memo: the numbers, the trend and the figures share one dashboard query.
const dashboard = cache((actor: Actor, orgId: string) => mainDashboard(actor, orgId));
const today = () => localDate(new Date(), getEnv().APP_TIMEZONE);
const home = cache((actor: Actor, orgId: string) => homeSummary(actor, orgId, today()));

/**
 * Home (design spec): every page answers, in order, "Where do I stand?" (three numbers), "What needs me?" (at most
 * three cards, or "Nothing needs you today"), then the details. Sections stream behind their own skeletons.
 * Every figure from the previous dashboard is still here, under "All figures".
 */
export default async function HomePage({ searchParams }: { searchParams: Promise<{ welcome?: string }> }) {
  const s = await getCurrentActor();
  const orgId = s?.actor.membership?.orgId;
  if (!s || !orgId) return <p>Sign in with a business account to see your home page.</p>;
  if (!can(s.actor, "reports:read", { orgId }))
    return (
      <div className="space-y-2">
        <h1 className="text-[1.625rem] font-semibold leading-8 tracking-[-0.015em]">Home</h1>
        <p className="text-[var(--ink-2)]">Your role does not include the business figures. Your work is on <Link className="font-medium text-[var(--brand)] underline-offset-2 hover:underline" href="/sales">Sales</Link> and <Link className="font-medium text-[var(--brand)] underline-offset-2 hover:underline" href="/ocr-upload">Bills</Link>.</p>
      </div>
    );
  const a = s.actor;
  const [t, sp] = await Promise.all([getT(), searchParams]);
  const raw = (s.user.name ?? "").trim().split(/\s+/)[0] || null;
  const first = raw && raw !== "New" ? raw : null;
  const dateLine = new Intl.DateTimeFormat("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: getEnv().APP_TIMEZONE }).format(new Date());
  return (
    <div className="space-y-gr-5">
      <header className="border-b border-[var(--line)] pb-gr-4">
        <p className="kicker">{t("home.kicker")} / {dateLine}</p>
        <h1 className="editorial mt-gr-2 text-[2.125rem] leading-[2.5rem] sm:text-[2.625rem] sm:leading-[2.875rem]">{t(`home.${greeting()}`)}{first ? `, ${first}` : ""}</h1>
        {sp.welcome === "1" && <p className="al-rise mt-2 border-l-2 border-[var(--brand)] bg-[var(--brand-soft)] px-3 py-2 text-[0.9375rem]">{t("home.welcome")}</p>}
        <Suspense fallback={<Bar className="mt-2 h-4 w-80 max-w-full" />}><Fact actor={a} orgId={orgId} /></Suspense>
      </header>

      {/* Golden split: the financial position and its charts take 61.8%; what needs you, GST and automation sit in
          the 38.2% editorial margin. One column on phones, position first. */}
      <div className="gr-split">
        <div className="min-w-0 space-y-gr-5">
          <section aria-label="Where you stand">
            <Suspense fallback={<div className="grid grid-cols-1 gap-4 md:grid-cols-3"><PanelSkeleton rows={2} /><PanelSkeleton rows={2} /><PanelSkeleton rows={2} /></div>}>
              <Numbers actor={a} orgId={orgId} />
            </Suspense>
          </section>
          <Suspense fallback={<PanelSkeleton rows={6} />}><Trend actor={a} orgId={orgId} /></Suspense>
          <Suspense fallback={null}><Moments actor={a} orgId={orgId} /></Suspense>
          <Suspense fallback={<PanelSkeleton rows={6} />}><Details actor={a} orgId={orgId} /></Suspense>
        </div>
        <aside aria-label={t("home.margin")} className="gr-margin min-w-0 space-y-gr-5">
          <section aria-labelledby="needs-h">
            <h2 id="needs-h" className="rule mb-gr-3 text-[1rem] font-semibold leading-6">{t("home.needsTitle")}</h2>
            <Suspense fallback={<PanelSkeleton rows={3} />}><Needs actor={a} orgId={orgId} /></Suspense>
          </section>
          <Suspense fallback={<PanelSkeleton rows={3} />}><Gst actor={a} orgId={orgId} /></Suspense>
          <Suspense fallback={<PanelSkeleton rows={3} />}><Done actor={a} orgId={orgId} /></Suspense>
        </aside>
      </div>
    </div>
  );
}

function greeting() {
  const h = Number(new Intl.DateTimeFormat("en-IN", { hour: "numeric", hourCycle: "h23", timeZone: getEnv().APP_TIMEZONE }).format(new Date()));
  return h < 12 ? "morning" : h < 17 ? "afternoon" : "evening";
}

/** The day's one fact, number first (design spec voice). */
async function Fact({ actor, orgId }: { actor: Actor; orgId: string }) {
  const [h, d, t] = await Promise.all([home(actor, orgId), dashboard(actor, orgId), getT()]);
  if (d.empty) return <p className="mt-gr-2 max-w-[61.8ch] text-[1rem] text-[var(--ink-2)]">{t("home.factEmpty")}</p>;
  const line = h.inWeekPaise != null && h.inWeekPaise > 0n ? t("home.factWeek", { amount: inrWords(h.inWeekPaise) }) : h.inWeekPaise != null ? t("home.factNone") : t("home.factDefault");
  return <p className="mt-gr-2 max-w-[61.8ch] text-[1rem] text-[var(--ink-2)]">{line}</p>;
}

async function Numbers({ actor, orgId }: { actor: Actor; orgId: string }) {
  const [d, h, att, t] = await Promise.all([dashboard(actor, orgId), home(actor, orgId), attentionSummary(actor, orgId, today()), getT()]);
  const od = att.overdue;
  return (
    <div className="grid grid-cols-1 border-b border-t-2 border-b-[var(--line)] border-t-[var(--ink)] bg-[var(--surface-0)] md:grid-cols-3">
      <SummaryCard label={t("home.cash")} value={inrWhole(d.balances.bankPaise)} context={t("home.cashCtx")} href="/payments/bank-statement" linkLabel={t("home.cashLink")} />
      <SummaryCard
        label={t("home.collect")} value={inrWhole(d.balances.receivablesPaise)}
        context={od ? (od.count ? t("home.collectOverdue", { amount: inrWords(od.amountPaise), count: od.count }) : t("home.collectNone")) : t("home.collectCtx")}
        href="/sales" linkLabel={t("home.collectLink")}
      />
      <SummaryCard
        label={t("home.pay")} value={inrWhole(d.balances.payablesPaise)}
        context={h.payDueSoon ? (h.payDueSoon.count ? t("home.payDue", { amount: inrWords(h.payDueSoon.amountPaise) }) : t("home.payNone")) : t("home.payCtx")}
        href="/purchases" linkLabel={t("home.payLink")}
      />
    </div>
  );
}

type Need = { tone: "warn" | "danger"; rank: number; title: string; line: string; href: string; action: string };

/** At most three things, most urgent first; the rest behind "See more" (design spec). */
async function Needs({ actor, orgId }: { actor: Actor; orgId: string }) {
  const [att, h, risk] = await Promise.all([
    attentionSummary(actor, orgId, today()),
    home(actor, orgId),
    can(actor, "receivables:read", { orgId }) ? latePaymentRisk(actor, orgId) : Promise.resolve(null),
  ]);
  const t = await getT();
  const needs: Need[] = [];
  if (att.overdue?.count) needs.push({ tone: "danger", rank: 1, title: t("home.need.overdue", { amount: inrWords(att.overdue.amountPaise) }), line: t("home.need.overdueLine", { count: att.overdue.count }), href: "/payments", action: t("home.need.overdueAction") });
  if (att.disputes) needs.push({ tone: "danger", rank: 2, title: t("home.need.disputes", { count: att.disputes }), line: t("home.need.disputesLine"), href: "/sales#shared", action: t("home.need.disputesAction") });
  if (h.toCheck) needs.push({ tone: "warn", rank: 3, title: t("home.need.check", { count: h.toCheck }), line: t("home.need.checkLine"), href: "/ocr-upload", action: t("home.need.checkAction") });
  if (h.bankToMatch) needs.push({ tone: "warn", rank: 4, title: t("home.need.match", { count: h.bankToMatch }), line: t("home.need.matchLine"), href: "/payments/bank-statement", action: t("home.need.matchAction") });
  if (att.review) needs.push({ tone: "warn", rank: 5, title: t("home.need.gst", { count: att.review }), line: t("home.need.gstLine"), href: "/gst-reports", action: t("home.need.gstAction") });
  const high = risk?.rows.filter((r) => r.band === "HIGH").length ?? 0;
  if (high) needs.push({ tone: "warn", rank: 6, title: t("home.need.late", { count: high }), line: t("home.need.lateLine"), href: "/insights#late-payment", action: t("home.need.lateAction") });
  if (att.alerts) needs.push({ tone: "warn", rank: 7, title: t("home.need.look", { count: att.alerts }), line: t("home.need.lookLine"), href: "/audit-intelligence", action: t("home.need.lookAction") });
  needs.sort((x, y) => x.rank - y.rank);
  if (!needs.length) return <AllClear title={t("home.clearTitle")} line={t("home.clearLine")} />;
  const [shown, rest] = [needs.slice(0, 3), needs.slice(3)];
  return (
    <div className="space-y-3">
      <ul className="border-t border-[var(--line)]">{shown.map((n) => <AttentionItem key={n.title} {...n} />)}</ul>
      {rest.length > 0 && (
        <details>
          <summary className="inline-flex min-h-11 cursor-pointer items-center text-[0.875rem] font-medium">{t("home.seeMore", { count: rest.length })}</summary>
          <ul className="mt-3 border-t border-[var(--line)]">{rest.map((n) => <AttentionItem key={n.title} {...n} />)}</ul>
        </details>
      )}
    </div>
  );
}

/** GST for the month being filed: last month's indicative net tax, due by the 20th (monthly filers). */
function gstDue(): { month: string; due: string } {
  const t = today(), [y, m] = t.split("-").map(Number);
  const prev = new Date(Date.UTC(y, m - 2, 1)), due = new Date(Date.UTC(y, m - 1, 20));
  return { month: prev.toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" }), due: shortDate(due) };
}

async function Moments({ actor, orgId }: { actor: Actor; orgId: string }) {
  const [m, t, locale] = await Promise.all([homeMoments(actor, orgId, today()), getT(), getLocale()]);
  // Month names in the person's language (Intl knows Hindi and Gujarati months).
  const monthName = m.clear ? new Intl.DateTimeFormat(`${locale}-IN`, { month: "long", timeZone: "UTC" }).format(new Date(`${m.clear.month}-01T00:00:00Z`)) : "";
  if (!m.checklist && !m.clear) return null;
  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
      {m.clear && <AllClearMoment title={t("home.monthClear", { month: monthName })} line={t("home.monthClearLine", { count: m.clear.lines })} share={allClearShareText(m.clear)} shareLabel={t("home.shareAccountant")} />}
      {m.checklist && <StartChecklist title={t("home.checklistTitle")} items={m.checklist.map((i) => ({ ...i, label: t(`home.checklist.${i.key}`) }))} doneLabel={t("home.done")} />}
    </div>
  );
}

async function Done({ actor, orgId }: { actor: Actor; orgId: string }) {
  const ev = await doneForYou(actor, orgId);
  if (ev === null) return null;
  return <DoneForYou lines={doneLines(ev)} automationHref={can(actor, "business_profile:write", { orgId }) ? "/admin#auto" : null} />;
}

async function Trend({ actor, orgId }: { actor: Actor; orgId: string }) {
  const d = await dashboard(actor, orgId);
  return (
    <HeroTrend
      months={d.window.months} line={d.cash.monthlyIn.map(String)} bars={d.monthly.netSales.map(String)} initialRange={6}
      lineName="Cash in" barName="Sales" title="Money in, by month"
      caption="Cash in is payments recorded as received. Sales are bills you sent, before GST and after credit notes; a sale is not cash until it is paid."
    />
  );
}

async function Gst({ actor, orgId }: { actor: Actor; orgId: string }) {
  const d = await dashboard(actor, orgId), g = gstDue();
  return (
    <section aria-labelledby="gst-h" className="rule">
      <h2 id="gst-h" className="text-[1rem] font-semibold leading-6">GST</h2>
      <p className="text-[0.8125rem] text-[var(--muted)]">For {g.month} · monthly filers pay by {g.due}</p>
      <p className="kicker mt-gr-3">Tax you owe after credit, estimate</p>
      <p className="figure mt-gr-1 text-[2rem] font-medium leading-10">{inrWhole(d.gst.setOff.netPayablePaise)}</p>
      <p className="mt-1 text-[0.8125rem] text-[var(--muted)]">An estimate from your books over the last 12 months, not a return.</p>
      <div className="mt-gr-3 flex flex-wrap gap-x-gr-4">
        <Link href="/gst-reports/returns" className="inline-flex min-h-11 items-center gap-1 text-[0.875rem] font-medium text-[var(--brand)] sm:min-h-10">See the return drafts <ArrowRight size={14} aria-hidden /></Link>
        <Link href="/calendar?view=agenda" className="inline-flex min-h-11 items-center gap-1 text-[0.875rem] font-medium text-[var(--brand)] sm:min-h-10">Dates in the calendar <ArrowRight size={14} aria-hidden /></Link>
      </div>
    </section>
  );
}

async function Details({ actor, orgId }: { actor: Actor; orgId: string }) {
  const d = await dashboard(actor, orgId);
  const m = d.window.months;
  return (
    <div className="space-y-8">
      <details className="group border-y border-[var(--line)]">
        <summary className="flex min-h-14 cursor-pointer items-center justify-between px-1 font-medium">
          All figures for the last 12 months
          <span className="text-[0.8125rem] font-normal text-[var(--muted)]">{shortDate(d.window.from)} – {shortDate(d.window.to)}</span>
        </summary>
        <div className="space-y-8 border-t border-[var(--line)] py-gr-4">
          <p className="text-[0.8125rem] text-[var(--muted)]">From your books (accrual basis). Amounts exclude GST unless labelled.</p>
          <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Stat label="Sales after credit notes" value={inr(d.pl.netSalesPaise)} note={`Gross ${inr(d.pl.grossSalesPaise)} less credit notes ${inr(d.pl.salesCreditNotesPaise)}`} />
            <Stat label="Purchases after credit notes" value={inr(d.pl.netPurchasesPaise)} note="Counted when recorded (no stock valuation)" />
            <Stat label="Profit or loss" value={inr(d.pl.profitPaise)} note="Sales minus purchases; no other expenses recorded yet" />
            <Stat label="Recorded cash, net" value={inr(d.cash.inPaise - d.cash.outPaise)} note={`In ${inr(d.cash.inPaise)} · out ${inr(d.cash.outPaise)}`} />
            <Stat label="Money to collect" value={inrWhole(d.balances.receivablesPaise)} note="Owed to you, incl. GST (receivables)" />
            <Stat label="Money to pay" value={inrWhole(d.balances.payablesPaise)} note="You owe, incl. GST (payables)" />
            <Stat label="Tax on sales (12 months)" value={inr(d.gst.outputTotalPaise)} note="Output GST, after credit notes" />
            <Stat label="Tax you owe after credit" value={inr(d.gst.setOff.netPayablePaise)} note="Estimate; not validated, not a return" />
          </ul>
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            <MonthlyBars title="Sales and purchases" months={m} series={[{ name: "Sales", values: d.monthly.netSales }, { name: "Purchases", values: d.monthly.netPurchases }]} caption="Per month, before GST, after credit notes." />
            <MonthlyBars title="Tax on sales and tax you can claim" months={m} series={[{ name: "Tax on sales", values: d.monthly.outputGst }, { name: "Tax you can claim", values: d.monthly.inputGst }]} caption="CGST + SGST/UTGST + IGST per month. Whether the credit can be claimed is not checked here." />
            <MonthlyBars title="Money in and out" months={m} series={[{ name: "In", values: d.cash.monthlyIn }, { name: "Out", values: d.cash.monthlyOut }]} caption="Payments recorded in AccuLedger, and their reversals." />
            <CompareBars title="To collect and to pay" a={{ name: "To collect", value: d.balances.receivablesPaise }} b={{ name: "To pay", value: d.balances.payablesPaise }} caption="Open balances today, including GST." />
          </div>
          {can(actor, "ledger:read", { orgId }) && <Journals actor={actor} orgId={orgId} />}
        </div>
      </details>
    </div>
  );
}

async function Journals({ actor, orgId }: { actor: Actor; orgId: string }) {
  const journals = await listJournals(actor, orgId, { take: 8 });
  return (
    <section aria-labelledby="led-h">
      <div className="mb-2 flex items-baseline justify-between">
        <h3 id="led-h" className="font-semibold">Latest book entries</h3>
        <Link className="text-[0.875rem] font-medium text-[var(--brand)]" href="/ledger">Full ledger</Link>
      </div>
      <div className="overflow-x-auto border-t-2 border-[var(--ink)]">
        <table className="w-full min-w-[560px] text-[0.875rem]">
          <thead className="bg-[var(--surface-1)]">
            <tr className="text-left"><th className="px-4 py-3">What happened</th><th className="px-3 py-3">Date</th><th className="px-3 py-3">Bill</th><th className="num px-4 py-3">Amount</th></tr>
          </thead>
          <tbody className="divide-y divide-[var(--line)]">
            {journals.length === 0 && <tr><td colSpan={4} className="px-4 py-6 text-[var(--muted)]">No entries yet.</td></tr>}
            {journals.map((j) => (
              <tr key={j.id} className="h-12">
                <td className="px-4 capitalize">{humanize(j.eventType)}</td>
                <td className="px-3 text-[var(--ink-2)]">{shortDate(j.entryDate)}</td>
                <td className="px-3">{j.invoice ? <span className="pill">{j.invoice.number}</span> : <span className="text-[var(--muted)]">—</span>}</td>
                <td className="num px-4">{inr(j.lines.reduce((x, l) => x + l.debitPaise, 0n))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
