import { notFound } from "next/navigation";
import { getCurrentActor } from "@/server/auth/session";
import { getSharedDetail } from "@/server/sync/sync.service";
import { CaseActions, RespondPanel } from "@/components/forms/sync-forms";
import { PayNow } from "@/components/forms/pay-now";
import { buyerBalance, payerPayments } from "@/server/payments/checkout.service";
import { dueBadge, localDate } from "@/server/reminders/plan";
import { can } from "@/server/security/permissions";
import { Badge } from "@/components/ui/badge";
import { STATUS_TEXT } from "@/components/shared-list";
import { humanize, inr, shortDate } from "@/lib/format";

const EVENT_TEXT: Record<string, string> = {
  OPENED: "Dispute opened", COMMENT: "Comment", EVIDENCE: "Evidence added", SELLER_REJECTED: "Seller kept the original invoice",
  CREDIT_NOTE_ISSUED: "Seller issued a credit note", INVOICE_CANCELLED: "Seller cancelled the invoice", BUYER_REOPENED: "Buyer reopened the dispute",
  BUYER_WITHDREW: "Buyer withdrew the dispute", RESOLUTION_ACCEPTED: "Buyer accepted the resolution",
};

export default async function SharedPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const s = await getCurrentActor();
  if (!s || !/^[0-9a-f-]{36}$/.test(id)) notFound();
  const d = await getSharedDetail(s.actor, id, s.actor.membership?.orgId ?? null).catch(() => null);
  if (!d) notFound();
  const sn = d.snapshot;
  const orgId = s.actor.membership?.orgId ?? null;
  const buyerCanPay = d.side === "BUYER" && (orgId ? can(s.actor, "payments:write", { orgId }) && can(s.actor, "payables:write", { orgId }) : s.actor.persona === "CUSTOMER");
  const [bal, myPays] = d.side === "BUYER" ? await Promise.all([buyerBalance(s.actor, orgId, d.id), payerPayments(s.actor, orgId, d.id)]) : [null, []];
  const badge = bal?.outstandingPaise != null ? dueBadge(localDate(new Date()), bal.dueDate, bal.outstandingPaise) : null;
  const interState = BigInt(sn.igstPaise) > 0n;
  const credited = d.credits.taxablePaise + d.credits.cgstPaise + d.credits.sgstPaise + d.credits.igstPaise;
  return (
    <div className="max-w-4xl space-y-6">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-[1.625rem] font-semibold leading-8 tracking-[-0.015em]">Invoice {sn.invoiceNumber}</h1>
        <Badge tone={d.status === "DISPUTED" ? "demo" : "neutral"}>{STATUS_TEXT[d.status]}</Badge>
        <span className="text-sm text-[var(--muted)]">{d.canonicalNumber} · {humanize(d.relationship)} · you are the {d.side.toLowerCase()}</span>
      </div>

      <section aria-label="Invoice as issued by the seller" className="rounded-xl border border-[var(--line)] bg-[var(--surface-0)] p-4 text-sm">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div><p className="text-[var(--muted)]">Supplier</p><p className="font-medium">{sn.supplier.name ?? "—"}</p><p>GSTIN {sn.supplier.gstin ?? "—"}</p></div>
          <div><p className="text-[var(--muted)]">Buyer</p><p className="font-medium">{sn.buyer.name ?? "—"}</p><p>GSTIN {sn.buyer.gstin ?? "—"}</p></div>
          <div><p className="text-[var(--muted)]">Invoice date / due</p><p>{shortDate(sn.invoiceDate)} / {shortDate(sn.dueDate)}</p></div>
          <div><p className="text-[var(--muted)]">Buyer matched by</p><p>{d.matchMethod === "GSTIN_EXACT+DIRECTORY_LINK" ? "Exact GSTIN + seller's explicit link" : "Consumer account linked by the seller"}{d.buyerVerificationState && d.buyerVerificationState !== "PROVIDER_VERIFIED" ? " (GSTIN not provider-verified)" : ""}</p></div>
        </div>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left">
            <thead className="text-[var(--muted)]"><tr>{["#", "Description", "HSN", "Qty", "Rate", "GST %", "Taxable", "Tax", "Total"].map((h) => <th key={h} className="py-1 pr-2 font-medium">{h}</th>)}</tr></thead>
            <tbody>
              {sn.items.map((it) => (
                <tr key={it.lineNo} className="border-t border-[var(--line)]">
                  <td className="py-1 pr-2">{it.lineNo}</td><td className="pr-2">{it.description}</td><td className="pr-2">{it.hsn ?? "—"}</td>
                  <td className="pr-2">{Number(it.quantity)} {it.unit ?? ""}</td><td className="pr-2 tabular-nums">{inr(it.unitPricePaise)}</td><td className="pr-2">{it.taxRateBp / 100}%</td>
                  <td className="pr-2 tabular-nums">{inr(it.taxablePaise)}</td><td className="pr-2 tabular-nums">{inr(it.taxPaise)}</td><td className="tabular-nums">{inr(it.totalPaise)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <dl className="mt-3 grid max-w-sm grid-cols-2 gap-x-4 gap-y-1 sm:ml-auto">
          <dt>Taxable + other charges</dt><dd className="text-right tabular-nums">{inr(sn.subtotalPaise)}</dd>
          <dt>CGST</dt><dd className="text-right tabular-nums">{inr(sn.cgstPaise)}</dd>
          <dt>SGST/UTGST</dt><dd className="text-right tabular-nums">{inr(sn.sgstPaise)}</dd>
          <dt>IGST</dt><dd className="text-right tabular-nums">{inr(sn.igstPaise)}</dd>
          <dt className="font-semibold">Total</dt><dd className="text-right font-semibold tabular-nums">{inr(sn.totalPaise)}</dd>
          {credited > 0n && <><dt>Credit notes</dt><dd className="text-right tabular-nums">−{inr(credited)}</dd></>}
        </dl>
        {d.acceptedAt && <p className="mt-3 text-[var(--muted)]">Accepted {shortDate(d.acceptedAt)}.</p>}
      </section>

      {d.side === "BUYER" && bal && (
        <section aria-label="Balance" className="space-y-2 rounded-xl border border-[var(--line)] bg-[var(--surface-0)] p-4 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-semibold">Current balance</h2>
            {bal.outstandingPaise != null && <span className="tabular-nums">{inr(bal.outstandingPaise)}</span>}
            {badge && <span className={`rounded px-2 py-0.5 text-xs ${badge.tone === "late" ? "bg-[var(--danger-bg)] text-[var(--danger-ink)]" : badge.tone === "warn" ? "bg-[var(--warn-bg)] text-[var(--warn-ink)]" : "bg-[var(--line)]"}`}>{badge.label}</span>}
          </div>
          {myPays.length > 0 && (
            <table className="w-full text-left text-xs">
              <thead className="text-[var(--muted)]"><tr>{["Started", "Method", "Amount", "Status", ""].map((h) => <th key={h} className="font-medium">{h}</th>)}</tr></thead>
              <tbody>{myPays.map((p) => (
                <tr key={p.id} className="border-t border-[var(--line)]">
                  <td className="py-1">{new Date(p.createdAt).toLocaleString("en-IN")}</td><td>{humanize(p.method)}</td><td className="tabular-nums">{inr(p.amountPaise)}</td>
                  <td>{p.status === "CAPTURED" ? "Paid (confirmed by provider)" : p.status === "PENDING" && p.callbackVerifiedAt ? "Processing: awaiting provider confirmation" : humanize(p.status)}{p.failureReason ? ` · ${p.failureReason}` : ""}</td>
                  <td>{p.checkoutMode === "SIMULATED" ? <span className="rounded bg-[var(--warn-bg)] px-1 text-[var(--warn-ink)]">simulated</span> : p.checkoutMode === "TEST" ? <span className="rounded bg-[var(--line)] px-1">test mode</span> : null}</td>
                </tr>))}
              </tbody>
            </table>
          )}
        </section>
      )}
      {d.side === "BUYER" && d.status === "ACCEPTED" && buyerCanPay && bal?.outstandingPaise != null && bal.outstandingPaise > 0n && (
        <PayNow sharedId={d.id} outstandingPaise={Number(bal.outstandingPaise)} invoiceNumber={sn.invoiceNumber} />
      )}

      {d.canRespond && <RespondPanel sharedId={d.id} hash={d.snapshotHash} items={sn.items.map((i) => ({ lineNo: i.lineNo, description: i.description, quantity: i.quantity }))} />}

      {d.cases.map((c) => (
        <section key={c.id} aria-label="Discrepancy case" className="space-y-3 rounded-xl border border-[var(--line)] bg-[var(--surface-0)] p-4 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-semibold">Dispute: {c.categoryLabel}</h2>
            <Badge>{humanize(c.status)}</Badge>
            {c.outcome && <Badge tone="off">{humanize(c.outcome)}</Badge>}
            {(c.status === "OPEN" || c.status === "AWAITING_BUYER") && <span className="text-[var(--muted)]">Next step: {c.responsibleParty.toLowerCase()}</span>}
          </div>
          <p>{c.reason}</p>
          {c.differences.length > 0 && (
            <table className="w-full max-w-lg text-left">
              <thead className="text-[var(--muted)]"><tr><th className="font-medium">Field</th><th className="font-medium">Seller&apos;s invoice</th><th className="font-medium">Buyer says</th></tr></thead>
              <tbody>{c.differences.map((x) => <tr key={x.field} className="border-t border-[var(--line)]"><td className="py-1">{x.field}</td><td>{x.seller}</td><td>{x.buyer}</td></tr>)}</tbody>
            </table>
          )}
          {c.evidence.length > 0 && (
            <div><p className="text-[var(--muted)]">Evidence</p><ul className="list-disc pl-5">{c.evidence.map((e, i) => <li key={i}>{e.label} <span className="text-[var(--muted)]">({e.side.toLowerCase()}, {shortDate(e.addedAt)})</span></li>)}</ul></div>
          )}
          <ol className="space-y-1 border-l-2 border-[var(--line)] pl-3">
            {c.events.map((e) => (
              <li key={e.id}>
                <span className="font-medium">{EVENT_TEXT[e.kind] ?? humanize(e.kind)}</span> <span className="text-[var(--muted)]">· {e.actorSide.toLowerCase()} · {new Date(e.createdAt).toLocaleString("en-IN")}</span>
                {e.kind === "CREDIT_NOTE_ISSUED" && e.data ? <span> · {inr((e.data as { totalPaise: number }).totalPaise)}</span> : null}
                {e.body && <p className="whitespace-pre-wrap">{e.body}</p>}
              </li>
            ))}
          </ol>
          <CaseActions sharedId={d.id} caseId={c.id} actions={c.actions} interState={interState} />
        </section>
      ))}
    </div>
  );
}
