import "server-only";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { getEnv } from "@/lib/env";
import { GSTIN_RE } from "@/lib/validation/india";
import { withTenant, type TenantContext, type Tx } from "@/server/db/tenant";
import { NotFoundDbError, RuleError, mapDbError } from "@/server/db/pg-errors";
import { assertCan, can, ForbiddenError, type Actor } from "@/server/security/permissions";
import { ctxFor } from "@/server/services/business-profile.service";
import { recordAudit } from "@/server/services/audit.service";
import { postJournal, reverseInvoiceJournals } from "@/server/accounting/ledger.service";
import { creditNoteIssued, creditNoteReceived, purchaseInvoiceRecorded } from "@/server/accounting/posting-rules";
import { emailRecipients, type Recipient } from "@/server/notifications/notification.service";
import { CATEGORIES, availableActions, differences, type BuyerClaim, type CaseAction, type CaseStatus, type Side, type Snapshot } from "./dispute-rules";

/**
 * Buyer/seller synchronization. All cross-organization writes happen inside the database functions share_invoice,
 * respond_shared and case_action (migration 0004). This layer authorizes the caller, validates input, calls them in the
 * caller's tenant transaction and then posts the caller's OWN accounting in the same transaction.
 */
export type ShareStatus =
  | "SHARED" | "ALREADY_SHARED" | "NEEDS_LINK" | "BUYER_MISMATCH" | "BUYER_NOT_ON_PLATFORM" | "RELATIONSHIP_MISMATCH"
  | "BUYER_NOT_VERIFIED" | "BUYER_INACTIVE" | "NO_BUYER_IDENTITY" | "NOT_ISSUED" | "NO_TRANSACTION" | "SELLER_MISMATCH";
export type ShareResult = { status: ShareStatus; sharedTransactionId?: string; reason?: string; recipients?: Recipient[]; linkedExisting?: boolean };
export const SHARE_STATUS_TEXT: Record<ShareStatus, string> = {
  SHARED: "Sent to the buyer for acceptance.",
  ALREADY_SHARED: "Already sent to the buyer.",
  NEEDS_LINK: "Not sent: link this customer to their AccuLedger business (exact GSTIN match) first.",
  BUYER_MISMATCH: "Not sent: the linked business does not hold the buyer GSTIN on this invoice.",
  BUYER_NOT_ON_PLATFORM: "Not sent: no AccuLedger business has the buyer GSTIN on this invoice.",
  RELATIONSHIP_MISMATCH: "Not sent: the buyer's business type does not match this kind of sale.",
  BUYER_NOT_VERIFIED: "Not sent: the buyer's GSTIN has not been verified by a provider.",
  BUYER_INACTIVE: "Not sent: the buyer's organization is not active.",
  NO_BUYER_IDENTITY: "Not sent: the invoice has no buyer GSTIN.",
  NOT_ISSUED: "Not sent: only issued invoices can be shared.",
  NO_TRANSACTION: "Not sent: the invoice has no transaction yet.",
  SELLER_MISMATCH: "Not sent: the seller GSTIN on the invoice is not your business's GSTIN.",
};
const asJson = (v: unknown) => JSON.stringify(v);
const requireVerified = () => getEnv().SYNC_REQUIRE_PROVIDER_VERIFIED_BUYER;

async function call<T>(p: Promise<T>): Promise<T> {
  try { return await p; } catch (e) { return mapDbError(e); }
}
/** Shares inside an existing seller-side tenant transaction (used by confirmInvoice so confirm + share are atomic). */
export async function shareInTx(tx: Tx, invoiceId: string): Promise<ShareResult> {
  const [{ r }] = await call(tx.$queryRaw<{ r: ShareResult }[]>`SELECT share_invoice(${invoiceId}::uuid, ${requireVerified()}) AS r`);
  return r;
}
const subjectFor = (r: ShareResult) => (r.status === "SHARED" ? "A supplier invoice is waiting for your acceptance" : "");
/** Sends optional emails after the transaction has committed. Never throws. */
export async function afterShare(r: ShareResult) {
  if (r.status === "SHARED" && r.recipients?.length) await emailRecipients(r.recipients, subjectFor(r)).catch(() => undefined);
}

/** Seller: (re)try sharing an issued sales invoice. */
export async function shareSalesInvoice(actor: Actor, orgId: string, invoiceId: string) {
  assertCan(actor, "sales:write", { orgId });
  const r = await withTenant(ctxFor(actor, orgId), (tx) => shareInTx(tx, invoiceId));
  await afterShare(r);
  return r;
}

/** Seller: what the explicit link step would link to. Exact GSTIN only; nothing is linked here. */
export async function previewBuyerLink(actor: Actor, orgId: string, invoiceId: string) {
  assertCan(actor, "parties:write", { orgId });
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const inv = await tx.invoice.findFirst({ where: { id: invoiceId, orgId, kind: "SALES" }, select: { buyerName: true, buyerGstin: true, customer: { select: { id: true, name: true, gstin: true, linkedOrgId: true } } } });
    if (!inv) return null;
    if (!inv.buyerGstin) return { invoice: inv, match: null };
    const [{ m }] = await call(tx.$queryRaw<{ m: { orgId: string; legalName: string; orgType: string; gstin: string; verificationState: string } | null }[]>`SELECT find_business_by_gstin(${inv.buyerGstin}) AS m`);
    return { invoice: inv, match: m };
  });
}

/**
 * Seller: explicit link. The user confirmed `confirmedOrgId` after seeing previewBuyerLink(); we re-resolve by exact GSTIN
 * and refuse if it no longer points at the same business. Then the customer record is linked and the invoice shared.
 */
export async function linkBuyerAndShare(actor: Actor, orgId: string, invoiceId: string, confirmedOrgId: string) {
  assertCan(actor, "parties:write", { orgId });
  assertCan(actor, "sales:write", { orgId });
  const r = await withTenant(ctxFor(actor, orgId), async (tx) => {
    const inv = await tx.invoice.findFirst({ where: { id: invoiceId, orgId, kind: "SALES" }, select: { id: true, buyerName: true, buyerGstin: true, customerId: true } });
    if (!inv) throw new NotFoundDbError("invoice not found");
    if (!inv.buyerGstin || !GSTIN_RE.test(inv.buyerGstin)) throw new RuleError("This invoice has no valid buyer GSTIN to match on.", "22023");
    const [{ m }] = await call(tx.$queryRaw<{ m: { orgId: string } | null }[]>`SELECT find_business_by_gstin(${inv.buyerGstin}) AS m`);
    if (!m || m.orgId !== confirmedOrgId) throw new RuleError("The business for this GSTIN changed. Review the match again.", "40001");
    const cust = await tx.customer.findFirst({ where: { orgId, gstin: inv.buyerGstin }, select: { id: true, linkedOrgId: true } });
    if (cust?.linkedOrgId && cust.linkedOrgId !== m.orgId) throw new RuleError("This customer is already linked to a different business.", "23514");
    const customerId = cust
      ? (await tx.customer.update({ where: { id: cust.id }, data: { linkedOrgId: m.orgId }, select: { id: true } })).id
      : (await tx.customer.create({ data: { orgId, name: inv.buyerName ?? inv.buyerGstin, gstin: inv.buyerGstin, stateCode: inv.buyerGstin.slice(0, 2), linkedOrgId: m.orgId }, select: { id: true } })).id;
    if (inv.customerId !== customerId) await tx.invoice.update({ where: { id: inv.id }, data: { customerId } });
    await recordAudit(tx, { orgId, actor, action: "customer.linked_to_business", entityType: "customer", entityId: customerId, after: { method: "GSTIN_EXACT" } });
    return shareInTx(tx, inv.id);
  });
  await afterShare(r);
  return r;
}

// ───────────── Reads ─────────────
type Who = { side: Side; ctx: TenantContext; orgId: string | null };
/** Resolves the caller's side for a shared transaction they can see. Consumers have no org. */
async function whoAmI(actor: Actor, sharedId: string, orgId: string | null): Promise<{ who: Who; row: Prisma.SharedTransactionGetPayload<object> } | null> {
  const ctx: TenantContext = orgId ? ctxFor(actor, orgId) : { userId: actor.userId, mode: "none" };
  const row = await withTenant(ctx, (tx) => tx.sharedTransaction.findUnique({ where: { id: sharedId } }));
  if (!row) return null;
  const side: Side = orgId && row.sellerOrgId === orgId ? "SELLER" : "BUYER";
  return { who: { side, ctx, orgId }, row };
}
function assertRead(actor: Actor, who: Who, row: { buyerUserId: string | null }) {
  if (!who.orgId) return assertCan(actor, "own_transactions:read", { ownerUserId: row.buyerUserId ?? undefined });
  assertCan(actor, who.side === "SELLER" ? "sales:read" : "purchases:read", { orgId: who.orgId });
}

const listSelect = { id: true, canonicalNumber: true, status: true, relationship: true, snapshot: true, createdAt: true, acceptedAt: true, buyerVerificationState: true, sellerOrgId: true, buyerOrgId: true } as const;
function summarize(r: { id: string; canonicalNumber: string; status: string; relationship: string; snapshot: unknown; createdAt: Date; acceptedAt: Date | null; buyerVerificationState: string | null }) {
  const s = r.snapshot as Snapshot;
  return {
    id: r.id, canonicalNumber: r.canonicalNumber, status: r.status, relationship: r.relationship, createdAt: r.createdAt, acceptedAt: r.acceptedAt,
    invoiceNumber: s.invoiceNumber, invoiceDate: s.invoiceDate, supplierName: s.supplier.name, supplierGstin: s.supplier.gstin, buyerName: s.buyer.name, buyerGstin: s.buyer.gstin,
    totalPaise: BigInt(s.totalPaise), taxPaise: BigInt(s.taxPaise), buyerVerificationState: r.buyerVerificationState,
  };
}
/** Buyer inbox / seller outbox. */
export async function listShared(actor: Actor, orgId: string, side: Side, statuses?: ("PENDING_BUYER" | "ACCEPTED" | "DISPUTED" | "CANCELLED")[]) {
  assertCan(actor, side === "SELLER" ? "sales:read" : "purchases:read", { orgId });
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const rows = await tx.sharedTransaction.findMany({
      where: { ...(side === "SELLER" ? { sellerOrgId: orgId } : { buyerOrgId: orgId }), ...(statuses ? { status: { in: statuses } } : {}) },
      orderBy: { createdAt: "desc" }, take: 200, select: listSelect,
    });
    return rows.map(summarize);
  });
}
/** Consumer: invoices addressed to the signed-in Customer. */
export async function listMyShared(actor: Actor) {
  assertCan(actor, "own_transactions:read", { ownerUserId: actor.userId });
  return withTenant({ userId: actor.userId, mode: "none" }, async (tx) =>
    (await tx.sharedTransaction.findMany({ where: { buyerUserId: actor.userId }, orderBy: { createdAt: "desc" }, take: 100, select: listSelect })).map(summarize));
}

export async function getSharedDetail(actor: Actor, sharedId: string, orgId: string | null) {
  const w = await whoAmI(actor, sharedId, orgId);
  if (!w) return null;
  assertRead(actor, w.who, w.row);
  return withTenant(w.who.ctx, async (tx) => {
    const cases = await tx.discrepancyCase.findMany({ where: { sharedTransactionId: sharedId }, orderBy: { createdAt: "desc" }, include: { events: { orderBy: { createdAt: "asc" } } } });
    const s = w.row.snapshot as Snapshot;
    const canAct = w.who.orgId
      ? can(actor, w.who.side === "SELLER" ? "disputes:write" : "purchases:write", { orgId: w.who.orgId })
      : can(actor, "own_transactions:write", { ownerUserId: w.row.buyerUserId ?? undefined });
    return {
      id: w.row.id, side: w.who.side, status: w.row.status, canonicalNumber: w.row.canonicalNumber, relationship: w.row.relationship,
      snapshot: s, snapshotHash: w.row.snapshotHash, matchMethod: w.row.matchMethod, buyerVerificationState: w.row.buyerVerificationState,
      acceptedBy: w.row.acceptedBy, acceptedAt: w.row.acceptedAt, createdAt: w.row.createdAt,
      credits: { taxablePaise: w.row.creditTaxablePaise, cgstPaise: w.row.creditCgstPaise, sgstPaise: w.row.creditSgstPaise, igstPaise: w.row.creditIgstPaise },
      canRespond: w.who.side === "BUYER" && w.row.status === "PENDING_BUYER" && canAct,
      cases: cases.map((c) => ({
        id: c.id, category: c.category, categoryLabel: CATEGORIES[c.category], reason: c.reason, status: c.status, responsibleParty: c.responsibleParty, outcome: c.outcome,
        buyerClaimed: c.buyerClaimed as BuyerClaim, differences: differences(c.sellerValues as Snapshot, c.buyerClaimed as BuyerClaim), evidence: c.evidence as { label: string; note?: string; sha256?: string; side: Side; addedAt: string }[],
        createdAt: c.createdAt, resolvedAt: c.resolvedAt,
        actions: canAct ? availableActions(w.who.side, c.status as CaseStatus).filter((a) => w.who.side === "BUYER" || !["SELLER_CREDIT_NOTE", "SELLER_CANCEL"].includes(a) || can(actor, "sales:write", { orgId: w.who.orgId! })) : [],
        events: c.events.map((e) => ({ id: e.id, kind: e.kind, actorSide: e.actorSide, body: e.body, data: e.data, fromStatus: e.fromStatus, toStatus: e.toStatus, createdAt: e.createdAt })),
      })),
    };
  });
}

// ───────────── Buyer responses ─────────────
type SqlCredit = { eventId: string; taxablePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number; totalPaise: number };
type AcceptResult = { status: "ACCEPTED"; idempotent: boolean; acceptedBy: string; acceptedAt: string; buyerTransactionId: string | null; snapshot?: Snapshot; credits?: SqlCredit[] };

function authorizeBuyer(actor: Actor, orgId: string | null, buyerUserId: string | null) {
  if (orgId) assertCan(actor, "purchases:write", { orgId });
  else assertCan(actor, "own_transactions:write", { ownerUserId: buyerUserId ?? undefined });
}

/** If the buyer already recorded this invoice themselves, its amounts must match the supplier's before accepting. */
async function assertLinkedPurchaseMatches(tx: Tx, orgId: string, buyerTxnId: string | null, s: Snapshot) {
  if (!buyerTxnId) return;
  const t = await tx.transaction.findFirst({ where: { id: buyerTxnId, orgId }, select: { invoice: { select: { totalPaise: true, cgstPaise: true, sgstPaise: true, igstPaise: true } } } });
  const i = t?.invoice;
  if (i && (i.totalPaise !== BigInt(s.totalPaise) || i.cgstPaise !== BigInt(s.cgstPaise) || i.sgstPaise !== BigInt(s.sgstPaise) || i.igstPaise !== BigInt(s.igstPaise)))
    throw new RuleError("Your own recorded purchase of this invoice has different amounts. Dispute the supplier's invoice instead of accepting it.", "23514");
}

/** Buyer-side books after acceptance: create the purchase invoice from the snapshot (once), post it and any credit notes. */
async function postBuyerAcceptance(tx: Tx, actor: Actor, orgId: string, r: { buyerTransactionId: string | null; snapshot?: Snapshot; credits?: SqlCredit[] }) {
  if (!r.buyerTransactionId || !r.snapshot) return;
  const s = r.snapshot;
  const txn = await tx.transaction.findFirstOrThrow({ where: { id: r.buyerTransactionId, orgId }, select: { id: true, invoiceId: true } });
  let invoiceId = txn.invoiceId;
  if (!invoiceId) {
    const sup = s.supplier.gstin ? await tx.supplier.findFirst({ where: { orgId, gstin: s.supplier.gstin }, select: { id: true } }) : null;
    const inv = await tx.invoice.create({
      data: {
        orgId, kind: "PURCHASE", number: s.invoiceNumber, status: "ISSUED", source: "SYNC",
        issueDate: new Date(`${s.invoiceDate}T00:00:00.000Z`), dueDate: s.dueDate ? new Date(`${s.dueDate}T00:00:00.000Z`) : null,
        sellerName: s.supplier.name, sellerGstin: s.supplier.gstin ?? "", buyerName: s.buyer.name, buyerGstin: s.buyer.gstin, paymentTerms: s.paymentTerms ?? null,
        subtotalPaise: BigInt(s.subtotalPaise), cgstPaise: BigInt(s.cgstPaise), sgstPaise: BigInt(s.sgstPaise), igstPaise: BigInt(s.igstPaise),
        taxPaise: BigInt(s.taxPaise), totalPaise: BigInt(s.totalPaise), supplierId: sup?.id ?? null,
        placeOfSupplyState: s.placeOfSupplyState ?? null, supplyType: s.supplyType ?? null, taxRuleVersion: s.taxRuleVersion ?? null, createdBy: actor.userId,
        items: { create: s.items.map((it) => ({ orgId, lineNo: it.lineNo, description: it.description, hsnCode: it.hsn ?? null, unit: it.unit ?? null, quantity: it.quantity, unitPricePaise: BigInt(it.unitPricePaise), taxRateBp: it.taxRateBp, taxablePaise: BigInt(it.taxablePaise), taxPaise: BigInt(it.taxPaise), totalPaise: BigInt(it.totalPaise) })) },
      },
      select: { id: true },
    });
    invoiceId = inv.id;
    await tx.transaction.update({ where: { id: txn.id }, data: { invoiceId } });
  }
  const inv = await tx.invoice.findUniqueOrThrow({ where: { id: invoiceId }, select: { subtotalPaise: true, cgstPaise: true, sgstPaise: true, igstPaise: true, totalPaise: true, issueDate: true } });
  if (inv.totalPaise > 0n)
    await postJournal(tx, { orgId, actor, event: "PURCHASE_INVOICE_RECORDED", sourceType: "invoice", sourceId: invoiceId, invoiceId, entryDate: inv.issueDate, memo: `Purchase ${s.invoiceNumber} (accepted)`, lines: purchaseInvoiceRecorded(inv) });
  for (const c of r.credits ?? []) {
    const amounts = { taxablePaise: BigInt(c.taxablePaise), cgstPaise: BigInt(c.cgstPaise), sgstPaise: BigInt(c.sgstPaise), igstPaise: BigInt(c.igstPaise) };
    const p = await postJournal(tx, { orgId, actor, event: "CREDIT_NOTE_RECEIVED", sourceType: "discrepancy_event", sourceId: c.eventId, invoiceId, entryDate: new Date(), memo: `Credit note on ${s.invoiceNumber}`, lines: creditNoteReceived(amounts) });
    if (p.posted) await tx.invoice.update({ where: { id: invoiceId }, data: { creditedPaise: { increment: BigInt(c.totalPaise) } } });
  }
  await recordAudit(tx, { orgId, actor, action: "purchase.recorded_from_supplier", entityType: "invoice", entityId: invoiceId, after: { credits: r.credits?.length ?? 0 } });
}

/** Buyer accepts. Idempotent: a duplicate accept changes nothing and posts nothing. */
export async function acceptShared(actor: Actor, sharedId: string, expectedHash: string, orgId: string | null) {
  const w = await whoAmI(actor, sharedId, orgId);
  if (!w || w.who.side !== "BUYER") throw new NotFoundDbError("not found");
  authorizeBuyer(actor, orgId, w.row.buyerUserId);
  return withTenant(w.who.ctx, async (tx) => {
    if (orgId) await assertLinkedPurchaseMatches(tx, orgId, w.row.buyerTransactionId, w.row.snapshot as Snapshot);
    const [{ r }] = await call(tx.$queryRaw<{ r: AcceptResult }[]>`SELECT respond_shared(${sharedId}::uuid, 'ACCEPT', ${expectedHash}) AS r`);
    if (!r.idempotent && orgId) await postBuyerAcceptance(tx, actor, orgId, r);
    return { idempotent: r.idempotent, acceptedAt: r.acceptedAt, acceptedBy: r.acceptedBy };
  });
}

const evidenceSchema = z.object({ label: z.string().trim().min(1).max(200), note: z.string().trim().max(1000).optional(), sha256: z.string().regex(/^[0-9a-f]{64}$/).optional(), documentId: z.string().uuid().optional() });
export const disputeSchema = z.object({
  category: z.enum(Object.keys(CATEGORIES) as [keyof typeof CATEGORIES, ...(keyof typeof CATEGORIES)[]]),
  reason: z.string().trim().min(3).max(2000),
  buyerClaimed: z.object({
    invoiceNumber: z.string().trim().max(60).optional(), totalPaise: z.number().int().nonnegative().optional(), taxPaise: z.number().int().nonnegative().optional(),
    buyerGstin: z.string().trim().max(15).optional(), sellerGstin: z.string().trim().max(15).optional(),
    items: z.array(z.object({ lineNo: z.number().int().positive(), quantity: z.string().regex(/^\d+(\.\d{1,3})?$/).optional(), unitPricePaise: z.number().int().nonnegative().optional(), description: z.string().max(300).optional() })).max(200).optional(),
  }).default({}),
  evidence: z.array(evidenceSchema).max(20).default([]),
});
/** Buyer disputes. The seller's invoice is not changed; both sides' values are kept on the case. */
export async function disputeShared(actor: Actor, sharedId: string, expectedHash: string, input: unknown, orgId: string | null) {
  const d = disputeSchema.parse(input);
  const w = await whoAmI(actor, sharedId, orgId);
  if (!w || w.who.side !== "BUYER") throw new NotFoundDbError("not found");
  authorizeBuyer(actor, orgId, w.row.buyerUserId);
  if (orgId) assertCan(actor, "disputes:write", { orgId });
  return withTenant(w.who.ctx, async (tx) => {
    const [{ r }] = await call(tx.$queryRaw<{ r: { caseId: string } }[]>`SELECT respond_shared(${sharedId}::uuid, 'DISPUTE', ${expectedHash}, ${asJson(d)}::jsonb) AS r`);
    return r;
  });
}

// ───────────── Case actions ─────────────
export const creditNoteSchema = z.object({
  taxablePaise: z.number().int().nonnegative(), cgstPaise: z.number().int().nonnegative().default(0), sgstPaise: z.number().int().nonnegative().default(0), igstPaise: z.number().int().nonnegative().default(0),
  note: z.string().trim().min(3).max(2000),
});
const payloadSchemas: Record<CaseAction, z.ZodType> = {
  COMMENT: z.object({ note: z.string().trim().min(1).max(4000) }),
  ADD_EVIDENCE: z.object({ evidence: evidenceSchema }),
  SELLER_REJECT: z.object({ note: z.string().trim().min(3).max(2000) }),
  SELLER_CREDIT_NOTE: creditNoteSchema,
  SELLER_CANCEL: z.object({ note: z.string().trim().min(3).max(2000) }),
  BUYER_REOPEN: z.object({ note: z.string().trim().min(3).max(2000) }),
  BUYER_WITHDRAW: z.object({ note: z.string().trim().max(2000).optional() }),
  BUYER_ACCEPT_RESOLUTION: z.object({ note: z.string().trim().max(2000).optional() }),
};

export async function actOnCase(actor: Actor, caseId: string, action: CaseAction, payload: unknown, orgId: string | null) {
  const schema = payloadSchemas[action];
  if (!schema) throw new RuleError("Unknown action.", "22023");
  const body = schema.parse(payload ?? {});
  const ctx: TenantContext = orgId ? ctxFor(actor, orgId) : { userId: actor.userId, mode: "none" };
  const dc = await withTenant(ctx, (tx) => tx.discrepancyCase.findUnique({ where: { id: caseId }, select: { sharedTransactionId: true, sellerOrgId: true, buyerUserId: true } }));
  if (!dc) throw new NotFoundDbError("not found");
  const side: Side = orgId && dc.sellerOrgId === orgId ? "SELLER" : "BUYER";
  if (!orgId) assertCan(actor, "own_transactions:write", { ownerUserId: dc.buyerUserId ?? undefined });
  else {
    assertCan(actor, "disputes:write", { orgId });
    if (action === "SELLER_CREDIT_NOTE" || action === "SELLER_CANCEL") assertCan(actor, "sales:write", { orgId });
    if (action === "BUYER_ACCEPT_RESOLUTION") assertCan(actor, "purchases:write", { orgId });
  }
  if (side === "SELLER" && action.startsWith("BUYER_")) throw new ForbiddenError("disputes:write");
  if (side === "BUYER" && action.startsWith("SELLER_")) throw new ForbiddenError("disputes:write");

  return withTenant(ctx, async (tx) => {
    const [{ r }] = await call(tx.$queryRaw<{ r: Record<string, unknown> }[]>`SELECT case_action(${caseId}::uuid, ${action}, ${asJson(body)}::jsonb) AS r`);
    if (orgId && action === "SELLER_CREDIT_NOTE") {
      const c = r.credit as { taxablePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number };
      await postJournal(tx, {
        orgId, actor, event: "CREDIT_NOTE_ISSUED", sourceType: "discrepancy_event", sourceId: String(r.eventId), invoiceId: String(r.invoiceId), entryDate: new Date(), memo: "Credit note (dispute)",
        lines: creditNoteIssued({ taxablePaise: BigInt(c.taxablePaise), cgstPaise: BigInt(c.cgstPaise), sgstPaise: BigInt(c.sgstPaise), igstPaise: BigInt(c.igstPaise) }),
      });
    }
    if (orgId && action === "SELLER_CANCEL") await reverseInvoiceJournals(tx, orgId, actor, String(r.invoiceId), "Invoice cancelled after dispute");
    if (orgId && action === "BUYER_ACCEPT_RESOLUTION") await postBuyerAcceptance(tx, actor, orgId, r as unknown as { buyerTransactionId: string | null; snapshot?: Snapshot; credits?: SqlCredit[] });
    return { status: r.status as string, outcome: (r.outcome as string | undefined) ?? null };
  });
}

/** Where a discrepancy case is shown (its shared transaction), if the caller can see it. */
export async function sharedIdForCase(actor: Actor, caseId: string, orgId: string | null) {
  const ctx: TenantContext = orgId ? ctxFor(actor, orgId) : { userId: actor.userId, mode: "none" };
  const c = await withTenant(ctx, (tx) => tx.discrepancyCase.findUnique({ where: { id: caseId }, select: { sharedTransactionId: true } }));
  return c?.sharedTransactionId ?? null;
}

/** All transactions of the org (both sides of the engine), with the canonical shared status where linked. */
export async function listTransactions(actor: Actor, orgId: string) {
  const sales = can(actor, "sales:read", { orgId }), purchases = can(actor, "purchases:read", { orgId });
  if (!sales && !purchases) throw new ForbiddenError("sales:read");
  return withTenant(ctxFor(actor, orgId), (tx) =>
    tx.transaction.findMany({
      where: { orgId, type: { in: [...(sales ? (["SALE"] as const) : []), ...(purchases ? (["PURCHASE"] as const) : [])] } },
      orderBy: { occurredAt: "desc" }, take: 200,
      select: { id: true, txnNumber: true, type: true, status: true, relationship: true, amountPaise: true, occurredAt: true, reference: true, sharedTransactionId: true, shared: { select: { status: true, canonicalNumber: true } }, parties: { select: { role: true, nameSnapshot: true } } },
    }));
}
