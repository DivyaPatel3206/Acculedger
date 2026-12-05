import { getCurrentActor } from "@/server/auth/session";
import { can } from "@/server/security/permissions";
import { buyerDashboard } from "@/server/dashboards/dashboard.service";
import { billList } from "@/server/services/bills.service";
import { listMyShared } from "@/server/sync/sync.service";
import { localDate } from "@/server/reminders/plan";
import { getEnv } from "@/lib/env";
import { MonthlyBars, RankedBars, Stat } from "@/components/charts";
import { PaymentsTable, SharedTable } from "@/components/shared-list";
import { SummaryCard } from "@/components/ui/card";
import { BillList } from "@/components/bill-list";
import { GoldenSplit, Layer, MoreDetails, Needs, Numbers, PageHeader, type Need } from "@/components/page-layout";
import { BillDrawer } from "@/components/bill/bill-drawer";
import { parseBillFilter, parsePage } from "@/lib/bill-filter";
import { inr, inrWhole, inrWords } from "@/lib/format";

/**
 * Purchases (design spec): this month and what you still owe → supplier bills to accept, disputed or overdue → the bills
 * as chips. A supplier's bill enters your books only after you accept it. Every earlier figure is kept under "All figures".
 */
export default async function PurchasesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const s = await getCurrentActor();
  if (!s) return null;
  // Consumers: bills addressed to them, nothing else.
  if (s.actor.persona === "CUSTOMER") {
    const rows = await listMyShared(s.actor);
    return (
      <div className="space-y-6">
        <PageHeader title="Bills sent to you" sub="Accept a bill if it is right, or say what is wrong." />
        <SharedTable rows={rows.map((r) => ({ ...r, counterparty: r.supplierName }))} counterpartyLabel="Seller" empty="No bills have been sent to you." />
      </div>
    );
  }
  const orgId = s.actor.membership?.orgId;
  if (!orgId || !can(s.actor, "purchases:read", { orgId })) return <PageHeader title="Purchases" sub="Your role does not include purchases." />;
  const sp = await searchParams;
  const show = parseBillFilter(sp.show), page = parsePage(sp.page);
  const selected = typeof sp.bill === "string" ? sp.bill : null;
  const closeHref = `/purchases?show=${show}${page > 1 ? `&page=${page}` : ""}#bills`;
  const today = localDate(new Date(), getEnv().APP_TIMEZONE);
  const [d, b] = await Promise.all([buyerDashboard(s.actor, orgId), billList(s.actor, orgId, "PURCHASE", show, page, today)]);
  const pending = d.queue.filter((q) => q.status === "PENDING_BUYER"), disputed = d.queue.filter((q) => q.status === "DISPUTED");
  const n = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;

  const needs: Need[] = [];
  if (b.counts.overdue) needs.push({ tone: "danger", title: `${d.payables ? inrWords(d.payables.overduePaise) : n(b.counts.overdue, "bill")} you owe is overdue`, line: `${n(b.counts.overdue, "bill")} past the due date.`, href: "/purchases?show=overdue#bills", action: "See overdue bills" });
  if (pending.length) needs.push({ tone: "warn", title: `${n(pending.length, "supplier bill")} to accept`, line: `${inrWords(d.pendingNotInBooksPaise)} is not in your books until you accept.`, href: "#inbox", action: "Check and accept" });
  if (disputed.length) needs.push({ tone: "danger", title: `You raised a problem on ${n(disputed.length, "bill")}`, line: "Waiting for the supplier to answer.", href: "#inbox", action: "See problems" });

  return (
    <div className="space-y-gr-5">
      <PageHeader kicker="Invoices & bills / Purchases" title="Purchases" sub="Bills you received, and money you still owe." action={can(s.actor, "documents:write", { orgId }) ? { label: "Add a bill", href: "/ocr-upload" } : undefined} />

      <Layer id="Where you stand">
        <Numbers>
          <SummaryCard label="Purchases this month" value={inrWhole(b.month.totalPaise)} context={`${n(b.month.count, "bill")} so far, including GST.`} href="/purchases?show=month#bills" linkLabel="See this month" />
          <SummaryCard label="Money to pay" value={d.payables ? inrWhole(d.payables.outstandingPaise) : "—"} context={d.payables ? (d.payables.consistent ? "You owe, including GST." : `Your ledger shows ${inr(d.payables.ledgerBalancePaise)}. Some entries are not posted yet.`) : "Your role does not include payables."} href="/purchases?show=open#bills" linkLabel="See unpaid bills" />
          <SummaryCard label="Overdue" value={d.payables ? inrWhole(d.payables.overduePaise) : "—"} context={d.payables ? (d.payables.overdueCount ? `${n(d.payables.overdueCount, "bill")} past the due date.` : "Nothing you owe is overdue.") : "—"} href="/purchases?show=overdue#bills" linkLabel="See overdue" />
        </Numbers>
      </Layer>

      <GoldenSplit sideLabel="Selected bill and what needs you"
        main={<>
          <Layer id="bills" title="Bills you received">
            <BillList kind="PURCHASE" path="/purchases" rows={b.rows} counts={b.counts} show={show} page={page} hasMore={b.hasMore} selected={selected} />
          </Layer>
          <Layer id="inbox" title="Supplier bills to accept" sub="A supplier's bill enters your books, purchases and input GST only after you accept it.">
            <SharedTable rows={d.queue} counterpartyLabel="Supplier" empty="No supplier bills are waiting for you." />
          </Layer>
        </>}
        side={<>
          {selected && <BillDrawer actor={s.actor} orgId={orgId} id={selected} closeHref={closeHref} />}
          <Layer id="needs-h" title="What needs you">
            <Needs needs={needs} clearLine="Nothing overdue and no supplier bills waiting for you." />
          </Layer>
        </>}
      />

      <MoreDetails title="All figures for the last 12 months" sub="Purchases, input GST, charts and payments made">
        <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Stat label="Purchases after credit notes" value={inr(d.purchases.netPaise)} note={`Gross ${inr(d.purchases.grossPaise)} less credit notes ${inr(d.purchases.creditNotesPaise)}`} />
          {d.inputGst && <Stat label="GST you may claim back" value={inr(d.inputGst.cgstPaise + d.inputGst.sgstPaise + d.inputGst.igstPaise)} note="Input tax credit before checks (eligibility, GSTR-2B match, blocked credits). Not validated." />}
          {d.payables && <Stat label="Money to pay" value={inr(d.payables.outstandingPaise)} note={d.payables.consistent ? "Matches the ledger" : `Ledger shows ${inr(d.payables.ledgerBalancePaise)}: check unposted items`} />}
          {d.payables && <Stat label="Overdue" value={inr(d.payables.overduePaise)} note={`${d.payables.overdueCount} bill(s) past due date`} />}
        </ul>
        {d.inputGst && <p className="text-[0.875rem]">GST you may claim, by head: CGST {inr(d.inputGst.cgstPaise)} · SGST/UTGST {inr(d.inputGst.sgstPaise)} · IGST {inr(d.inputGst.igstPaise)}</p>}
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          <MonthlyBars title="Purchases by month" months={d.window.months} series={[{ name: "Purchases", values: d.monthlyNetPurchases }]} caption="Before GST, after credit notes received, from the ledger." />
          <RankedBars title="Purchases by supplier" rows={d.bySupplier} caption="Recorded bills before GST in the period, before credit notes." />
          <RankedBars title="Purchases by product" rows={d.byProduct} caption="Bill line value before GST, before credit notes." />
        </div>
        {d.payments && (
          <section aria-labelledby="pay-h">
            <h3 id="pay-h" className="mb-2 font-semibold">Payments made</h3>
            <PaymentsTable rows={d.payments} party="seller" />
          </section>
        )}
      </MoreDetails>
    </div>
  );
}
