import Link from "next/link";
import { ArrowRight, X } from "lucide-react";
import type { Actor } from "@/server/security/permissions";
import { can } from "@/server/security/permissions";
import { getPassport } from "@/server/integrity/integrity.service";
import { NotFoundDbError } from "@/server/db/pg-errors";
import { listBillLinks } from "@/server/billing/bill-link.service";
import { localDate } from "@/server/reminders/plan";
import { getEnv } from "@/lib/env";
import { buildMoneyStory, nextStep } from "@/lib/money-story";
import { MoneyStory } from "@/components/money-story";
import { StatusPill, statusOf } from "@/components/ui/status";
import { inr, shortDate } from "@/lib/format";

const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null);

/**
 * The detail drawer of the Sales and Purchases registers (38.2% column). Reads the same record as the bill page
 * (getPassport: permissions and row-level security apply), shows where the bill stands and its money story, and links
 * to the full record. Nothing here changes data; actions happen on the bill page.
 */
export async function BillDrawer({ actor, orgId, id, closeHref }: { actor: Actor; orgId: string; id: string; closeHref: string }) {
  if (!/^[0-9a-f-]{36}$/.test(id)) return null;
  let p;
  try { p = await getPassport(actor, orgId, id); } catch (e) { if (e instanceof NotFoundDbError) return <Gone closeHref={closeHref} />; throw e; }
  const v = p.invoice, sale = v.kind === "SALES";
  const open = v.totalPaise - v.paidPaise - v.creditedPaise;
  const today = localDate(new Date(), getEnv().APP_TIMEZONE);
  const due = v.dueDate ? iso(v.dueDate)!.slice(0, 10) : null;
  const overdue = !!due && due < today && open > 0n && !["CANCELLED", "VOID", "DRAFT"].includes(v.status);
  const st = p.shared?.status === "DISPUTED" ? statusOf("DISPUTED") : statusOf(v.status, { overdue });
  const canPay = can(actor, "payments:write", { orgId, date: v.issueDate });
  const canShare = sale && can(actor, "sales:write", { orgId, date: v.issueDate });
  const linkable = sale && !["DRAFT", "CANCELLED", "VOID"].includes(v.status);
  const links = linkable ? await listBillLinks(actor, orgId, v.id) : [];
  const lastLink = links.find((l) => !l.revokedAt) ?? null;
  const doc = p.documents?.[0] ?? null;
  const matched = (p.bankLines ?? []).filter((l) => l.paymentId && (l.status === "MATCHED" || l.status === "RECONCILED"));
  const steps = buildMoneyStory({
    today,
    invoice: { id: v.id, kind: v.kind, status: v.status, issueDate: iso(v.issueDate)!.slice(0, 10), dueDate: due, createdAt: iso(v.createdAt)!, source: v.source, totalPaise: v.totalPaise, paidPaise: v.paidPaise, creditedPaise: v.creditedPaise, buyerGstin: v.buyerGstin },
    document: doc ? { uploadedAt: iso(doc.createdAt)!, fileName: doc.fileName } : null,
    shared: p.shared ? { status: p.shared.status, sharedAt: iso(p.shared.createdAt)!, acceptedAt: iso(p.shared.acceptedAt) } : null,
    payments: p.payments ? p.payments.map((x) => ({ id: x.id, amountPaise: x.amountPaise, at: iso(x.receivedAt), status: x.status, reversed: !!x.reversedAt })) : null,
    bank: p.bankLines ? { matched: matched.map((l) => ({ paymentId: l.paymentId!, date: iso(l.txnDate)!.slice(0, 10) })), suggested: p.bankLines.filter((l) => l.status === "SUGGESTED").length } : null,
    can: { recordPayment: canPay, share: canShare },
    link: lastLink ? { sentAt: iso(lastLink.createdAt)!, viewedAt: iso(lastLink.firstViewedAt), response: lastLink.response as "ACCEPTED" | "PROBLEM" | null, respondedAt: iso(lastLink.respondedAt) } : null,
  });
  const next = nextStep(steps);
  const party = sale ? v.buyerName : v.sellerName;
  const gstin = sale ? v.buyerGstin : v.sellerGstin;
  return (
    <section aria-labelledby="drawer-h" className="al-enter space-y-gr-4 border-t-2 border-[var(--ink)] bg-[var(--surface-0)] p-gr-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="kicker">Selected bill / {sale ? "you sent" : "you received"}</p>
          <h2 id="drawer-h" className="figure mt-gr-1 truncate text-[1.25rem] font-medium leading-7">{v.number}</h2>
          <p className="truncate text-[0.875rem] text-[var(--ink-2)]">{party ?? "Unknown party"}{gstin ? <span className="ref text-[var(--muted)]"> · {gstin}</span> : null}</p>
        </div>
        <Link href={closeHref} scroll={false} className="grid h-11 w-11 shrink-0 place-items-center text-[var(--ink-2)] hover:bg-[var(--surface-1)] sm:h-9 sm:w-9" aria-label="Close the bill"><X size={18} aria-hidden /></Link>
      </div>
      <div className="flex flex-wrap items-end justify-between gap-3 border-y border-[var(--line)] py-gr-3">
        <div>
          <p className="kicker">{open > 0n && open < v.totalPaise ? "Still open" : "Total"}</p>
          <p className="figure text-[1.75rem] font-medium leading-9">{inr(open > 0n && open < v.totalPaise ? open : v.totalPaise)}</p>
        </div>
        <StatusPill tone={st.tone}>{st.label}</StatusPill>
      </div>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-gr-4 gap-y-gr-1 text-[0.875rem]">
        <dt className="text-[var(--muted)]">Issued</dt><dd>{shortDate(v.issueDate)}</dd>
        <dt className="text-[var(--muted)]">Due</dt><dd>{due ? <Link href={`/calendar?date=${due}`} className="inline-block py-2.5 underline decoration-[var(--line-strong)] underline-offset-4 hover:decoration-[var(--ink)] sm:py-0">{shortDate(due)}</Link> : "—"}</dd>
        <dt className="text-[var(--muted)]">Before GST</dt><dd className="figure">{inr(v.subtotalPaise)}</dd>
        <dt className="text-[var(--muted)]">GST</dt><dd className="figure">{inr(v.taxPaise)}</dd>
        <dt className="text-[var(--muted)]">Paid</dt><dd className="figure">{inr(v.paidPaise)}</dd>
        {v.creditedPaise > 0n && <><dt className="text-[var(--muted)]">Credit notes</dt><dd className="figure">{inr(v.creditedPaise)}</dd></>}
      </dl>
      {next && <p className="border-l-2 border-[var(--warn-line)] bg-[var(--warn-bg)] px-gr-3 py-gr-2 text-[0.875rem]"><span className="font-medium">Next: </span>{next.title}</p>}
      <MoneyStory steps={steps} invoiceId={v.id} canLink={canShare} vertical headingId="drawer-story-h" recordHref={`/passport/${v.id}#record-payment`} />
      <Link href={`/passport/${v.id}`} className="inline-flex min-h-11 items-center gap-1 text-[0.875rem] font-medium text-[var(--brand)] sm:min-h-10">Open the full record <ArrowRight size={14} aria-hidden /></Link>
    </section>
  );
}

function Gone({ closeHref }: { closeHref: string }) {
  return (
    <section className="border-t-2 border-[var(--ink)] p-gr-4">
      <p className="font-medium">This bill could not be opened.</p>
      <p className="text-[0.8125rem] text-[var(--ink-2)]">It may belong to another business, or your role may not include it.</p>
      <Link href={closeHref} className="mt-2 inline-flex min-h-11 items-center text-[0.875rem] font-medium text-[var(--brand)]">Close</Link>
    </section>
  );
}
