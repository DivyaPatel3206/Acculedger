import Link from "next/link";
import { getCurrentActor } from "@/server/auth/session";
import { can } from "@/server/security/permissions";
import { listPayable, listPayments } from "@/server/payments/payment.service";
import { listCheques } from "@/server/payments/offline.service";
import { getPaymentProvider } from "@/server/payments/providers";
import { reconciliationSummary } from "@/server/automation/bank-statement.service";
import { ChequeActions, OfflinePaymentForm } from "@/components/forms/payment-forms";
import { ReversePaymentButton } from "@/components/forms/sync-forms";
import { BillChip } from "@/components/entity/chips";
import { SummaryCard } from "@/components/ui/card";
import { StatusPill } from "@/components/ui/status";
import { GoldenSplit, Layer, MoreDetails, Needs, Numbers, PageHeader, type Need } from "@/components/page-layout";
import { dueBadge, localDate } from "@/server/reminders/plan";
import { getEnv } from "@/lib/env";
import { humanize, inr, inrWords, shortDate } from "@/lib/format";

/**
 * Payments and bank (design spec): the passbook check (matches · bank only · books only) → entries to match, cheques to
 * clear, payments to review → open bills, recording a payment, cheques and the full history. Nothing is removed.
 */
function providerLabel() {
  try { const p = getPaymentProvider(); return p ? `${p.id} (${p.mode === "SIMULATED" ? "simulated, no money moves" : p.mode === "TEST" ? "test mode" : "LIVE"})` : "off"; } catch { return "not set up correctly"; }
}
const STATUS: Record<string, string> = { PENDING: "Pending", AUTHORIZED: "Approved, not yet taken", CAPTURED: "Paid", FAILED: "Failed", EXPIRED: "Expired unpaid", REVERSED: "Reversed", REFUNDED: "Refunded", MANUALLY_RECORDED: "Recorded" };
const th = "h-10 pr-3 text-left text-[0.8125rem] font-medium text-[var(--muted)]";

export default async function PaymentsPage() {
  const s = await getCurrentActor();
  const orgId = s?.actor.membership?.orgId;
  if (!s || !orgId || !can(s.actor, "payments:read", { orgId })) return <PageHeader title="Payments" sub="Your role does not include payments." />;
  const write = can(s.actor, "payments:write", { orgId });
  const [pays, cheques, receivable, payable, bank] = await Promise.all([
    listPayments(s.actor, orgId, undefined, 100), listCheques(s.actor, orgId),
    can(s.actor, "receivables:read", { orgId }) ? listPayable(s.actor, orgId, "SALES") : Promise.resolve([]),
    can(s.actor, "payables:read", { orgId }) ? listPayable(s.actor, orgId, "PURCHASE") : Promise.resolve([]),
    reconciliationSummary(s.actor, orgId),
  ]);
  const today = localDate(new Date(), getEnv().APP_TIMEZONE);
  const opts = [
    ...(can(s.actor, "receivables:write", { orgId }) ? receivable.map((i) => ({ id: i.id, label: `Received · ${i.number} · ${i.buyerName ?? ""} · open ${inr(i.outstandingPaise)}` })) : []),
    ...(can(s.actor, "payables:write", { orgId }) ? payable.map((i) => ({ id: i.id, label: `Paid · ${i.number} · ${i.sellerName ?? ""} · open ${inr(i.outstandingPaise)}` })) : []),
  ];
  const open = [...receivable.map((i) => ({ ...i, side: "IN" as const })), ...payable.map((i) => ({ ...i, side: "OUT" as const }))]
    .map((i) => ({ ...i, badge: dueBadge(today, i.dueDate?.toISOString().slice(0, 10) ?? null, i.outstandingPaise) }))
    .sort((a, b) => (a.dueDate?.getTime() ?? Infinity) - (b.dueDate?.getTime() ?? Infinity));
  const late = open.filter((i) => i.badge?.tone === "late");
  const toClear = cheques.filter((c) => c.status === "RECEIVED" || c.status === "DEPOSITED");
  const review = pays.filter((p) => p.reconciliation === "NEEDS_REVIEW");
  const n = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;

  const needs: Need[] = [];
  if (bank?.bankOnly.count) needs.push({ tone: "warn", title: `${n(bank.bankOnly.count, "bank entry", "bank entries")} to match`, line: `${inrWords(BigInt(bank.bankOnly.paise))} in your bank that is not in your books yet.`, href: "/payments/bank-statement#to-match", action: "Match entries" });
  if (late.length) needs.push({ tone: "danger", title: `${n(late.length, "bill")} overdue`, line: `${inrWords(late.reduce((a, i) => a + i.outstandingPaise, 0n))} still open past the due date.`, href: "#open", action: "See bills" });
  if (review.length) needs.push({ tone: "danger", title: `${n(review.length, "payment")} to check`, line: "The payment provider and your books disagree. Nothing was changed.", href: "/payments/reconciliation", action: "Check payments" });
  if (bank?.booksOnly.count) needs.push({ tone: "warn", title: `${n(bank.booksOnly.count, "payment")} not in the bank yet`, line: "Recorded in your books, but not seen in your passbook after 3 days.", href: "/payments/bank-statement", action: "See which" });
  if (toClear.length) needs.push({ tone: "warn", title: `${n(toClear.length, "cheque")} not cleared yet`, line: "A cheque counts as paid only once it clears.", href: "#cheques", action: "Update cheques" });

  return (
    <div className="space-y-gr-5">
      <PageHeader kicker="Money / Payments" title="Payments" sub="Money in and out, checked against your bank." action={{ label: "Open passbook check", href: "/payments/bank-statement" }} />

      <Layer id="pass-h" title="Passbook check" sub={bank ? `Bank entries from ${shortDate(bank.period.from)} to ${shortDate(bank.period.to)} compared with your books.` : undefined}>
        {bank ? (
          <Numbers>
            <SummaryCard label="Matches your books" value={String(bank.reconciled.count + bank.matchedByPerson)} context={`${bank.reconciled.count} automatically · ${bank.matchedByPerson} by a person`} href="/payments/bank-statement" linkLabel="See matches" />
            <SummaryCard label="Only in the bank" value={String(bank.bankOnly.count)} context={`${inr(bank.bankOnly.paise)} not in your books yet`} href="/payments/bank-statement#to-match" linkLabel="Match them" />
            <SummaryCard label="Only in your books" value={String(bank.booksOnly.count)} context={`${inr(bank.booksOnly.paise)} not in the bank after 3 days`} href="/payments/bank-statement" linkLabel="See which" />
          </Numbers>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3 border-y border-[var(--line)] py-gr-4">
            <p className="max-w-xl text-[0.9375rem] text-[var(--ink-2)]">Connect your bank account or import a statement, and every entry is checked against your books. Nothing is marked paid until you agree.</p>
            <Link href="/payments/bank-statement" className="inline-flex min-h-11 items-center border border-[var(--ink)] px-4 font-medium hover:bg-[var(--surface-1)]">Connect or import</Link>
          </div>
        )}
      </Layer>

      {/* Workflow (61.8%): open bills; context (38.2%): what needs you and the payment form. */}
      <GoldenSplit sideLabel="What needs you and recording a payment"
        main={<>
          <Layer id="open" title="Bills with money still open" sub="Soonest due first. Open a bill to see its money story.">
            {open.length === 0 ? <p className="text-[0.875rem] text-[var(--muted)]">Nothing outstanding.</p> : (
              <ul className="border-t-2 border-[var(--ink)]">
                {open.slice(0, 40).map((i) => {
                  const sid = i.transactions[0]?.sharedTransactionId;
                  return (
                    <li key={i.id} className="border-b border-[var(--line)] pb-1">
                      <BillChip id={i.id} kind={i.side === "IN" ? "SALES" : "PURCHASE"} number={i.number} party={i.side === "IN" ? i.buyerName : i.sellerName} amountPaise={i.outstandingPaise} status={i.paidPaise > 0n ? "PARTIALLY_PAID" : "ISSUED"} dueDate={i.dueDate} overdue={i.badge?.tone === "late"} className="border-0" />
                      <p className="flex flex-wrap gap-x-3 px-1 text-[0.75rem] text-[var(--muted)]">
                        <span>{i.side === "IN" ? "To collect" : "To pay"}{i.badge ? ` · ${i.badge.tone === "neutral" && i.dueDate ? `Due ${shortDate(i.dueDate)}` : i.badge.label}` : ""}</span>
                        {i.side === "OUT" && sid && <Link className="font-medium text-[var(--brand)]" href={`/shared/${sid}`}>Pay now</Link>}
                      </p>
                    </li>
                  );
                })}
              </ul>
            )}
            {open.length > 40 && <p className="text-[0.8125rem] text-[var(--muted)]">Showing the 40 due soonest of {open.length}. The full lists are on <Link className="font-medium text-[var(--brand)]" href="/sales?show=open#bills">Sales</Link> and <Link className="font-medium text-[var(--brand)]" href="/purchases?show=open#bills">Purchases</Link>.</p>}
          </Layer>
        </>}
        side={<>
          <Layer id="needs-h" title="What needs you">
            <Needs needs={needs} clearLine="Every bank entry matches, nothing is overdue and no cheque is waiting." />
          </Layer>
          {write && (
            <Layer id="rec-h" title="Record cash, a transfer or a cheque" sub="For Owners and Accountants. A cheque counts as paid only once it clears.">
              <div className="border-t-2 border-[var(--ink)] bg-[var(--surface-0)] p-4"><OfflinePaymentForm invoices={opts} /></div>
            </Layer>
          )}
        </>}
      />

      <Layer id="cheques" title="Cheques">
        {cheques.length === 0 ? <p className="text-[0.875rem] text-[var(--muted)]">No cheques recorded.</p> : (
          <div className="overflow-x-auto border-t-2 border-[var(--ink)]">
            <table className="w-full min-w-[640px] text-[0.875rem]">
              <thead><tr>{["Cheque", "Bank", "Date", "Bill", "Amount", "State", ""].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
              <tbody>{cheques.map((c) => (
                <tr key={c.id} className="h-12 border-t border-[var(--line)] align-middle">
                  <td className="pr-3">{c.chequeNumber}{c.drawerName ? ` · ${c.drawerName}` : ""}</td><td className="pr-3">{c.bankName}</td><td className="pr-3">{shortDate(c.chequeDate)}</td>
                  <td className="pr-3">{c.payment.invoice ? <Link className="inline-flex min-h-11 items-center font-medium text-[var(--brand)] underline-offset-2 hover:underline sm:min-h-0" href={`/passport/${c.payment.invoiceId}`}>{c.payment.invoice.number}</Link> : "—"}</td><td className="num pr-3">{inr(c.payment.amountPaise)}</td>
                  <td className="pr-3"><StatusPill tone={c.status === "CLEARED" ? "ok" : c.status === "BOUNCED" ? "danger" : c.status === "CANCELLED" ? "neutral" : "warn"}>{c.status === "RECEIVED" ? "Not deposited" : humanize(c.status)}</StatusPill>{c.bounceReason ? <span className="block text-[0.75rem] text-[var(--muted)]">{c.bounceReason}</span> : null}</td>
                  <td>{write && <ChequeActions chequeId={c.id} status={c.status} />}</td>
                </tr>))}
              </tbody>
            </table>
          </div>
        )}
      </Layer>

      <MoreDetails title="Payment history and settings" sub={`${pays.length} latest payments · online payments: ${providerLabel()}`}>
        <p className="text-[0.8125rem] text-[var(--muted)]">Online payments are marked paid only when the provider&apos;s verified confirmation arrives, never from a browser redirect.</p>
        <nav className="flex flex-wrap gap-x-4 text-[0.875rem]">
          <Link className="inline-flex min-h-11 items-center font-medium text-[var(--brand)]" href="/payments/reconciliation">Check online payments against the provider</Link>
          <Link className="inline-flex min-h-11 items-center font-medium text-[var(--brand)]" href="/payments/reminders">Payment reminders</Link>
          <Link className="inline-flex min-h-11 items-center font-medium text-[var(--brand)]" href="/payments/bank-statement">Bank and passbook check</Link>
        </nav>
        {pays.length === 0 ? <p className="text-[0.875rem] text-[var(--muted)]">No payments yet.</p> : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-[0.875rem]">
              <thead><tr>{["Date", "", "Bill", "How", "Amount", "State", "Source", ""].map((h, k) => <th key={k} className={th}>{h}</th>)}</tr></thead>
              <tbody>{pays.map((p) => (
                <tr key={p.id} className="h-12 border-t border-[var(--line)]">
                  <td className="pr-3">{shortDate(p.settledAt ?? p.receivedAt ?? p.createdAt)}</td><td className="pr-3">{p.direction === "IN" ? "Received" : "Paid"}</td>
                  <td className="pr-3">{p.invoice ? <Link className="inline-flex min-h-11 items-center font-medium text-[var(--brand)] underline-offset-2 hover:underline sm:min-h-0" href={`/passport/${p.invoice.id}`}>{p.invoice.number}</Link> : "—"}</td><td className="pr-3">{humanize(p.method)}</td>
                  <td className={`num pr-3 ${p.reversedAt ? "line-through" : ""}`}>{inr(p.amountPaise)}{p.unappliedPaise > 0n ? ` (${inr(p.unappliedPaise)} advance)` : ""}</td>
                  <td className="pr-3">{STATUS[p.status] ?? humanize(p.status)}{p.failureReason ? ` · ${p.failureReason}` : ""}{p.reconciliation === "NEEDS_REVIEW" ? " · to check" : ""}</td>
                  <td className="pr-3">{p.isManual ? `by hand${p.evidence ? `: ${p.evidence}` : p.reference ? `: ${p.reference}` : ""}` : p.provider ? `${p.provider}${p.checkoutMode === "SIMULATED" ? " (simulated)" : p.checkoutMode === "TEST" ? " (test)" : ""}` : "—"}</td>
                  <td>{write && p.status === "MANUALLY_RECORDED" && <ReversePaymentButton paymentId={p.id} />}</td>
                </tr>))}
              </tbody>
            </table>
          </div>
        )}
      </MoreDetails>
    </div>
  );
}
