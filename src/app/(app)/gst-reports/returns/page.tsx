import Link from "next/link";
import { getCurrentActor } from "@/server/auth/session";
import { can } from "@/server/security/permissions";
import { gstReturnDraft } from "@/server/tax/gst-return.service";
import { monthRange } from "@/server/accounting/reports";
import { inr, monthLabel } from "@/lib/format";
import { getEnv } from "@/lib/env";
import { gspProvider } from "@/server/tax/gsp";
import { GspMockUpload } from "@/components/forms/automation-forms";

const pct = (bp: number) => `${(bp / 100).toFixed(bp % 100 ? 2 : 0)}%`;
type T = { taxablePaise: number; igstPaise: number; cgstPaise: number; sgstPaise: number };
const Cells = ({ t }: { t: T }) => <><td className="tabular-nums">{inr(t.taxablePaise)}</td><td className="tabular-nums">{inr(t.igstPaise)}</td><td className="tabular-nums">{inr(t.cgstPaise)}</td><td className="tabular-nums">{inr(t.sgstPaise)}</td></>;
const Head = ({ first }: { first: string[] }) => <thead className="text-[var(--muted)]"><tr>{[...first, "Taxable", "IGST", "CGST", "SGST/UTGST"].map((h) => <th key={h} className="py-1 pr-2 text-left font-medium">{h}</th>)}</tr></thead>;

export default async function GstReturnsPage({ searchParams }: { searchParams: Promise<{ period?: string }> }) {
  const s = await getCurrentActor();
  const orgId = s?.actor.membership?.orgId;
  if (!s || !orgId || !can(s.actor, "gst:read", { orgId })) return <p className="text-[var(--ink-2)]">Your role does not include GST reports.</p>;
  const months = monthRange(new Date(), 12).reverse();
  const q = (await searchParams).period;
  // Default: last month, the one being filed now.
  const period = q && /^\d{4}-(0[1-9]|1[0-2])$/.test(q) ? q : months[1] ?? months[0];
  const d = await gstReturnDraft(s.actor, orgId, period);
  const g1 = d.gstr1, g3 = d.gstr3b, so = d.setOff;
  return (
    <div className="max-w-5xl space-y-6 text-sm">
      <div>
        <div className="flex items-baseline justify-between"><h1 className="text-[1.625rem] font-semibold leading-8 tracking-[-0.015em]">Return drafts: {monthLabel(period)}</h1><Link className="font-medium text-[var(--brand)] underline-offset-2 hover:underline" href={`/gst-reports?period=${period}`}>GST summary</Link></div>
        <nav aria-label="Period" className="mt-2 flex flex-wrap gap-1">
          {months.map((m) => <Link key={m} href={`/gst-reports/returns?period=${m}`} aria-current={m === period ? "page" : undefined} className={`rounded px-2 py-0.5 ${m === period ? "bg-[var(--accent)] text-[var(--accent-ink)]" : "border border-[var(--line)] bg-[var(--card)]"}`}>{monthLabel(m)}</Link>)}
        </nav>
      </div>
      <section className="panel border-l-4 border-l-[var(--warn-ink)] p-4">
        <h2 className="mb-1 font-semibold">Draft, not filed</h2>
        <ul className="list-disc space-y-1 pl-5 text-[var(--muted)]">{d.notes.map((n) => <li key={n}>{n}</li>)}</ul>
        <a className="mt-2 inline-block underline" href={`/api/gst-returns/${period}`} download>Download the draft (JSON, AccuLedger format)</a>
        {gspProvider(getEnv()) && can(s.actor, "gst:write", { orgId }) && <div className="mt-2"><GspMockUpload period={period} /></div>}
      </section>

      <section className="panel p-4">
        <h2 className="mb-2 font-semibold">GSTR-3B (headline figures)</h2>
        <table className="w-full text-xs"><Head first={["Table"]} /><tbody>
          <tr className="border-t border-[var(--line)]"><td className="py-1">3.1(a) Outward taxable supplies (net of credit notes)</td><Cells t={g3.outward31a} /></tr>
          <tr className="border-t border-[var(--line)]"><td className="py-1">4(A)(5) Input tax credit, all other (from confirmed bills)</td><Cells t={g3.itcEligible4a5} /></tr>
        </tbody></table>
        <p className="mt-2">Indicative cash payable after set-off: IGST {inr(so.cashPayable.igstPaise)} · CGST {inr(so.cashPayable.cgstPaise)} · SGST/UTGST {inr(so.cashPayable.sgstPaise)} · net {inr(so.netPayablePaise)}</p>
        {g3.interStateUnregistered32.length > 0 && <p className="mt-1 text-xs text-[var(--muted)]">3.2 inter-state supplies to unregistered persons: {g3.interStateUnregistered32.map((r) => `state ${r.pos ?? "?"} ${inr(r.taxablePaise)} (IGST ${inr(r.igstPaise)})`).join(" · ")}</p>}
      </section>

      <section className="panel p-4">
        <h2 className="mb-1 font-semibold">GSTR-1</h2>
        <p className="mb-2 text-xs text-[var(--muted)]">{g1.totals.invoiceCount} invoices · documents {g1.documents.from ?? "—"} to {g1.documents.to ?? "—"} ({g1.documents.total} issued, {g1.documents.cancelled} cancelled)</p>
        <h3 className="mt-3 font-medium">B2B (4A): registered buyers</h3>
        {g1.b2b.length === 0 ? <p className="text-[var(--muted)]">None.</p> : (
          <table className="w-full text-xs"><Head first={["Buyer GSTIN", "Invoice", "Date", "Value", "POS", "Rate"]} /><tbody>
            {g1.b2b.flatMap((b) => b.invoices.flatMap((i) => i.rates.map((r) => (
              <tr key={`${i.number}-${r.rateBp}`} className="border-t border-[var(--line)]"><td className="py-1">{b.gstin}</td><td>{i.number}</td><td>{i.date}</td><td className="tabular-nums">{inr(i.valuePaise)}</td><td>{i.pos ?? "—"}</td><td>{pct(r.rateBp)}</td><Cells t={r} /></tr>
            ))))}
          </tbody></table>
        )}
        <h3 className="mt-3 font-medium">B2CL (5): inter-state, unregistered, invoice over ₹1,00,000</h3>
        {g1.b2cl.length === 0 ? <p className="text-[var(--muted)]">None.</p> : (
          <table className="w-full text-xs"><Head first={["Invoice", "Date", "Value", "POS", "Rate"]} /><tbody>
            {g1.b2cl.flatMap((i) => i.rates.map((r) => <tr key={`${i.number}-${r.rateBp}`} className="border-t border-[var(--line)]"><td className="py-1">{i.number}</td><td>{i.date}</td><td className="tabular-nums">{inr(i.valuePaise)}</td><td>{i.pos ?? "—"}</td><td>{pct(r.rateBp)}</td><Cells t={r} /></tr>))}
          </tbody></table>
        )}
        <h3 className="mt-3 font-medium">B2CS (7): other sales to unregistered buyers</h3>
        {g1.b2cs.length === 0 ? <p className="text-[var(--muted)]">None.</p> : (
          <table className="w-full text-xs"><Head first={["Type", "POS", "Rate"]} /><tbody>
            {g1.b2cs.map((r) => <tr key={`${r.type}-${r.pos}-${r.rateBp}`} className="border-t border-[var(--line)]"><td className="py-1">{r.type === "INTER" ? "Inter-state" : "Intra-state"}</td><td>{r.pos ?? "—"}</td><td>{pct(r.rateBp)}</td><Cells t={r} /></tr>)}
          </tbody></table>
        )}
        <h3 className="mt-3 font-medium">Credit notes (9B)</h3>
        <p className="text-[var(--muted)]">{g1.creditNotes.registered.length} to registered buyers · {g1.creditNotes.unregistered.length} to unregistered buyers (details in the download)</p>
        <h3 className="mt-3 font-medium">HSN summary (12)</h3>
        {g1.hsn.length === 0 ? <p className="text-[var(--muted)]">None.</p> : (
          <table className="w-full text-xs"><Head first={["HSN", "Description", "Unit", "Qty", "Rate"]} /><tbody>
            {g1.hsn.map((h) => <tr key={`${h.hsn}-${h.rateBp}-${h.unit}`} className={`border-t border-[var(--line)] ${h.hsn === "MISSING" ? "text-[var(--danger-ink)]" : ""}`}><td className="py-1">{h.hsn === "MISSING" ? "Missing" : h.hsn}</td><td>{h.description}</td><td>{h.unit ?? "—"}</td><td className="tabular-nums">{h.quantity}</td><td>{pct(h.rateBp)}</td><Cells t={h} /></tr>)}
          </tbody></table>
        )}
      </section>
    </div>
  );
}
