import Link from "next/link";
import { getCurrentActor } from "@/server/auth/session";
import { can } from "@/server/security/permissions";
import { financeView } from "@/server/payments/finance.service";
import { AckAlertButton, ChequeActions, RetryEventButton, ReviewActions } from "@/components/forms/payment-forms";
import { humanize, inr, shortDate } from "@/lib/format";

const REASON: Record<string, string> = {
  AMOUNT_MISMATCH: "Provider amount differs from the order", CURRENCY_MISMATCH: "Currency is not INR", ORDER_MISMATCH: "Event is for a different order",
  OVERPAID: "Paid more than the balance (excess held as advance)", REFUND_NEEDS_MANUAL_HANDLING: "Refund reported by provider", SECOND_CAPTURE_ON_ORDER: "Second capture on the same order",
  CAPTURE_AFTER_FINAL: "Capture after the payment was closed",
};
const why = (n: string | null) => (n ? REASON[n.split(/[: (]/)[0]] ?? n : "—");

export default async function ReconciliationPage() {
  const s = await getCurrentActor();
  const orgId = s?.actor.membership?.orgId;
  if (!s || !orgId || !can(s.actor, "payments:read", { orgId })) return <p className="text-[var(--ink-2)]">Your role does not include payments.</p>;
  const write = can(s.actor, "payments:write", { orgId });
  const v = await financeView(s.actor, orgId);
  const empty = !v.review.length && !v.stuck.length && !v.inbox.length && !v.cheques.length && !v.alerts.length && !v.failed.length;
  const sec = "rounded-xl border border-[var(--line)] bg-[var(--surface-0)] p-4 text-sm";
  return (
    <div className="max-w-5xl space-y-6">
      <div className="flex items-baseline justify-between"><h1 className="text-[1.625rem] font-semibold leading-8 tracking-[-0.015em]">Check online payments</h1><Link className="text-[0.875rem] font-medium text-[var(--brand)] underline-offset-2 hover:underline" href="/payments">Payments</Link></div>
      <p className="text-sm text-[var(--muted)]">Items here need a person. The payments job retries failed provider events and asks the provider about unfinished orders every run; anything it cannot settle stays here.</p>
      {empty && <p className={sec}>Nothing to check. Every online payment agrees with the provider.</p>}
      {v.alerts.length > 0 && (
        <section className={`${sec} border-[var(--danger-line)]`}><h2 className="mb-2 font-semibold text-[var(--danger-ink)]">Bounced cheques</h2>
          <ul className="space-y-2">{v.alerts.map((a) => <li key={a.id} className="flex flex-wrap justify-between gap-2"><span><b>{a.title}</b> · {a.detail} <span className="text-[var(--muted)]">({shortDate(a.createdAt)})</span></span>{write && <AckAlertButton alertId={a.id} />}</li>)}</ul>
        </section>
      )}
      {v.review.length > 0 && (
        <section className={sec}><h2 className="mb-2 font-semibold">Payments needing review</h2>
          <ul className="space-y-2">{v.review.map((p) => (
            <li key={p.id} className="border-t border-[var(--line)] pt-2">
              <p>{p.invoice?.number ?? "—"} · {inr(p.amountPaise)} · {humanize(p.method)} · {humanize(p.status)} · {p.provider ?? "manual"} {p.providerPaymentId ? `· ${p.providerPaymentId}` : ""}</p>
              <p className="text-[var(--warn-ink)]">{why(p.reconciliationNote)}</p>
              {write && <ReviewActions paymentId={p.id} canRecheck={!!p.providerOrderId} />}
            </li>))}
          </ul>
        </section>
      )}
      {v.stuck.length > 0 && (
        <section className={sec}><h2 className="mb-2 font-semibold">Unfinished online payments past expiry</h2>
          <ul className="space-y-2">{v.stuck.map((p) => (
            <li key={p.id} className="border-t border-[var(--line)] pt-2">
              <p>{p.invoice?.number ?? "—"} · {inr(p.amountPaise)} · {humanize(p.status)} · order {p.providerOrderId} · expired {shortDate(p.expiresAt)} · {p.syncAttempts} provider check(s)</p>
              {write && <ReviewActions paymentId={p.id} canRecheck />}
            </li>))}
          </ul>
        </section>
      )}
      {v.inbox.length > 0 && (
        <section className={sec}><h2 className="mb-2 font-semibold">Provider events not applied</h2>
          <table className="w-full text-left text-xs"><thead className="text-[var(--muted)]"><tr>{["Received", "Event", "Amount", "Status", "Attempts", "Last error", ""].map((h) => <th key={h} className="font-medium">{h}</th>)}</tr></thead>
            <tbody>{v.inbox.map((e) => (
              <tr key={e.id} className="border-t border-[var(--line)]"><td className="py-1">{new Date(e.receivedAt).toLocaleString("en-IN")}</td><td>{e.provider} · {e.eventType}</td><td>{e.amountPaise !== null ? inr(e.amountPaise) : "—"}</td><td>{humanize(e.status)}</td><td>{e.attempts}</td><td>{e.lastError ?? "—"}</td><td>{write && e.status === "FAILED" && <RetryEventButton eventId={e.id} />}</td></tr>))}
            </tbody>
          </table>
        </section>
      )}
      {v.cheques.length > 0 && (
        <section className={sec}><h2 className="mb-2 font-semibold">Cheques awaiting deposit or clearance</h2>
          <ul className="space-y-2">{v.cheques.map((c) => (
            <li key={c.id} className="flex flex-wrap justify-between gap-2 border-t border-[var(--line)] pt-2">
              <span>{c.chequeNumber} · {c.bankName} · dated {shortDate(c.chequeDate)} · {c.payment.invoice?.number ?? "—"} · {inr(c.payment.amountPaise)} · {c.status === "RECEIVED" ? "not deposited" : `deposited ${shortDate(c.depositedAt)}`}</span>
              {write && <ChequeActions chequeId={c.id} status={c.status} />}
            </li>))}
          </ul>
        </section>
      )}
      {v.failed.length > 0 && (
        <section className={sec}><h2 className="mb-2 font-semibold">Failed payments (last 30 days)</h2>
          <ul className="space-y-1">{v.failed.map((p) => <li key={p.id}>{shortDate(p.createdAt)} · {p.invoice?.number ?? "—"} · {inr(p.amountPaise)} · {humanize(p.method)} · {p.failureCode}{p.failureReason ? `: ${p.failureReason}` : ""}</li>)}</ul>
        </section>
      )}
    </div>
  );
}
