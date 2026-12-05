import "server-only";
import { z } from "zod";
import { withTenant, type Tx } from "@/server/db/tenant";
import { NotFoundDbError, RuleError } from "@/server/db/pg-errors";
import { assertCan, type Actor } from "@/server/security/permissions";
import { ctxFor } from "@/server/services/business-profile.service";
import { recordAudit } from "@/server/services/audit.service";
import { postJournal, reverseJournal } from "@/server/accounting/ledger.service";
import { paymentMade, paymentReceived } from "@/server/accounting/posting-rules";

/**
 * Manually recorded payments (no payment provider yet). A receipt against a sales invoice or a payment against a
 * purchase invoice posts one journal; a reversal (e.g. bounced cheque) posts the mirror journal exactly once.
 * Provider/webhook-driven status remains future work (docs/architecture.md).
 */
/**
 * Day 5: this path is for transfers made outside the platform (UPI to the business's own VPA, NEFT/RTGS/IMPS, other)
 * and needs the bank/UTR reference. Cash -> offline.service.recordCash (evidence + confirmer). Cheques ->
 * offline.service.recordCheque (pending until cleared). Cards and netbanking only through hosted provider checkout.
 */
export const recordPaymentSchema = z.object({
  invoiceId: z.string().uuid(),
  amountPaise: z.number().int().positive(),
  method: z.enum(["UPI", "BANK_TRANSFER", "OTHER"]),
  receivedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  reference: z.string().trim().min(4).max(100),
});
const statusFor = (paid: bigint, credited: bigint, total: bigint) => (paid === 0n ? "ISSUED" : paid + credited >= total ? "PAID" : "PARTIALLY_PAID");

export async function recordPayment(actor: Actor, orgId: string, input: unknown) {
  const p = recordPaymentSchema.parse(input);
  assertCan(actor, "payments:write", { orgId });
  return withTenant(ctxFor(actor, orgId), (tx) => recordPaymentTx(tx, actor, orgId, p));
}

/** Same rules as recordPayment, inside the caller's tenant transaction (Day 9: bank statement matches). */
export async function recordPaymentTx(tx: Tx, actor: Actor, orgId: string, input: unknown) {
  const p = recordPaymentSchema.parse(input);
  assertCan(actor, "payments:write", { orgId });
  {
    await tx.$queryRaw`SELECT id FROM invoices WHERE id = ${p.invoiceId}::uuid AND "orgId" = ${orgId}::uuid FOR UPDATE`;
    const inv = await tx.invoice.findFirst({ where: { id: p.invoiceId, orgId }, select: { id: true, kind: true, number: true, status: true, totalPaise: true, paidPaise: true, creditedPaise: true, transactions: { select: { id: true }, take: 1 } } });
    if (!inv) throw new NotFoundDbError("invoice not found");
    assertCan(actor, inv.kind === "SALES" ? "receivables:write" : "payables:write", { orgId });
    if (!["ISSUED", "PARTIALLY_PAID"].includes(inv.status)) throw new RuleError(`A payment cannot be recorded on a ${inv.status.toLowerCase()} invoice.`, "23514");
    const [{ inflight }] = await tx.$queryRaw<{ inflight: bigint }[]>`
      SELECT COALESCE(sum("amountPaise"), 0)::bigint AS inflight FROM payments
      WHERE "invoiceId" = ${inv.id}::uuid AND status::text IN ('PENDING', 'AUTHORIZED') AND COALESCE("expiresAt", now() + interval '1 day') > now()`;
    const amount = BigInt(p.amountPaise), open = inv.totalPaise - inv.paidPaise - inv.creditedPaise - inflight;
    if (amount > open) throw new RuleError(`The amount is more than the payable balance ₹${(Number(open) / 100).toFixed(2)} (pending payments and uncleared cheques included).`, "23514");
    const date = new Date(`${p.receivedOn}T00:00:00.000Z`);
    if (date.getTime() > Date.now() + 86_400_000) throw new RuleError("The payment date is in the future.", "22023");
    const direction = inv.kind === "SALES" ? "IN" : "OUT";
    const pay = await tx.payment.create({
      data: { orgId, invoiceId: inv.id, transactionId: inv.transactions[0]?.id ?? null, amountPaise: amount, method: p.method, status: "MANUALLY_RECORDED", isManual: true, direction, reference: p.reference, receivedAt: date, settledAt: date, confirmedBy: actor.userId, confirmedAt: new Date(), createdBy: actor.userId },
      select: { id: true },
    });
    const paid = inv.paidPaise + amount;
    await tx.invoice.update({ where: { id: inv.id }, data: { paidPaise: paid, status: statusFor(paid, inv.creditedPaise, inv.totalPaise) } });
    await postJournal(tx, { orgId, actor, event: direction === "IN" ? "PAYMENT_RECEIVED" : "PAYMENT_MADE", sourceType: "payment", sourceId: pay.id, invoiceId: inv.id, entryDate: date, memo: `${direction === "IN" ? "Receipt" : "Payment"} for ${inv.number}`, lines: direction === "IN" ? paymentReceived(amount) : paymentMade(amount) });
    await recordAudit(tx, { orgId, actor, action: "payment.recorded", entityType: "payment", entityId: pay.id, after: { direction, amountPaise: Number(amount), method: p.method, manual: true } });
    return { paymentId: pay.id };
  }
}

/** Reverses a recorded payment once. A second call is a no-op that reports idempotent = true. */
export async function reversePayment(actor: Actor, orgId: string, paymentId: string, reason: string) {
  assertCan(actor, "payments:write", { orgId });
  const why = reason.trim();
  if (why.length < 3 || why.length > 500) throw new RuleError("Give a reason (3–500 characters).", "22023");
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    await tx.$queryRaw`SELECT id FROM payments WHERE id = ${paymentId}::uuid AND "orgId" = ${orgId}::uuid FOR UPDATE`;
    const pay = await tx.payment.findFirst({ where: { id: paymentId, orgId }, select: { id: true, status: true, amountPaise: true, direction: true, invoiceId: true } });
    if (!pay) throw new NotFoundDbError("payment not found");
    if (pay.status === "REVERSED") return { idempotent: true };
    if (pay.status !== "MANUALLY_RECORDED") throw new RuleError("Only manually recorded payments can be reversed here.", "23514");
    const event = pay.direction === "IN" ? "PAYMENT_RECEIVED" : "PAYMENT_MADE";
    const j = await tx.journal.findFirst({ where: { orgId, eventType: event, sourceId: pay.id }, select: { id: true } });
    if (!j) throw new RuleError("This payment has no posted journal to reverse.", "23514");
    await tx.payment.update({ where: { id: pay.id }, data: { status: "REVERSED", reversedAt: new Date(), reversedBy: actor.userId, reversalReason: why } });
    if (pay.invoiceId) {
      await tx.$queryRaw`SELECT id FROM invoices WHERE id = ${pay.invoiceId}::uuid FOR UPDATE`;
      const inv = await tx.invoice.findUniqueOrThrow({ where: { id: pay.invoiceId }, select: { paidPaise: true, creditedPaise: true, totalPaise: true, status: true } });
      const paid = inv.paidPaise - pay.amountPaise;
      await tx.invoice.update({ where: { id: pay.invoiceId }, data: { paidPaise: paid, ...(inv.status === "CANCELLED" ? {} : { status: statusFor(paid, inv.creditedPaise, inv.totalPaise) }) } });
    }
    await reverseJournal(tx, orgId, actor, j.id, `Payment reversed: ${why.slice(0, 100)}`);
    await recordAudit(tx, { orgId, actor, action: "payment.reversed", entityType: "payment", entityId: pay.id, after: { amountPaise: Number(pay.amountPaise) } });
    return { idempotent: false };
  });
}

export async function listPayments(actor: Actor, orgId: string, direction?: "IN" | "OUT", take = 50) {
  assertCan(actor, "payments:read", { orgId });
  return withTenant(ctxFor(actor, orgId), (tx) =>
    tx.payment.findMany({
      where: { orgId, ...(direction ? { direction } : {}) }, orderBy: [{ receivedAt: "desc" }, { createdAt: "desc" }], take: Math.min(take, 200),
      select: { id: true, amountPaise: true, method: true, status: true, direction: true, reference: true, receivedAt: true, settledAt: true, createdAt: true, reversedAt: true, reversalReason: true, provider: true, checkoutMode: true, failureCode: true, failureReason: true, reconciliation: true, unappliedPaise: true, isManual: true, evidence: true, invoice: { select: { id: true, number: true, buyerName: true, sellerName: true } } },
    }));
}
/** Open invoices a payment can be recorded against. */
export async function listPayable(actor: Actor, orgId: string, kind: "SALES" | "PURCHASE") {
  assertCan(actor, kind === "SALES" ? "receivables:read" : "payables:read", { orgId });
  return withTenant(ctxFor(actor, orgId), async (tx) =>
    (await tx.invoice.findMany({ where: { orgId, kind, status: { in: ["ISSUED", "PARTIALLY_PAID"] } }, orderBy: { issueDate: "asc" }, take: 200, select: { id: true, number: true, buyerName: true, sellerName: true, totalPaise: true, paidPaise: true, creditedPaise: true, dueDate: true, source: true, transactions: { select: { sharedTransactionId: true }, take: 1 } } }))
      .map((i) => ({ ...i, outstandingPaise: i.totalPaise - i.paidPaise - i.creditedPaise })).filter((i) => i.outstandingPaise > 0n));
}
