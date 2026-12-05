import Link from "next/link";
import { getCurrentActor } from "@/server/auth/session";
import { can } from "@/server/security/permissions";
import { gstReport } from "@/server/dashboards/dashboard.service";
import { monthRange } from "@/server/accounting/reports";
import { Stat } from "@/components/charts";
import { SummaryCard } from "@/components/ui/card";
import { FilterRow, Layer, MoreDetails, Needs, Numbers, PageHeader, type Need } from "@/components/page-layout";
import { gstPeriodOf } from "@/lib/money-story";
import { humanize, inr, inrWhole, monthLabel, shortDate } from "@/lib/format";

type Row = Awaited<ReturnType<typeof gstReport>>["salesRegister"][number];
function Register({ title, rows, party }: { title: string; rows: Row[]; party: "buyer" | "seller" }) {
  return (
    <section className="rounded-xl border border-[var(--line)] bg-[var(--surface-0)] p-4 md:p-6">
      <h3 className="mb-2 font-semibold">{title}</h3>
      {rows.length === 0 ? <p className="text-sm text-[var(--muted)]">None in this period.</p> : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[860px] text-left text-[0.8125rem]">
            <thead className="text-[var(--muted)]"><tr>{["Date", "Invoice", party === "buyer" ? "Buyer" : "Supplier", "GSTIN", "Supply", "Taxable", "CGST", "SGST/UTGST", "IGST", "Total", "Rule set", ""].map((h) => <th key={h} className="py-1 pr-2 font-medium">{h}</th>)}</tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className={`h-11 border-t border-[var(--line)] ${r.status === "CANCELLED" ? "text-[var(--muted)] line-through" : ""}`}>
                  <td className="py-1 pr-2">{shortDate(r.issueDate)}</td><td className="pr-2"><Link className="inline-flex min-h-11 items-center font-medium text-[var(--brand)] underline-offset-2 hover:underline sm:min-h-0" href={`/passport/${r.id}`}>{r.number}</Link></td>
                  <td className="pr-2">{party === "buyer" ? r.buyerName : r.sellerName}</td><td className="pr-2">{(party === "buyer" ? r.buyerGstin : r.sellerGstin) || "—"}</td>
                  <td className="pr-2">{r.supplyType ? humanize(r.supplyType) : "—"}</td>
                  <td className="pr-2 tabular-nums">{inr(r.subtotalPaise)}</td><td className="pr-2 tabular-nums">{inr(r.cgstPaise)}</td><td className="pr-2 tabular-nums">{inr(r.sgstPaise)}</td><td className="pr-2 tabular-nums">{inr(r.igstPaise)}</td><td className="pr-2 tabular-nums">{inr(r.totalPaise)}</td>
                  <td className="pr-2">{r.taxRuleVersion ?? "—"}</td>
                  <td>{r.taxReviewRequired ? <span title={((r.taxReviewNotes as { message: string }[] | null) ?? []).map((n) => n.message).join("\n")} className="rounded bg-[var(--warn-bg)] px-1 text-[var(--warn-ink)]">Check</span> : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export default async function GstPage({ searchParams }: { searchParams: Promise<{ period?: string }> }) {
  const s = await getCurrentActor();
  const orgId = s?.actor.membership?.orgId;
  if (!s || !orgId || !can(s.actor, "gst:read", { orgId })) return <PageHeader title="GST" sub="Your role does not include GST." />;
  const months = monthRange(new Date(), 12).reverse();
  const q = (await searchParams).period;
  // Opens on the month being filed: last month (design spec).
  const period = q && /^\d{4}-(0[1-9]|1[0-2])$/.test(q) ? q : months[1] ?? months[0];
  const r = await gstReport(s.actor, orgId, period);
  const so = r.setOff;
  const g1 = gstPeriodOf(`${period}-01`, "SALES"), g3 = gstPeriodOf(`${period}-01`, "PURCHASE");
  const output = r.output.cgstPaise + r.output.sgstPaise + r.output.igstPaise, input = r.input.cgstPaise + r.input.sgstPaise + r.input.igstPaise;
  const pendingTax = r.excludedPending.reduce((a, p) => a + p.taxPaise, 0n);
  const needs: Need[] = [];
  if (r.needsReview > 0) needs.push({ tone: "warn", title: `${r.needsReview} bill${r.needsReview === 1 ? "" : "s"} need a GST check`, line: "The tax on these did not add up as expected. They are marked Check in the registers.", href: "#registers", action: "See bills" });
  if (r.excludedPending.length) needs.push({ tone: "warn", title: `${r.excludedPending.length} supplier bill${r.excludedPending.length === 1 ? "" : "s"} not accepted`, line: `${inr(pendingTax)} of GST you could claim is left out until you accept.`, href: "/purchases#inbox", action: "Accept bills" });
  return (
    <div className="space-y-8">
      <PageHeader kicker="Tax & compliance / GST" title={`GST for ${monthLabel(period)}`} sub="Worked out from your books, to help you prepare. It is not a return and is not filed anywhere; have rates, place of supply and credit checked by a professional before you rely on it."
        action={{ label: "Open return drafts", href: `/gst-reports/returns?period=${period}` }} />
      <FilterRow label="Month" options={months.map((m) => ({ label: monthLabel(m), href: `/gst-reports?period=${m}`, active: m === period }))} />

      <Layer id="Where you stand">
        <Numbers>
          <SummaryCard label="Tax to pay in cash, estimate" value={inrWhole(so.netPayablePaise)} context={`GSTR-3B due ${shortDate(g3.dueOn)} for monthly filers.`} href={`/gst-reports/returns?period=${period}`} linkLabel="See the GSTR-3B draft" />
          <SummaryCard label="GST on your sales" value={inrWhole(output)} context={`GSTR-1 due ${shortDate(g1.dueOn)} for monthly filers.`} href={`/gst-reports/returns?period=${period}`} linkLabel="See the GSTR-1 draft" />
          <SummaryCard label="GST you may claim back" value={inrWhole(input)} context="Before eligibility checks and the GSTR-2B match." />
        </Numbers>
      </Layer>

      <Layer id="needs-h" title="What needs you">
        <Needs needs={needs} clearLine="No bills flagged for a GST check, and every supplier bill is accepted." />
      </Layer>

      <Layer id="setoff-h" title="How your credit is used" sub="IGST credit first (IGST, then CGST or SGST), then CGST against CGST or IGST, and SGST against SGST or IGST. CGST never pays SGST. (CGST Act s.49 and 49A, Rule 88A.)">
        <div className="overflow-x-auto rounded-xl border border-[var(--line)] bg-[var(--surface-0)] p-4 md:p-6">
          <table className="w-full min-w-[480px] max-w-2xl text-right text-[0.875rem]">
            <thead className="text-[0.8125rem] text-[var(--muted)]"><tr><th className="h-10 text-left font-medium">Credit used ↓ / tax owed →</th><th className="font-medium">CGST</th><th className="font-medium">SGST/UTGST</th><th className="font-medium">IGST</th></tr></thead>
            <tbody>
              {(["igst", "cgst", "sgst"] as const).map((k) => <tr key={k} className="h-11 border-t border-[var(--line)]"><td className="text-left">{k.toUpperCase()} credit</td><td>{inr(so.utilised[k].cgstPaise)}</td><td>{inr(so.utilised[k].sgstPaise)}</td><td>{inr(so.utilised[k].igstPaise)}</td></tr>)}
              <tr className="h-11 border-t border-[var(--line)] font-semibold"><td className="text-left">To pay in cash</td><td>{inr(so.cashPayable.cgstPaise)}</td><td>{inr(so.cashPayable.sgstPaise)}</td><td>{inr(so.cashPayable.igstPaise)}</td></tr>
              <tr className="h-11 border-t border-[var(--line)] text-[var(--muted)]"><td className="text-left">Credit carried forward</td><td>{inr(so.creditCarriedForward.cgstPaise)}</td><td>{inr(so.creditCarriedForward.sgstPaise)}</td><td>{inr(so.creditCarriedForward.igstPaise)}</td></tr>
            </tbody>
          </table>
        </div>
      </Layer>

      <MoreDetails title="Registers and figures" sub="Sales and purchase registers, credit notes, turnover" open={r.needsReview > 0}>
        <div id="registers" className="scroll-mt-24 space-y-6">
          <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Stat label="Taxable sales" value={inr(r.outwardTaxablePaise)} note="Sales before GST, less credit notes issued" />
            <Stat label="GST on sales" value={inr(output)} note={`CGST ${inr(r.output.cgstPaise)} · SGST/UTGST ${inr(r.output.sgstPaise)} · IGST ${inr(r.output.igstPaise)}`} />
            <Stat label="GST you may claim" value={inr(input)} note="Subject to eligibility rules and GSTR-2B matching; not validated" />
            <Stat label="To pay in cash, estimate" value={inr(so.netPayablePaise)} note={`CGST ${inr(so.cashPayable.cgstPaise)} · SGST ${inr(so.cashPayable.sgstPaise)} · IGST ${inr(so.cashPayable.igstPaise)}`} />
          </ul>
          <Register title="Sales register (outward supplies)" rows={r.salesRegister} party="buyer" />
          <Register title="Purchase register (inward supplies recorded)" rows={r.purchaseRegister} party="seller" />
          <section className="rounded-xl border border-[var(--line)] bg-[var(--surface-0)] p-4 md:p-6">
            <h3 className="mb-2 font-semibold">Credit notes in this month</h3>
            {r.creditNotes.length === 0 ? <p className="text-[0.875rem] text-[var(--muted)]">None.</p> : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[560px] text-left text-[0.8125rem]">
                  <thead className="text-[var(--muted)]"><tr>{["Date", "Direction", "Bill", "Before tax", "CGST", "SGST/UTGST", "IGST"].map((h) => <th key={h} className="h-10 font-medium">{h}</th>)}</tr></thead>
                  <tbody>{r.creditNotes.map((c) => <tr key={c.id} className="h-11 border-t border-[var(--line)]"><td>{shortDate(c.entryDate)}</td><td>{humanize(c.direction)}</td><td>{c.invoiceNumber ?? "—"}</td><td>{inr(c.taxablePaise)}</td><td>{inr(c.cgstPaise)}</td><td>{inr(c.sgstPaise)}</td><td>{inr(c.igstPaise)}</td></tr>)}</tbody>
                </table>
              </div>
            )}
          </section>
          {r.excludedPending.length > 0 && <p className="text-[0.8125rem] text-[var(--muted)]">Left out: {r.excludedPending.length} supplier bill(s) not yet accepted ({inr(pendingTax)} GST).</p>}
          <p className="text-[0.75rem] text-[var(--muted)]">Rounding: tax is worked out per line and per head, half-up to the paisa; totals are sums of lines with no rupee round-off. Cancellations count on the cancellation date. See docs/gst-engine.md.</p>
        </div>
      </MoreDetails>
    </div>
  );
}
