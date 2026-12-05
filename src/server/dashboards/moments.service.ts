import "server-only";
import { withTenant } from "@/server/db/tenant";
import { can, type Actor } from "@/server/security/permissions";
import { ctxFor } from "@/server/services/business-profile.service";
import { allClear, startChecklist } from "@/lib/moments";

/** Home moments (Phase 3): the start checklist and last month's all-clear. Read-only; each fact needs its own permission. */
export async function homeMoments(actor: Actor, orgId: string, today: string) {
  const may = (p: Parameters<typeof can>[1]) => can(actor, p, { orgId });
  const y = Number(today.slice(0, 4)), m = Number(today.slice(5, 7));
  const from = new Date(Date.UTC(m === 1 ? y - 1 : y, m === 1 ? 11 : m - 2, 1)), to = new Date(Date.UTC(y, m - 1, 1));
  const month = from.toISOString().slice(0, 7);
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const [customers, links, shared, accountants, engagements, bankLines, bankOpen, gstChecks] = await Promise.all([
      may("parties:read") ? tx.customer.count({ where: { orgId } }) : null,
      may("sales:read") ? tx.billLink.count({ where: { orgId } }) : null,
      may("sales:read") ? tx.sharedTransaction.count({ where: { sellerOrgId: orgId } }) : null,
      may("members:read") ? tx.membership.count({ where: { orgId, role: "ACCOUNTANT" } }) : null,
      may("audit_engagements:read") ? tx.auditEngagement.count({ where: { orgId, status: "ACTIVE" } }) : null,
      may("payments:read") ? tx.bankStatementLine.count({ where: { orgId, txnDate: { gte: from, lt: to } } }) : null,
      may("payments:read") ? tx.bankStatementLine.count({ where: { orgId, txnDate: { gte: from, lt: to }, status: { in: ["UNMATCHED", "SUGGESTED"] } } }) : null,
      may("gst:read") ? tx.invoice.count({ where: { orgId, issueDate: { gte: from, lt: to }, taxReviewRequired: true, status: { notIn: ["CANCELLED", "VOID", "DRAFT"] } } }) : null,
    ]);
    const checklist = startChecklist({ customers, billsSent: links === null ? null : links + (shared ?? 0), accountants: accountants === null ? null : accountants + (engagements ?? 0) });
    const clear = bankLines !== null && bankOpen !== null && gstChecks !== null ? allClear({ month, bankLines, bankOpen, gstChecks }) : null;
    return { checklist, clear };
  });
}
