import Link from "next/link";
import { ShieldCheck } from "lucide-react";
import { getCurrentActor } from "@/server/auth/session";
import { orgOf } from "@/server/auth/scope";
import { can } from "@/server/security/permissions";
import { getPassport } from "@/server/integrity/integrity.service";
import { NotFoundDbError } from "@/server/db/pg-errors";
import { localDate } from "@/server/reminders/plan";
import { getEnv } from "@/lib/env";
import { SeverityBadge } from "@/components/audit/alert-table";
import { MoneyStory } from "@/components/money-story";
import { OfflinePaymentForm } from "@/components/forms/payment-forms";
import { PaymentChip } from "@/components/entity/chips";
import { Card, CardHeader } from "@/components/ui/card";
import { StatusPill, statusOf } from "@/components/ui/status";
import { EmptyState } from "@/components/states";
import { buildMoneyStory, nextStep } from "@/lib/money-story";
import { listBillLinks } from "@/server/billing/bill-link.service";
import { BillLinkCard } from "@/components/bill/bill-link-card";
import { toE164India } from "@/server/notifications/whatsapp";
import { humanize, inr, shortDate } from "@/lib/format";

/**
 * A bill (design spec): where it stands (party, amount, state) → what needs you (the money story and its one next
 * action) → details (items, tax, payments, source, checks, and the proof that the record has not changed).
 * Every section of the earlier Transaction Passport is kept.
 */
const Row = ({ k, v }: { k: string; v: React.ReactNode }) => <><dt className="text-[var(--muted)]">{k}</dt><dd className="min-w-0 break-words">{v}</dd></>;
const NA = ({ what }: { what: string }) => <p className="text-[0.875rem] text-[var(--muted)]">{what} is outside your permissions.</p>;
const PAY_STATE: Record<string, string> = { CAPTURED: "Paid online, confirmed by the provider", MANUALLY_RECORDED: "Recorded by hand", PENDING: "Pending", AUTHORIZED: "Approved, not yet taken", FAILED: "Failed", REVERSED: "Reversed", REFUNDED: "Refunded", EXPIRED: "Expired unpaid" };
const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null);

export default async function BillPage({ params }: { params: Promise<{ id: string }> }) {
  const s = await getCurrentActor();
  const orgId = s ? orgOf(s.actor) : null;
  const { id } = await params;
  if (!s || !orgId || !/^[0-9a-f-]{36}$/.test(id)) return <EmptyState title="Bill not found" line="Check the link, or find the bill with search (press /)." />;
  let p;
  try { p = await getPassport(s.actor, orgId, id); } catch (e) { if (e instanceof NotFoundDbError) return <EmptyState title="Bill not found" line="It may belong to another business, or you may not have access to it." />; throw e; }
  const v = p.invoice, sale = v.kind === "SALES";
  const open = v.totalPaise - v.paidPaise - v.creditedPaise;
  const today = localDate(new Date(), getEnv().APP_TIMEZONE);
  const overdue = !!v.dueDate && iso(v.dueDate)!.slice(0, 10) < today && open > 0n && !["CANCELLED", "VOID", "DRAFT"].includes(v.status);
  const st = p.shared?.status === "DISPUTED" ? statusOf("DISPUTED") : statusOf(v.status, { overdue });
  const party = sale ? v.buyerName : v.sellerName;
  const canPay = can(s.actor, "payments:write", { orgId, date: v.issueDate });
  const canShare = sale && can(s.actor, "sales:write", { orgId, date: v.issueDate });
  const doc = p.documents?.[0] ?? null;
  const linkable = sale && !["DRAFT", "CANCELLED", "VOID"].includes(v.status);
  const links = linkable ? await listBillLinks(s.actor, orgId, v.id) : [];
  const lastLink = links.find((l) => !l.revokedAt) ?? null;
  const matched = (p.bankLines ?? []).filter((l) => l.paymentId && (l.status === "MATCHED" || l.status === "RECONCILED"));

  const steps = buildMoneyStory({
    today,
    invoice: { id: v.id, kind: v.kind, status: v.status, issueDate: iso(v.issueDate)!.slice(0, 10), dueDate: v.dueDate ? iso(v.dueDate)!.slice(0, 10) : null, createdAt: iso(v.createdAt)!, source: v.source, totalPaise: v.totalPaise, paidPaise: v.paidPaise, creditedPaise: v.creditedPaise, buyerGstin: v.buyerGstin },
    document: doc ? { uploadedAt: iso(doc.createdAt)!, fileName: doc.fileName } : null,
    shared: p.shared ? { status: p.shared.status, sharedAt: iso(p.shared.createdAt)!, acceptedAt: iso(p.shared.acceptedAt) } : null,
    payments: p.payments ? p.payments.map((x) => ({ id: x.id, amountPaise: x.amountPaise, at: iso(x.receivedAt), status: x.status, reversed: !!x.reversedAt })) : null,
    bank: p.bankLines ? { matched: matched.map((l) => ({ paymentId: l.paymentId!, date: iso(l.txnDate)!.slice(0, 10) })), suggested: p.bankLines.filter((l) => l.status === "SUGGESTED").length } : null,
    can: { recordPayment: canPay, share: canShare },
    link: lastLink ? { sentAt: iso(lastLink.createdAt)!, viewedAt: iso(lastLink.firstViewedAt), response: lastLink.response as "ACCEPTED" | "PROBLEM" | null, respondedAt: iso(lastLink.respondedAt) } : null,
  });
  const next = nextStep(steps);
  const fp = p.integrity.fingerprint;
  const intact = !!fp?.matches && p.integrity.chain?.ok !== false;
  const paidIds = new Set(matched.map((l) => l.paymentId));

  return (
    <div className="space-y-6">
      {/* Where it stands */}
      <header className="space-y-3">
        <nav aria-label="Breadcrumb" className="text-[0.8125rem]">
          <Link href={sale ? "/sales" : "/purchases"} className="inline-flex min-h-11 items-center font-medium text-[var(--brand)] sm:min-h-9">{sale ? "Sales" : "Purchases"}</Link>
          <span className="px-1.5 text-[var(--muted)]" aria-hidden>›</span><span className="text-[var(--ink-2)]">{v.number}</span>
        </nav>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="text-[0.8125rem] text-[var(--muted)]">{sale ? "Bill you sent" : "Bill you received"} · {shortDate(v.issueDate)}</p>
            <h1 className="text-[1.625rem] font-semibold leading-8 tracking-[-0.015em]">{v.number}</h1>
            <p className="text-[var(--ink-2)]">{sale ? "To" : "From"} <span className="font-medium text-[var(--ink)]">{party ?? "unknown party"}</span>{(sale ? v.buyerGstin : v.sellerGstin) ? ` · ${sale ? v.buyerGstin : v.sellerGstin}` : ""}</p>
          </div>
          <div className="text-right">
            <p className="text-[2rem] font-semibold leading-10">{inr(v.totalPaise)}</p>
            <div className="mt-1 flex flex-wrap items-center justify-end gap-2">
              <StatusPill tone={st.tone}>{st.label}</StatusPill>
              {open > 0n && !["CANCELLED", "VOID"].includes(v.status) && <span className="text-[0.8125rem] text-[var(--ink-2)]">{inr(open)} {sale ? "to collect" : "to pay"}{v.dueDate ? ` · due ${shortDate(v.dueDate)}` : ""}</span>}
            </div>
          </div>
        </div>
        {next && <p role="status" className={`rounded-lg border px-3 py-2 text-[0.875rem] ${next.state === "problem" ? "border-[var(--danger-line)] bg-[var(--danger-bg)] text-[var(--danger)]" : "border-[var(--line)] bg-[var(--brand-soft)] text-[var(--ink)]"}`}><span className="font-semibold">Next: </span>{next.title}. {next.detail}</p>}
      </header>

      {/* What needs you */}
      <MoneyStory steps={steps} invoiceId={v.id} canLink={can(s.actor, "parties:write", { orgId })} />

      {linkable && (
        <BillLinkCard invoiceId={v.id} number={v.number} seller={v.sellerName ?? "us"} totalText={inr(v.totalPaise)} canWrite={canShare}
          buyerPhone={toE164India((v as { customer?: { phone: string | null } | null }).customer?.phone ?? null)}
          links={links.map((l) => ({ ...l, createdAt: iso(l.createdAt)!, expiresAt: iso(l.expiresAt)!, revokedAt: iso(l.revokedAt), firstViewedAt: iso(l.firstViewedAt), respondedAt: iso(l.respondedAt) }))} />
      )}

      {canPay && open > 0n && !["CANCELLED", "VOID", "DRAFT"].includes(v.status) && (
        <Card id="record-payment" className="scroll-mt-24">
          <CardHeader title={sale ? "Record a payment you received" : "Record what you paid"} sub="Cash, bank transfer, UPI to your account or cheque. A browser redirect never marks a bill paid." />
          <OfflinePaymentForm invoices={[{ id: v.id, label: `${v.number} · ${inr(open)} open` }]} />
        </Card>
      )}

      {/* Details */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader title="Payments" />
          {p.payments == null ? <NA what="Payment detail" /> : p.payments.length === 0 ? <p className="text-[0.875rem] text-[var(--muted)]">No payments recorded yet.</p> : (
            <ul className="space-y-2">{p.payments.map((x) => (
              <li key={x.id}>
                <PaymentChip invoiceId={null} direction={x.direction === "OUT" ? "OUT" : "IN"} amountPaise={x.amountPaise} method={x.method} date={x.receivedAt} matched={paidIds.has(x.id)} />
                <p className="mt-1 px-1 text-[0.75rem] text-[var(--muted)]">{PAY_STATE[x.status] ?? humanize(x.status)}{x.reversedAt ? " · reversed" : ""}{x.reconciliation === "NEEDS_REVIEW" ? " · needs a check against the bank" : ""}</p>
              </li>
            ))}</ul>
          )}
        </Card>
        <Card>
          <CardHeader title="Tax and totals" />
          <dl className="grid grid-cols-[9rem_1fr] gap-x-3 gap-y-1.5 text-[0.875rem]">
            <Row k="Before tax" v={inr(v.subtotalPaise)} />
            <Row k="CGST / SGST" v={`${inr(v.cgstPaise)} / ${inr(v.sgstPaise)}`} />
            <Row k="IGST" v={inr(v.igstPaise)} />
            <Row k="Total" v={<b>{inr(v.totalPaise)}</b>} />
            <Row k="Paid / credit notes" v={`${inr(v.paidPaise)} / ${inr(v.creditedPaise)}`} />
            <Row k="Still open" v={inr(open > 0n ? open : 0n)} />
            <Row k="Supply" v={`${v.supplyType ? humanize(v.supplyType) : "—"}${v.placeOfSupplyState ? ` · place of supply ${v.placeOfSupplyState}` : ""}`} />
            <Row k="GST check" v={v.taxReviewRequired ? <span className="text-[var(--warn)]">Needs a GST check</span> : "Nothing flagged"} />
          </dl>
        </Card>
      </div>

      <Card>
        <CardHeader title="Items" />
        <ul className="divide-y divide-[var(--line)] md:hidden">
          {v.items.map((i) => { const h = p.hsn?.find((x) => x.lineNo === i.lineNo); return (
            <li key={i.id} className="py-2.5">
              <div className="flex justify-between gap-3"><span className="font-medium">{i.description}</span><span className="font-semibold">{inr(i.totalPaise)}</span></div>
              <p className="text-[0.8125rem] text-[var(--muted)]">{String(i.quantity)} × {inr(i.unitPricePaise)} · HSN {i.hsnCode ?? "—"}{p.hsn != null ? (h?.confirmed ? " (decided)" : " (not decided)") : ""} · GST {i.taxRateBp / 100}%</p>
            </li>); })}
        </ul>
        <div className="hidden overflow-x-auto md:block">
          <table className="w-full text-left text-[0.875rem]">
            <thead className="text-[0.8125rem] text-[var(--muted)]"><tr>{["#", "Item", "HSN", "HSN decided", "Qty", "Rate", "GST", "Before tax", "Tax", "Total"].map((h, k) => <th key={h} className={`h-10 pr-3 font-medium ${k >= 7 ? "text-right" : ""}`}>{h}</th>)}</tr></thead>
            <tbody>{v.items.map((i) => { const h = p.hsn?.find((x) => x.lineNo === i.lineNo); return (
              <tr key={i.id} className="h-12 border-t border-[var(--line)]"><td className="pr-3">{i.lineNo}</td><td className="pr-3">{i.description}</td><td className="pr-3">{i.hsnCode ?? "—"}</td><td className="pr-3">{p.hsn == null ? "—" : h?.confirmed ? "Yes" : "Not yet"}</td><td className="pr-3">{String(i.quantity)}</td><td className="pr-3">{inr(i.unitPricePaise)}</td><td className="pr-3">{i.taxRateBp / 100}%</td><td className="pr-3 text-right">{inr(i.taxablePaise)}</td><td className="pr-3 text-right">{inr(i.taxPaise)}</td><td className="text-right font-medium">{inr(i.totalPaise)}</td></tr>); })}</tbody>
          </table>
        </div>
      </Card>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader title="Where it came from" />
          {p.documents == null ? <NA what="Document detail" /> : p.documents.length === 0 ? <p className="text-[0.875rem] text-[var(--muted)]">Entered by hand, no photo or PDF.</p> : (
            <ul className="space-y-1.5 text-[0.875rem]">{p.documents.map((d) => (
              <li key={d.id}><Link className="inline-flex min-h-11 items-center font-medium text-[var(--brand)] underline-offset-2 hover:underline sm:min-h-0" href={`/ocr-upload/${d.id}`}>{d.fileName}</Link>
                <span className="block text-[0.8125rem] text-[var(--muted)]">Uploaded {shortDate(d.createdAt)} · {d.ocrJobs[0]?.results[0]?.confirmedAt ? `checked and confirmed ${shortDate(d.ocrJobs[0].results[0].confirmedAt)}` : "not confirmed yet"} · file fingerprint <code>{d.sha256.slice(0, 12)}…</code></span></li>
            ))}</ul>
          )}
        </Card>
        <Card>
          <CardHeader title="GSTIN check" />
          {p.gstin.value ? (
            <p className="text-[0.875rem]">{p.gstin.value} · {p.gstin.formatValid ? "format and check digit are right" : <span className="text-[var(--danger)]">format or check digit is wrong</span>}
              <span className="block text-[0.8125rem] text-[var(--muted)]">{p.gstin.lastCheck ? `Last checked ${shortDate(p.gstin.lastCheck.checkedAt)}: ${humanize(p.gstin.lastCheck.outcome)} via ${p.gstin.lastCheck.provider}${p.gstin.lastCheck.isMock ? " (test check, not an official verification)" : ""}` : "Never checked against the GST registry"}</span></p>
          ) : <p className="text-[0.875rem] text-[var(--muted)]">This bill has no GSTIN for the other party.</p>}
        </Card>
        <Card>
          <CardHeader title={sale ? "Buyer's answer" : "Seller's copy"} />
          {!p.shared ? <p className="text-[0.875rem] text-[var(--muted)]">Not shared on AccuLedger. This is your own record.</p> : (
            <div className="space-y-1.5 text-[0.875rem]">
              <p>{humanize(p.shared.status)} · shared {shortDate(p.shared.createdAt)}{p.shared.acceptedAt ? ` · accepted ${shortDate(p.shared.acceptedAt)}` : ""}<span className="block text-[0.8125rem] text-[var(--muted)]">Fingerprint of the shared copy <code>{p.shared.snapshotHash.slice(0, 12)}…</code></span></p>
              {p.visible.disputes ? (p.shared.cases.length ? <ul className="space-y-1">{p.shared.cases.map((c) => <li key={c.id}><Link className="font-medium text-[var(--brand)]" href={`/disputes/${c.id}`}>{humanize(c.category)}</Link> · {humanize(c.status)} · {shortDate(c.createdAt)}</li>)}</ul> : <p className="text-[0.8125rem] text-[var(--muted)]">No problems raised.</p>) : <NA what="Problem detail" />}
            </div>
          )}
        </Card>
        <Card>
          <CardHeader title="Checks worth a look" />
          {p.alerts == null ? <NA what="Check detail" /> : p.alerts.length === 0 ? <p className="text-[0.875rem] text-[var(--muted)]">No checks raised for this bill at the last scan.</p> : (
            <ul className="space-y-1.5">{p.alerts.map((a) => <li key={a.id} className="flex flex-wrap items-center gap-2 text-[0.875rem]"><SeverityBadge s={a.severity} /><Link className="font-medium text-[var(--brand)]" href={`/audit-intelligence/alerts/${a.id}`}>{a.title}</Link><span className="text-[0.8125rem] text-[var(--muted)]">{humanize(a.status)}{a.resolutionCode ? ` · ${humanize(a.resolutionCode)}` : ""}</span></li>)}</ul>
          )}
          <p className="mt-2 text-[0.75rem] text-[var(--muted)]">A check is a reason to look, not proof that anything is wrong.</p>
        </Card>
      </div>

      <details className="group rounded-xl border border-[var(--line)] bg-[var(--surface-0)] p-4 md:p-5">
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 font-semibold">
          <ShieldCheck size={18} aria-hidden className={intact ? "text-[var(--ok)]" : "text-[var(--danger)]"} />
          {intact ? "This record hasn't changed since it was saved" : fp?.recordedHash ? "This record differs from its last saved fingerprint" : "Proof this record hasn't changed"}
          <span className="ml-auto text-[0.8125rem] font-normal text-[var(--brand)] group-open:hidden">Show proof</span>
        </summary>
        <dl className="mt-3 grid grid-cols-1 gap-x-3 gap-y-1.5 text-[0.8125rem] sm:grid-cols-[12rem_1fr]">
          <Row k="Transaction ID" v={p.transaction?.txnNumber ?? p.transaction?.id ?? "—"} />
          <Row k="Record fingerprint" v={fp?.recordedHash ? (fp.matches ? `Matches saved copy v${fp.recordedVersion}` : "Does NOT match its last saved copy (changed outside the tracked path)") : "No saved copy yet (older bill, or not confirmed)"} />
          <Row k="Current hash" v={<code className="break-all">{fp?.currentHash ?? "—"}</code>} />
          <Row k="Change log chain" v={p.integrity.chain ? (p.integrity.chain.ok ? `Unbroken (${p.integrity.chain.checked} entries checked)` : `Broken: ${p.integrity.chain.reason}`) : "Not visible to you"} />
          <Row k="Sealed batches" v={p.integrity.proofs.length ? p.integrity.proofs.map((x) => `entry ${x.seq} in batch ${x.batch}: ${x.verified ? "verified" : "NOT verified"}`).join("; ") : "Not sealed in a batch yet"} />
          <Row k="Outside anchoring" v="None. No blockchain or timestamp-service anchor exists for this record." />
          <Row k="Fields covered" v={p.integrity.coveredFields} />
        </dl>
        <h3 className="mt-4 font-semibold">Every change to this bill</h3>
        {p.trail == null ? <NA what="The change log" /> : (
          <ol className="mt-2 max-h-96 space-y-1.5 overflow-y-auto text-[0.75rem]">{p.trail.map((t) => (
            <li key={t.id} className="border-t border-[var(--line)] pt-1.5"><span className="font-mono">#{String(t.seq)}</span> · {new Date(t.createdAt).toLocaleString("en-IN")} · {humanize(t.action.replaceAll(".", " "))} · {t.actorPersona ? t.actorPersona.toLowerCase() : "automatic"}
              <span className="block text-[var(--muted)]">hash <code>{t.hash.slice(0, 16)}…</code> ← previous <code>{t.prevHash.slice(0, 16)}…</code></span></li>
          ))}</ol>
        )}
      </details>
    </div>
  );
}
