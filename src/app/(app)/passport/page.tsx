import Link from "next/link";
import { getCurrentActor } from "@/server/auth/session";
import { orgOf } from "@/server/auth/scope";
import { can } from "@/server/security/permissions";
import { withTenant } from "@/server/db/tenant";
import { ctxFor } from "@/server/services/business-profile.service";
import { humanize, inr, shortDate } from "@/lib/format";

export default async function PassportIndex({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const s = await getCurrentActor();
  const orgId = s ? orgOf(s.actor) : null;
  if (!s || !orgId) return <p>Sign in to a business first.</p>;
  const kinds = [...(can(s.actor, "sales:read", { orgId }) ? ["SALES" as const] : []), ...(can(s.actor, "purchases:read", { orgId }) ? ["PURCHASE" as const] : [])];
  if (!kinds.length) return <p className="text-[var(--ink-2)]">Your role does not include transactions.</p>;
  const { q } = await searchParams;
  const e = s.actor.persona === "AUDITOR" ? s.actor.engagement : undefined;
  const rows = await withTenant(ctxFor(s.actor, orgId), (tx) => tx.invoice.findMany({
    where: { orgId, kind: { in: kinds }, ...(q ? { number: { contains: q.slice(0, 40), mode: "insensitive" } } : {}), ...(e ? { issueDate: { gte: e.periodStart, lte: e.periodEnd } } : {}) },
    orderBy: { issueDate: "desc" }, take: 50, select: { id: true, kind: true, number: true, status: true, issueDate: true, totalPaise: true, buyerName: true, sellerName: true },
  }));
  return (
    <div className="max-w-5xl space-y-4">
      <h1 className="text-[1.625rem] font-semibold leading-8 tracking-[-0.015em]">Transaction passports</h1>
      <p className="text-sm text-[var(--muted)]">One view per transaction: parties, items, GST, payment, OCR/review, GSTIN/HSN state, buyer confirmation and disputes, risk checks, audit trail and integrity verification.</p>
      <form method="get" className="flex gap-2 text-sm"><label className="sr-only" htmlFor="q">Invoice number</label><input id="q" name="q" defaultValue={q} placeholder="Invoice number" className="rounded border border-[var(--line)] px-2 py-1" /><button className="rounded-md bg-[var(--accent)] px-3 py-1 text-[var(--accent-ink)]">Search</button></form>
      <ul className="divide-y divide-[var(--line)] rounded-xl border border-[var(--line)] bg-[var(--surface-0)] text-sm">
        {rows.length === 0 && <li className="p-3 text-[var(--muted)]">No transactions found.</li>}
        {rows.map((r) => <li key={r.id} className="flex flex-wrap justify-between gap-2 p-3"><Link className="font-medium text-[var(--brand)] underline-offset-2 hover:underline" href={`/passport/${r.id}`}>{r.kind === "SALES" ? "Sale" : "Purchase"} {r.number}</Link><span className="text-[var(--muted)]">{(r.kind === "SALES" ? r.buyerName : r.sellerName) ?? "—"} · {shortDate(r.issueDate)} · {inr(r.totalPaise)} · {humanize(r.status)}</span></li>)}
      </ul>
    </div>
  );
}
