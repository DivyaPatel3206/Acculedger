import { getCurrentActor } from "@/server/auth/session";
import { can } from "@/server/security/permissions";
import { sellerDashboard } from "@/server/dashboards/dashboard.service";
import { billList } from "@/server/services/bills.service";
import { localDate } from "@/server/reminders/plan";
import { getEnv } from "@/lib/env";
import { MonthlyBars, RankedBars, Stat } from "@/components/charts";
import { PaymentsTable, SharedTable } from "@/components/shared-list";
import { ShareButton } from "@/components/forms/sync-forms";
import { SummaryCard } from "@/components/ui/card";
import { BillList } from "@/components/bill-list";
import { GoldenSplit, Layer, MoreDetails, Needs, Numbers, PageHeader, type Need } from "@/components/page-layout";
import { BillDrawer } from "@/components/bill/bill-drawer";
import { parseBillFilter, parsePage } from "@/lib/bill-filter";
import { inr, inrWhole, inrWords } from "@/lib/format";

/**
 * Sales (design spec): this month and what is still to collect → overdue or disputed bills → the bills as chips,
 * filtered in one row, each opening its money story. Every earlier figure and chart is kept under "All figures".
 */
export default async function SalesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const s = await getCurrentActor();
  const orgId = s?.actor.membership?.orgId;
  if (!s || !orgId || !can(s.actor, "sales:read", { orgId })) return <PageHeader title="Sales" sub="Your role does not include sales." />;
  const sp = await searchParams;
  const show = parseBillFilter(sp.show), page = parsePage(sp.page);
  const selected = typeof sp.bill === "string" ? sp.bill : null;
  const closeHref = `/sales?show=${show}${page > 1 ? `&page=${page}` : ""}#bills`;
  const today = localDate(new Date(), getEnv().APP_TIMEZONE);
  const [d, b] = await Promise.all([sellerDashboard(s.actor, orgId), billList(s.actor, orgId, "SALES", show, page, today)]);
  const canShare = can(s.actor, "sales:write", { orgId }), canLink = can(s.actor, "parties:write", { orgId });
  const disputed = d.queue.filter((q) => q.status === "DISPUTED"), waiting = d.queue.filter((q) => q.status === "PENDING_BUYER");
  const n = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;

  const needs: Need[] = [];
  if (b.counts.overdue) needs.push({ tone: "danger", title: `${d.receivables ? inrWords(d.receivables.overduePaise) : n(b.counts.overdue, "bill")} overdue`, line: `${n(b.counts.overdue, "bill")} past the due date.`, href: "/sales?show=overdue#bills", action: "See overdue bills" });
  if (disputed.length) needs.push({ tone: "danger", title: `Buyer raised a problem on ${n(disputed.length, "bill")}`, line: "Open each one to see what they say and settle it.", href: "#shared", action: "See problems" });
  if (waiting.length) needs.push({ tone: "warn", title: `${n(waiting.length, "bill")} waiting for the buyer`, line: "Shared on AccuLedger, not yet accepted.", href: "#shared", action: "See bills" });
  if (d.notShared.length && canShare) needs.push({ tone: "warn", title: `${n(d.notShared.length, "bill")} not sent to the buyer`, line: "Buyers on AccuLedger can accept a bill in one tap.", href: "#not-shared", action: "Send bills" });

  return (
    <div className="space-y-gr-5">
      <PageHeader kicker="Invoices & bills / Sales" title="Sales" sub="Bills you sent, and money still to collect." action={can(s.actor, "documents:write", { orgId }) ? { label: "Add a bill", href: "/ocr-upload" } : undefined} />

      <Layer id="Where you stand">
        <Numbers>
          <SummaryCard label="Sales this month" value={inrWhole(b.month.totalPaise)} context={`${n(b.month.count, "bill")} so far, including GST.`} href="/sales?show=month#bills" linkLabel="See this month" />
          <SummaryCard label="Money to collect" value={d.receivables ? inrWhole(d.receivables.outstandingPaise) : "—"} context={d.receivables ? (d.receivables.consistent ? "Owed to you, including GST." : `Your ledger shows ${inr(d.receivables.ledgerBalancePaise)}. Some entries are not posted yet.`) : "Your role does not include receivables."} href="/sales?show=open#bills" linkLabel="See unpaid bills" />
          <SummaryCard label="Overdue" value={d.receivables ? inrWhole(d.receivables.overduePaise) : "—"} context={d.receivables ? (d.receivables.overdueCount ? `${n(d.receivables.overdueCount, "bill")} past the due date.` : "Nothing is overdue.") : "—"} href="/sales?show=overdue#bills" linkLabel="See overdue" />
        </Numbers>
      </Layer>

      {/* Document architecture: the register takes 61.8%; the selected bill (or what needs you) sits in the 38.2% drawer. */}
      <GoldenSplit sideLabel="Selected bill and what needs you"
        main={<>
          <Layer id="bills" title="Bills you sent">
            <BillList kind="SALES" path="/sales" rows={b.rows} counts={b.counts} show={show} page={page} hasMore={b.hasMore} selected={selected} />
          </Layer>
          <Layer id="shared" title="Shared with buyers" sub="Bills waiting for a buyer to accept, or where a buyer raised a problem.">
            <SharedTable rows={d.queue} counterpartyLabel="Buyer" empty="Nothing is waiting on a buyer." />
          </Layer>
        </>}
        side={<>
          {selected && <BillDrawer actor={s.actor} orgId={orgId} id={selected} closeHref={closeHref} />}
          <Layer id="needs-h" title="What needs you">
            <Needs needs={needs} clearLine="No overdue bills, and no buyer has raised a problem." />
          </Layer>
          {d.notShared.length > 0 && (
            <Layer id="not-shared" title="Not sent to the buyer yet" sub="A bill is shared only with the business whose GSTIN exactly matches the bill and that you have linked. Names are never used to match.">
              <ul className="divide-y divide-[var(--line)] border-y border-[var(--line)]">
                {d.notShared.map((i) => (
                  <li key={i.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                    <span className="min-w-0"><span className="ref font-medium">{i.number}</span> <span className="text-[var(--ink-2)]">· {i.buyerName ?? "—"}</span><span className="block text-[0.8125rem] text-[var(--muted)]">{i.buyerGstin ?? "No GSTIN"} · <span className="figure">{inr(i.totalPaise)}</span></span></span>
                    {canShare && <ShareButton invoiceId={i.id} canLink={canLink} />}
                  </li>
                ))}
              </ul>
            </Layer>
          )}
        </>}
      />

      <MoreDetails title="All figures for the last 12 months" sub="Sales, GST on sales, ageing, charts and payments received">
        <p className="text-[0.8125rem] text-[var(--muted)]">From your ledger. Sales exclude GST. Money to collect is billed and not yet recorded as paid; it is not cash.</p>
        <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Stat label="Sales after credit notes" value={inr(d.sales.netPaise)} note={`Gross ${inr(d.sales.grossPaise)} less credit notes ${inr(d.sales.creditNotesPaise)}`} />
          {d.outputGst && <Stat label="GST on your sales" value={inr(d.outputGst.cgstPaise + d.outputGst.sgstPaise + d.outputGst.igstPaise)} note={`CGST ${inr(d.outputGst.cgstPaise)} · SGST/UTGST ${inr(d.outputGst.sgstPaise)} · IGST ${inr(d.outputGst.igstPaise)}`} />}
          {d.receivables && <Stat label="Money to collect" value={inr(d.receivables.outstandingPaise)} note={d.receivables.consistent ? "Matches the ledger" : `Ledger shows ${inr(d.receivables.ledgerBalancePaise)}: check unposted items`} />}
          {d.receivables && <Stat label="Overdue" value={inr(d.receivables.overduePaise)} note={`${d.receivables.overdueCount} bill(s) past due date`} />}
        </ul>
        {d.receivables && (
          <section aria-labelledby="age-h">
            <h3 id="age-h" className="mb-2 font-semibold">How long money has been owed</h3>
            <table className="w-full max-w-xl text-[0.875rem]">
              <tbody>{d.receivables.buckets.map((x) => <tr key={x.label} className="h-11 border-b border-[var(--line)] last:border-0"><td className="pr-3">{x.label}</td><td className="text-right">{inr(x.paise)}</td></tr>)}</tbody>
            </table>
          </section>
        )}
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          <MonthlyBars title="Sales by month" months={d.window.months} series={[{ name: "Sales", values: d.monthlyNetSales }]} caption="Before GST, after credit notes, from the ledger." />
          <RankedBars title="Sales by customer" rows={d.byCustomer} caption="Billed before GST in the period, before credit notes. Cancelled bills left out." />
          <RankedBars title="Sales by product" rows={d.byProduct} caption="Bill line value before GST, before credit notes." />
          {d.purchases && (
            <ul className="grid content-start gap-3">
              <Stat label="Your purchases (12 months)" value={inr(d.purchases.netPaise)} note="After credit notes" />
              {d.purchases.payablesLedgerPaise !== null && <Stat label="Money to pay" value={inr(d.purchases.payablesLedgerPaise)} note="Ledger balance, including GST" />}
            </ul>
          )}
        </div>
        {d.payments && (
          <section aria-labelledby="pay-h">
            <h3 id="pay-h" className="mb-2 font-semibold">Payments received</h3>
            <PaymentsTable rows={d.payments} party="buyer" />
          </section>
        )}
      </MoreDetails>
    </div>
  );
}
