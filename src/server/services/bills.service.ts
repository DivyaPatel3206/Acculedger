import "server-only";
import { withTenant } from "@/server/db/tenant";
import { assertCan, type Actor } from "@/server/security/permissions";
import { ctxFor } from "./business-profile.service";
import { recordAudit } from "./audit.service";
import { monthStart, OPEN_STATUSES, type BillFilter } from "@/lib/bill-filter";

export const PAGE_SIZE = 30;
export type BillRow = { id: string; number: string; party: string | null; totalPaise: bigint; openPaise: bigint; status: string; issueDate: Date; dueDate: Date | null; overdue: boolean; disputed: boolean };

/**
 * Bills for the Sales or Purchases list (read-only). An auditor sees only the engagement period, and the view is logged,
 * as with listInvoices. Counts are for the filter row.
 */
export async function billList(actor: Actor, orgId: string, kind: "SALES" | "PURCHASE", show: BillFilter, page: number, today: string) {
  assertCan(actor, kind === "SALES" ? "sales:read" : "purchases:read", { orgId });
  const e = actor.persona === "AUDITOR" ? actor.engagement : undefined;
  const todayD = new Date(`${today}T00:00:00Z`), month = new Date(`${monthStart(today)}T00:00:00Z`);
  const base = { orgId, kind, ...(e ? { issueDate: { gte: e.periodStart, lte: e.periodEnd } } : {}) };
  const open = { status: { in: [...OPEN_STATUSES] } };
  const overdue = { ...open, dueDate: { lt: todayD } };
  const where = {
    all: base,
    open: { ...base, ...open },
    overdue: { ...base, ...overdue },
    paid: { ...base, status: "PAID" as const },
    month: { ...base, issueDate: { ...(e ? { lte: e.periodEnd } : {}), gte: e && e.periodStart > month ? e.periodStart : month } },
  }[show];
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const [rows, all, openN, overdueN, paidN, monthN, monthSum] = await Promise.all([
      tx.invoice.findMany({
        where, orderBy: [{ issueDate: "desc" }, { number: "desc" }], skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE + 1,
        select: { id: true, number: true, buyerName: true, sellerName: true, totalPaise: true, paidPaise: true, creditedPaise: true, status: true, issueDate: true, dueDate: true,
          transactions: { select: { shared: { select: { status: true } } }, take: 1 } },
      }),
      tx.invoice.count({ where: base }), tx.invoice.count({ where: { ...base, ...open } }), tx.invoice.count({ where: { ...base, ...overdue } }),
      tx.invoice.count({ where: { ...base, status: "PAID" } }), tx.invoice.count({ where: { ...base, issueDate: { gte: month } } }),
      tx.invoice.aggregate({ where: { ...base, issueDate: { gte: month }, status: { notIn: ["CANCELLED", "VOID", "DRAFT"] } }, _sum: { totalPaise: true }, _count: true }),
    ]);
    if (e) await recordAudit(tx, { orgId, actor, action: "audit.invoices_viewed", entityType: "invoice", after: { count: Math.min(rows.length, PAGE_SIZE), kind, show } });
    const list: BillRow[] = rows.slice(0, PAGE_SIZE).map((r) => {
      const left = r.totalPaise - r.paidPaise - r.creditedPaise;
      return {
        id: r.id, number: r.number, party: kind === "SALES" ? r.buyerName : r.sellerName, totalPaise: r.totalPaise, openPaise: left > 0n ? left : 0n, status: r.status,
        issueDate: r.issueDate, dueDate: r.dueDate, overdue: !!r.dueDate && r.dueDate < todayD && (OPEN_STATUSES as readonly string[]).includes(r.status),
        disputed: r.transactions[0]?.shared?.status === "DISPUTED",
      };
    });
    return { rows: list, hasMore: rows.length > PAGE_SIZE, counts: { all, open: openN, overdue: overdueN, paid: paidN, month: monthN }, month: { totalPaise: monthSum._sum.totalPaise ?? 0n, count: monthSum._count } };
  });
}
