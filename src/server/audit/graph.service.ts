import "server-only";
import { withTenant } from "@/server/db/tenant";
import { assertCan, can, type Actor } from "@/server/security/permissions";
import { ctxFor } from "@/server/services/business-profile.service";
import { buildGraph, type EdgeTxn } from "./graph";

export const GRAPH_MAX_TXNS = 1500;
const SEV = ["CRITICAL", "HIGH", "MEDIUM", "LOW", "INFO"];

/**
 * Ego graph for the viewer's organization: its OWN invoices (as seller or buyer) to direct counterparties.
 * Bounded (≤ 1500 invoices, ≤ 40 counterparties, ≤ 25 transactions per edge). Counterparty labels come from the
 * viewer's own invoice/party records, so no other organization's customers or suppliers are ever revealed.
 * Auditors: engagement org, period and sales/purchases scopes only.
 */
export async function loadGraph(actor: Actor, orgId: string, f: { from?: string; to?: string; flaggedOnly?: boolean } = {}) {
  assertCan(actor, "risk:read", { orgId });
  const kinds = [...(can(actor, "sales:read", { orgId }) ? ["SALES" as const] : []), ...(can(actor, "purchases:read", { orgId }) ? ["PURCHASE" as const] : [])];
  const e = actor.persona === "AUDITOR" ? actor.engagement : undefined;
  const from = f.from ? new Date(`${f.from}T00:00:00Z`) : new Date(Date.now() - 365 * 86_400_000);
  const to = f.to ? new Date(`${f.to}T00:00:00Z`) : new Date();
  const gte = e && e.periodStart > from ? e.periodStart : from, lte = e && e.periodEnd < to ? e.periodEnd : to;
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const org = await tx.organization.findFirst({ where: { id: orgId }, select: { id: true, name: true } });
    if (!kinds.length) return { ...buildGraph({ id: orgId, label: org?.name ?? "This business" }, []), truncatedTxns: false, kinds, range: { from: gte.toISOString().slice(0, 10), to: lte.toISOString().slice(0, 10) } };
    const rows = await tx.invoice.findMany({
      where: { orgId, kind: { in: kinds }, status: { in: ["ISSUED", "PARTIALLY_PAID", "PAID"] }, issueDate: { gte, lte } },
      orderBy: { issueDate: "desc" }, take: GRAPH_MAX_TXNS + 1,
      select: { id: true, kind: true, number: true, issueDate: true, status: true, totalPaise: true, taxPaise: true, paidPaise: true, creditedPaise: true, buyerName: true, sellerName: true, buyerGstin: true, sellerGstin: true,
        customerId: true, supplierId: true, customer: { select: { name: true } }, supplier: { select: { name: true } },
        sharedAsSeller: { select: { status: true } }, transactions: { select: { id: true, shared: { select: { status: true } } }, take: 1 } },
    });
    const truncatedTxns = rows.length > GRAPH_MAX_TXNS;
    const list = rows.slice(0, GRAPH_MAX_TXNS);
    const alerts = list.length ? await tx.riskAlert.groupBy({ by: ["entityId", "severity"], where: { orgId, entityType: "invoice", entityId: { in: list.map((r) => r.id) }, status: { in: ["OPEN", "INVESTIGATING", "ACKNOWLEDGED"] } }, _count: { _all: true } }) : [];
    const am = new Map<string, { n: number; sev: string | null }>();
    for (const a of alerts) { const c = am.get(a.entityId!) ?? { n: 0, sev: null }; c.n += a._count._all; if (c.sev == null || SEV.indexOf(a.severity) < SEV.indexOf(c.sev)) c.sev = a.severity; am.set(a.entityId!, c); }
    const txns: EdgeTxn[] = list.map((r) => {
      const shared = r.sharedAsSeller?.status ?? r.transactions[0]?.shared?.status ?? null;
      const name = r.kind === "SALES" ? r.customer?.name ?? r.buyerName : r.supplier?.name ?? r.sellerName;
      const gstin = r.kind === "SALES" ? r.buyerGstin : r.sellerGstin;
      const key = (r.kind === "SALES" ? r.customerId : r.supplierId) ?? (gstin ? `gstin:${gstin}` : `name:${(name ?? "unknown").trim().toLowerCase()}`);
      const open = r.totalPaise - r.paidPaise - r.creditedPaise;
      return {
        id: r.transactions[0]?.id ?? r.id, invoiceId: r.id, invoiceNumber: r.number, direction: r.kind === "SALES" ? "OUT" : "IN", counterpartyKey: key, counterpartyLabel: name ?? "Unknown party",
        counterpartyKind: shared ? "PLATFORM_BUSINESS" : "PARTY", totalPaise: r.totalPaise, taxPaise: r.taxPaise, date: r.issueDate.toISOString().slice(0, 10), status: r.status,
        paymentStatus: open <= 0n ? "PAID" : r.paidPaise > 0n ? "PARTIALLY_PAID" : "UNPAID",
        confirmation: shared === "ACCEPTED" ? "CONFIRMED" : shared === "PENDING_BUYER" ? "PENDING" : shared === "DISPUTED" ? "DISPUTED" : "NOT_SHARED",
        openAlerts: am.get(r.id)?.n ?? 0, maxSeverity: am.get(r.id)?.sev ?? null,
      };
    });
    return { ...buildGraph({ id: orgId, label: org?.name ?? "This business" }, txns, { flaggedOnly: f.flaggedOnly }), truncatedTxns, kinds, range: { from: gte.toISOString().slice(0, 10), to: lte.toISOString().slice(0, 10) } };
  });
}
