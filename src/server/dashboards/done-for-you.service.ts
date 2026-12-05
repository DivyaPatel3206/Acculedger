import "server-only";
import { withTenant } from "@/server/db/tenant";
import { can, type Actor } from "@/server/security/permissions";
import { ctxFor } from "@/server/services/business-profile.service";
import { SYSTEM_USER_ID } from "@/server/auth/system";
import type { DoneBill, DoneEvent } from "@/lib/done-for-you";

/**
 * What the automation did in the last `days` days, for the Home "Done for you" feed. Read-only.
 * Each kind of event is shown only to people who may see that kind of record; row-level security applies too.
 */
export async function doneForYou(actor: Actor, orgId: string, now = new Date(), days = 7): Promise<DoneEvent[] | null> {
  const may = (p: Parameters<typeof can>[1]) => can(actor, p, { orgId });
  const sales = may("sales:read"), purchases = may("purchases:read"), pay = may("payments:read"), recv = may("receivables:read");
  if (!sales && !purchases && !pay && !recv) return null;
  const since = new Date(now.getTime() - days * 86_400_000);
  const kindOk = (k: string) => (k === "SALES" ? sales : purchases);
  const billSel = { id: true, kind: true, number: true, buyerName: true, sellerName: true, totalPaise: true, status: true } as const;
  type B = { id: string; kind: "SALES" | "PURCHASE"; number: string; buyerName: string | null; sellerName: string | null; totalPaise: bigint; status: string };
  const asBill = (b: B): DoneBill => ({ id: b.id, kind: b.kind, number: b.number, party: b.kind === "SALES" ? b.buyerName : b.sellerName, totalPaise: b.totalPaise, status: b.status });

  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const out: DoneEvent[] = [];
    const audits = await tx.auditLog.findMany({
      where: { orgId, createdAt: { gte: since }, action: { in: ["invoice.auto_confirmed", "shared.auto_accepted"] } },
      orderBy: { createdAt: "desc" }, take: 20, select: { action: true, entityId: true, createdAt: true },
    });
    const confirmedIds = audits.filter((a) => a.action === "invoice.auto_confirmed" && a.entityId).map((a) => a.entityId!);
    const bills = confirmedIds.length ? await tx.invoice.findMany({ where: { orgId, id: { in: confirmedIds } }, select: billSel }) : [];
    for (const a of audits) {
      if (a.action === "invoice.auto_confirmed") {
        const b = bills.find((x) => x.id === a.entityId);
        if (b && kindOk(b.kind)) out.push({ type: "confirmed", at: a.createdAt.toISOString(), bill: asBill(b as B) });
      } else if (purchases && a.entityId) {
        const sh = await tx.sharedTransaction.findFirst({ where: { id: a.entityId }, select: { canonicalNumber: true, sellerOrg: { select: { name: true } }, buyerTransaction: { select: { invoice: { select: billSel } } } } });
        if (sh) out.push({ type: "accepted", at: a.createdAt.toISOString(), number: sh.buyerTransaction?.invoice?.number ?? sh.canonicalNumber, supplier: sh.sellerOrg?.name ?? null, bill: sh.buyerTransaction?.invoice ? asBill(sh.buyerTransaction.invoice as B) : null });
      }
    }
    if (pay) {
      const lines = await tx.bankStatementLine.findMany({
        where: { orgId, status: "RECONCILED", decidedBy: SYSTEM_USER_ID, decidedAt: { gte: since } },
        orderBy: { decidedAt: "desc" }, take: 10, select: { id: true, amountPaise: true, description: true, decidedAt: true, paymentId: true },
      });
      const pays = lines.length ? await tx.payment.findMany({ where: { orgId, id: { in: lines.map((l) => l.paymentId!).filter(Boolean) } }, select: { id: true, invoice: { select: billSel } } }) : [];
      const undo = may("payments:write");
      for (const l of lines) {
        const inv = pays.find((p) => p.id === l.paymentId)?.invoice ?? null;
        out.push({ type: "matched", at: l.decidedAt!.toISOString(), lineId: l.id, amountPaise: l.amountPaise, narration: l.description, canUndo: undo, bill: inv && kindOk(inv.kind) ? asBill(inv as B) : null });
      }
      const fetched = await tx.bankStatementImport.findMany({ where: { orgId, importedAt: { gte: since }, connectionId: { not: null }, lineCount: { gt: 0 } }, orderBy: { importedAt: "desc" }, take: 3, select: { id: true, importedAt: true, lineCount: true } });
      for (const f of fetched) {
        const matched = await tx.bankStatementLine.count({ where: { orgId, importId: f.id, status: "RECONCILED", decidedBy: SYSTEM_USER_ID } });
        out.push({ type: "fetched", at: f.importedAt.toISOString(), lines: f.lineCount, matched });
      }
    }
    if (recv && sales) {
      const sent = await tx.paymentReminder.findMany({
        where: { orgId, status: "SENT", sentAt: { gte: since }, kind: { not: null } }, // automatic schedule (kind = BEFORE_n | DUE | OVERDUE_k)
        orderBy: { sentAt: "desc" }, take: 10, select: { sentAt: true, channel: true, kind: true, invoice: { select: billSel } },
      });
      for (const r of sent) out.push({ type: "reminded", at: r.sentAt!.toISOString(), channel: r.channel, kind: r.kind, bill: asBill(r.invoice as B) });
    }
    return out;
  });
}
