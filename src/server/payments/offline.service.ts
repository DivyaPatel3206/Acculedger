import "server-only";
import { z } from "zod";
import { withTenant, type Tx } from "@/server/db/tenant";
import { NotFoundDbError, RuleError } from "@/server/db/pg-errors";
import { assertCan, type Actor } from "@/server/security/permissions";
import { ctxFor } from "@/server/services/business-profile.service";
import { recordAudit } from "@/server/services/audit.service";
import { postJournal, reverseJournal } from "@/server/accounting/ledger.service";
import { paymentMade, paymentReceived } from "@/server/accounting/posting-rules";
import { addDays } from "@/server/reminders/plan";

/**
 * Cash and cheques. Only roles with payments:write (Owner, Accountant) may confirm cash or change a cheque's status;
 * every action records who, when and the evidence/reference. Banks expose no bounce API, so bounces are entered by
 * a person, raise a HIGH risk alert and notify Owners/Accountants.
 *
 * Accounting: a cheque is NOT cash on receipt. It reserves the balance (pending) and posts only on CLEARED; a bounce
 * after clearance posts the reversal. Cash posts on confirmation.
 */
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const statusFor = (paid: bigint, credited: bigint, total: bigint) => (paid === 0n ? "ISSUED" : paid + credited >= total ? "PAID" : "PARTIALLY_PAID");
const notFuture = (d: string) => { if (d > addDays(new Date().toISOString().slice(0, 10), 1)) throw new RuleError("The date is in the future.", "22023"); };

/** Locks the invoice; returns it and its payable balance net of in-flight (pending online + uncleared cheques). */
async function lockOpen(tx: Tx, orgId: string, invoiceId: string) {
  await tx.$queryRaw`SELECT id FROM invoices WHERE id = ${invoiceId}::uuid AND "orgId" = ${orgId}::uuid FOR UPDATE`;
  const inv = await tx.invoice.findFirst({ where: { id: invoiceId, orgId }, select: { id: true, kind: true, number: true, status: true, totalPaise: true, paidPaise: true, creditedPaise: true, transactions: { select: { id: true }, take: 1 } } });
  if (!inv) throw new NotFoundDbError("invoice not found");
  if (!["ISSUED", "PARTIALLY_PAID"].includes(inv.status)) throw new RuleError(`A payment cannot be recorded on a ${inv.status.toLowerCase()} invoice.`, "23514");
  const [{ inflight }] = await tx.$queryRaw<{ inflight: bigint }[]>`
    SELECT COALESCE(sum("amountPaise"), 0)::bigint AS inflight FROM payments
    WHERE "invoiceId" = ${invoiceId}::uuid AND status::text IN ('PENDING', 'AUTHORIZED') AND COALESCE("expiresAt", now() + interval '1 day') > now()`;
  return { inv, open: inv.totalPaise - inv.paidPaise - inv.creditedPaise - inflight };
}
function authorize(actor: Actor, orgId: string, kind: "SALES" | "PURCHASE") {
  assertCan(actor, "payments:write", { orgId });
  assertCan(actor, kind === "SALES" ? "receivables:write" : "payables:write", { orgId });
}

export const cashSchema = z.object({ invoiceId: z.string().uuid(), amountPaise: z.number().int().positive(), receivedOn: date, evidence: z.string().trim().min(3).max(200) });
/** Cash received (sales) or paid (purchases), confirmed by an authorized person with a receipt/voucher reference. */
export async function recordCash(actor: Actor, orgId: string, input: unknown) {
  const c = cashSchema.parse(input);
  notFuture(c.receivedOn);
  assertCan(actor, "payments:write", { orgId });
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const { inv, open } = await lockOpen(tx, orgId, c.invoiceId);
    authorize(actor, orgId, inv.kind);
    const amount = BigInt(c.amountPaise);
    if (amount > open) throw new RuleError(`The amount is more than the payable balance ₹${(Number(open) / 100).toFixed(2)}.`, "23514");
    const at = new Date(`${c.receivedOn}T00:00:00.000Z`), direction = inv.kind === "SALES" ? "IN" : "OUT";
    const pay = await tx.payment.create({
      data: { orgId, invoiceId: inv.id, transactionId: inv.transactions[0]?.id ?? null, amountPaise: amount, method: "CASH", status: "MANUALLY_RECORDED", isManual: true, direction, receivedAt: at, settledAt: at, evidence: c.evidence, confirmedBy: actor.userId, confirmedAt: new Date(), createdBy: actor.userId },
      select: { id: true },
    });
    const paid = inv.paidPaise + amount;
    await tx.invoice.update({ where: { id: inv.id }, data: { paidPaise: paid, status: statusFor(paid, inv.creditedPaise, inv.totalPaise) } });
    await tx.paymentEvent.create({ data: { orgId, paymentId: pay.id, source: "manual", eventType: "cash.confirmed", payload: { by: actor.userId, evidence: c.evidence } } });
    await postJournal(tx, { orgId, actor, event: direction === "IN" ? "PAYMENT_RECEIVED" : "PAYMENT_MADE", sourceType: "payment", sourceId: pay.id, invoiceId: inv.id, entryDate: at, memo: `Cash for ${inv.number} (${c.evidence})`, lines: direction === "IN" ? paymentReceived(amount) : paymentMade(amount) });
    await recordAudit(tx, { orgId, actor, action: "payment.cash_confirmed", entityType: "payment", entityId: pay.id, after: { amountPaise: Number(amount), direction } });
    return { paymentId: pay.id };
  });
}

export const chequeSchema = z.object({
  invoiceId: z.string().uuid(), amountPaise: z.number().int().positive(), chequeNumber: z.string().regex(/^\d{6}$/, "6-digit cheque number"),
  bankName: z.string().trim().min(2).max(100), chequeDate: date, receivedOn: date, drawerName: z.string().trim().max(150).optional(), reference: z.string().trim().max(100).optional(),
});
/** Cheque received/issued: payment PENDING (reserves the balance), cheque RECEIVED. Nothing is posted yet. */
export async function recordCheque(actor: Actor, orgId: string, input: unknown) {
  const c = chequeSchema.parse(input);
  notFuture(c.receivedOn);
  assertCan(actor, "payments:write", { orgId });
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const { inv, open } = await lockOpen(tx, orgId, c.invoiceId);
    authorize(actor, orgId, inv.kind);
    const amount = BigInt(c.amountPaise);
    if (amount > open) throw new RuleError(`The amount is more than the payable balance ₹${(Number(open) / 100).toFixed(2)} (pending payments included).`, "23514");
    const pay = await tx.payment.create({
      data: { orgId, invoiceId: inv.id, transactionId: inv.transactions[0]?.id ?? null, amountPaise: amount, method: "CHEQUE", status: "PENDING", isManual: true, direction: inv.kind === "SALES" ? "IN" : "OUT", reference: c.reference ?? null, createdBy: actor.userId },
      select: { id: true },
    });
    const ch = await tx.cheque.create({ data: { orgId, paymentId: pay.id, chequeNumber: c.chequeNumber, bankName: c.bankName, chequeDate: new Date(`${c.chequeDate}T00:00:00.000Z`), receivedOn: new Date(`${c.receivedOn}T00:00:00.000Z`), drawerName: c.drawerName ?? null, reference: c.reference ?? null, updatedBy: actor.userId }, select: { id: true } });
    await tx.chequeEvent.create({ data: { orgId, chequeId: ch.id, toStatus: "RECEIVED", actorUserId: actor.userId, effectiveOn: new Date(`${c.receivedOn}T00:00:00.000Z`), note: c.chequeDate > c.receivedOn ? "Post-dated cheque" : null } });
    await recordAudit(tx, { orgId, actor, action: "cheque.received", entityType: "cheque", entityId: ch.id, after: { amountPaise: Number(amount) } });
    return { paymentId: pay.id, chequeId: ch.id };
  });
}

export const chequeUpdateSchema = z.object({
  to: z.enum(["DEPOSITED", "CLEARED", "BOUNCED", "CANCELLED"]), on: date, note: z.string().trim().max(500).optional(),
  evidence: z.string().trim().max(200).optional(), bounceReason: z.string().trim().min(3).max(300).optional(),
});
/** Cheques are valid for three months from the cheque date (stale after). Deposits before the cheque date are refused. */
export function depositWindowProblem(chequeDate: string, depositOn: string): string | null {
  if (depositOn < chequeDate) return "A post-dated cheque cannot be deposited before its date.";
  const d = new Date(`${chequeDate}T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + 3);
  if (depositOn > d.toISOString().slice(0, 10)) return "This cheque is stale (more than three months after its date).";
  return null;
}

export async function updateChequeStatus(actor: Actor, orgId: string, chequeId: string, input: unknown) {
  const u = chequeUpdateSchema.parse(input);
  notFuture(u.on);
  assertCan(actor, "payments:write", { orgId });
  if (u.to === "BOUNCED" && !u.bounceReason) throw new RuleError("Give the bank's return reason.", "22023");
  if (u.to === "CLEARED" && !u.evidence) throw new RuleError("Give the bank statement / credit reference for the clearance.", "22023");
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    await tx.$queryRaw`SELECT id FROM cheques WHERE id = ${chequeId}::uuid AND "orgId" = ${orgId}::uuid FOR UPDATE`;
    const ch = await tx.cheque.findFirst({ where: { id: chequeId, orgId }, include: { payment: { select: { id: true, status: true, amountPaise: true, invoiceId: true, direction: true, unappliedPaise: true } } } });
    if (!ch) throw new NotFoundDbError("cheque not found");
    const p = ch.payment, at = new Date(`${u.on}T00:00:00.000Z`), from = ch.status;
    if (!p.invoiceId) throw new RuleError("This cheque is not linked to an invoice.", "23514");
    if (p.direction === "IN") assertCan(actor, "receivables:write", { orgId }); else assertCan(actor, "payables:write", { orgId });
    if (u.to === "DEPOSITED") {
      const why = depositWindowProblem(ch.chequeDate.toISOString().slice(0, 10), u.on);
      if (why) throw new RuleError(why, "23514");
      await tx.cheque.update({ where: { id: ch.id }, data: { status: "DEPOSITED", depositedAt: at, updatedBy: actor.userId } });
    } else if (u.to === "CLEARED") {
      await tx.$queryRaw`SELECT id FROM invoices WHERE id = ${p.invoiceId}::uuid FOR UPDATE`;
      const inv = await tx.invoice.findUniqueOrThrow({ where: { id: p.invoiceId }, select: { id: true, number: true, totalPaise: true, paidPaise: true, creditedPaise: true, status: true } });
      const open = inv.totalPaise - inv.paidPaise - inv.creditedPaise;
      const applied = p.amountPaise < open ? p.amountPaise : open > 0n ? open : 0n, unapplied = p.amountPaise - applied;
      await tx.cheque.update({ where: { id: ch.id }, data: { status: "CLEARED", clearedAt: at, updatedBy: actor.userId } });
      await tx.payment.update({ where: { id: p.id }, data: { status: "CAPTURED", settledAt: at, receivedAt: at, unappliedPaise: unapplied, evidence: u.evidence, confirmedBy: actor.userId, confirmedAt: new Date(), ...(unapplied > 0n ? { reconciliation: "NEEDS_REVIEW", reconciliationNote: "OVERPAID: excess held as advance" } : {}) } });
      const paid = inv.paidPaise + applied;
      await tx.invoice.update({ where: { id: inv.id }, data: { paidPaise: paid, ...(inv.status === "CANCELLED" ? {} : { status: statusFor(paid, inv.creditedPaise, inv.totalPaise) }) } });
      await postJournal(tx, { orgId, actor, event: p.direction === "IN" ? "PAYMENT_RECEIVED" : "PAYMENT_MADE", sourceType: "payment", sourceId: p.id, invoiceId: inv.id, entryDate: at, memo: `Cheque ${ch.chequeNumber} cleared (${inv.number})`, lines: p.direction === "IN" ? paymentReceived(p.amountPaise, unapplied) : paymentMade(p.amountPaise, unapplied) });
    } else if (u.to === "BOUNCED") {
      await tx.cheque.update({ where: { id: ch.id }, data: { status: "BOUNCED", bouncedAt: at, bounceReason: u.bounceReason!, updatedBy: actor.userId } });
      if (from === "CLEARED") {
        // Bank returned an already-credited cheque: reverse the receipt exactly once.
        const j = await tx.journal.findFirst({ where: { orgId, eventType: p.direction === "IN" ? "PAYMENT_RECEIVED" : "PAYMENT_MADE", sourceId: p.id }, select: { id: true } });
        await tx.payment.update({ where: { id: p.id }, data: { status: "REVERSED", reversedAt: new Date(), reversedBy: actor.userId, reversalReason: `Cheque bounced: ${u.bounceReason}` } });
        await tx.$queryRaw`SELECT id FROM invoices WHERE id = ${p.invoiceId}::uuid FOR UPDATE`;
        const inv = await tx.invoice.findUniqueOrThrow({ where: { id: p.invoiceId }, select: { paidPaise: true, creditedPaise: true, totalPaise: true, status: true } });
        const paid = inv.paidPaise - (p.amountPaise - p.unappliedPaise);
        await tx.invoice.update({ where: { id: p.invoiceId }, data: { paidPaise: paid, ...(inv.status === "CANCELLED" ? {} : { status: statusFor(paid, inv.creditedPaise, inv.totalPaise) }) } });
        if (j) await reverseJournal(tx, orgId, actor, j.id, `Cheque ${ch.chequeNumber} bounced: ${u.bounceReason}`, at);
      } else {
        await tx.payment.update({ where: { id: p.id }, data: { status: "FAILED", failureCode: "CHEQUE_BOUNCED", failureReason: u.bounceReason!.slice(0, 300) } });
      }
      await tx.riskAlert.create({ data: { orgId, kind: "CHEQUE_BOUNCED", severity: "HIGH", title: `Cheque ${ch.chequeNumber} bounced`, detail: `${ch.bankName}: ${u.bounceReason}. ${from === "CLEARED" ? "The receipt was reversed." : "No receipt had been posted."} Follow up with the drawer; a bounced cheque may carry legal and bank-charge consequences.`, entityType: "cheque", entityId: ch.id } });
      await tx.$executeRaw`SELECT payment_notify(${p.id}::uuid, 'cheque.bounced')`;
    } else {
      if (from !== "RECEIVED") throw new RuleError("Only a cheque not yet deposited can be cancelled.", "23514");
      await tx.cheque.update({ where: { id: ch.id }, data: { status: "CANCELLED", updatedBy: actor.userId } });
      await tx.payment.update({ where: { id: p.id }, data: { status: "FAILED", failureCode: "CHEQUE_CANCELLED", failureReason: u.note?.slice(0, 300) ?? null } });
    }
    await tx.chequeEvent.create({ data: { orgId, chequeId: ch.id, fromStatus: from, toStatus: u.to, actorUserId: actor.userId, effectiveOn: at, note: u.bounceReason ?? u.note ?? null, evidence: u.evidence ?? null } });
    await tx.paymentEvent.create({ data: { orgId, paymentId: p.id, source: "manual", eventType: `cheque.${u.to.toLowerCase()}`, payload: { by: actor.userId, on: u.on } } });
    await recordAudit(tx, { orgId, actor, action: `cheque.${u.to.toLowerCase()}`, entityType: "cheque", entityId: ch.id, after: { from } });
    return { status: u.to };
  });
}

export async function listCheques(actor: Actor, orgId: string) {
  assertCan(actor, "payments:read", { orgId });
  return withTenant(ctxFor(actor, orgId), (tx) =>
    tx.cheque.findMany({ where: { orgId }, orderBy: { chequeDate: "desc" }, take: 100, include: { payment: { select: { invoiceId: true, amountPaise: true, direction: true, status: true, invoice: { select: { number: true, buyerName: true, sellerName: true } } } } } }));
}
