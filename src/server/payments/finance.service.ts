import "server-only";
import { withTenant } from "@/server/db/tenant";
import { NotFoundDbError, RuleError } from "@/server/db/pg-errors";
import { assertCan, type Actor } from "@/server/security/permissions";
import { ctxFor } from "@/server/services/business-profile.service";
import { recordAudit } from "@/server/services/audit.service";
import { getPaymentProvider } from "./providers";
import { processInboxEvent, syncOne } from "./webhook.service";

/** Finance reconciliation view: everything about payments that a person has to look at. */
export async function financeView(actor: Actor, orgId: string, now = new Date()) {
  assertCan(actor, "payments:read", { orgId });
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const sel = { id: true, amountPaise: true, method: true, status: true, provider: true, providerOrderId: true, providerPaymentId: true, reconciliationNote: true, failureCode: true, failureReason: true, createdAt: true, expiresAt: true, settledAt: true, unappliedPaise: true, direction: true, invoice: { select: { number: true, buyerName: true, sellerName: true } } } as const;
    const [review, stuck, failed, inbox, cheques, alerts] = await Promise.all([
      tx.payment.findMany({ where: { orgId, reconciliation: "NEEDS_REVIEW" }, orderBy: { updatedAt: "desc" }, take: 100, select: sel }),
      tx.payment.findMany({ where: { orgId, status: { in: ["PENDING", "AUTHORIZED"] }, providerOrderId: { not: null }, expiresAt: { lt: now } }, orderBy: { createdAt: "asc" }, take: 100, select: { ...sel, syncAttempts: true, lastSyncedAt: true } }),
      tx.payment.findMany({ where: { orgId, status: "FAILED", updatedAt: { gte: new Date(now.getTime() - 30 * 86_400_000) } }, orderBy: { updatedAt: "desc" }, take: 50, select: sel }),
      tx.providerWebhookEvent.findMany({ where: { orgId, status: { in: ["NEEDS_REVIEW", "FAILED"] } }, orderBy: { receivedAt: "desc" }, take: 50, select: { id: true, provider: true, providerEventId: true, eventType: true, status: true, attempts: true, lastError: true, receivedAt: true, amountPaise: true } }),
      tx.cheque.findMany({ where: { orgId, status: { in: ["RECEIVED", "DEPOSITED"] } }, orderBy: { chequeDate: "asc" }, take: 100, include: { payment: { select: { amountPaise: true, direction: true, invoice: { select: { number: true } } } } } }),
      tx.riskAlert.findMany({ where: { orgId, kind: "CHEQUE_BOUNCED", status: "OPEN" }, orderBy: { createdAt: "desc" }, take: 50 }),
    ]);
    return { review, stuck, failed, inbox, cheques, alerts };
  });
}

/** A person confirms the review item is handled (e.g. advance refunded, mismatch explained). The record keeps the note. */
export async function resolvePayment(actor: Actor, orgId: string, paymentId: string, note: string) {
  assertCan(actor, "payments:write", { orgId });
  const n = note.trim();
  if (n.length < 5) throw new RuleError("Describe how this was resolved.", "22023");
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const p = await tx.payment.findFirst({ where: { id: paymentId, orgId, reconciliation: "NEEDS_REVIEW" }, select: { id: true, reconciliationNote: true } });
    if (!p) throw new NotFoundDbError("not found");
    await tx.payment.update({ where: { id: p.id }, data: { reconciliation: "RESOLVED", reconciliationNote: `${p.reconciliationNote ?? ""} | resolved: ${n.slice(0, 300)}` } });
    await recordAudit(tx, { orgId, actor, action: "payment.review_resolved", entityType: "payment", entityId: p.id });
  });
}

/** Manually ask the provider for an order's status now (same path as the scheduled reconciliation). */
export async function recheckPayment(actor: Actor, orgId: string, paymentId: string) {
  assertCan(actor, "payments:write", { orgId });
  const provider = getPaymentProvider();
  const p = await withTenant(ctxFor(actor, orgId), (tx) => tx.payment.findFirst({ where: { id: paymentId, orgId }, select: { provider: true, providerOrderId: true } }));
  if (!p?.providerOrderId) throw new NotFoundDbError("not found");
  if (!provider || provider.id !== p.provider) throw new RuleError("This payment's provider is not the configured provider.", "23514");
  return syncOne(provider, orgId, paymentId, p.providerOrderId);
}

/** Retry one stored provider event for this organization. */
export async function retryInboxEvent(actor: Actor, orgId: string, eventId: string) {
  assertCan(actor, "payments:write", { orgId });
  const e = await withTenant(ctxFor(actor, orgId), (tx) => tx.providerWebhookEvent.findFirst({ where: { id: eventId, orgId, status: "FAILED" }, select: { id: true } }));
  if (!e) throw new NotFoundDbError("not found");
  return processInboxEvent(e.id);
}

export async function acknowledgeAlert(actor: Actor, orgId: string, alertId: string) {
  assertCan(actor, "payments:write", { orgId });
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const r = await tx.riskAlert.updateMany({ where: { id: alertId, orgId, status: "OPEN" }, data: { status: "ACKNOWLEDGED", resolvedBy: actor.userId } });
    if (r.count) await recordAudit(tx, { orgId, actor, action: "risk_alert.acknowledged", entityType: "risk_alert", entityId: alertId });
  });
}
