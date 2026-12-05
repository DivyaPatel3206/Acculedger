import "server-only";
import type { Prisma } from "@prisma/client";
import { withTenant, type Tx } from "@/server/db/tenant";
import { assertCan, ForbiddenError, type Actor } from "@/server/security/permissions";
import { flatten, hasBlocking, reviewedSchema, toReviewed, validateInvoice, type Reviewed } from "@/server/extraction/reviewed";
import type { InvoiceFields, Issue } from "@/server/extraction/types";
import { recordAudit } from "./audit.service";
import { ctxFor } from "./business-profile.service";
import { duplicateIssues, getDocumentUrl, type PipelineDeps } from "./ocr-pipeline.service";
import { identityIssues, relationshipFor, type CounterpartyType, type OrgType } from "./relationship";
import { calculateGst, compareWithPrinted, needsReview } from "@/server/tax/gst-engine";
import { postJournal } from "@/server/accounting/ledger.service";
import { purchaseInvoiceRecorded, salesInvoiceIssued } from "@/server/accounting/posting-rules";
import { shareInTx, type ShareResult } from "@/server/sync/sync.service";

export class ConflictError extends Error {}
export class NotFoundError extends Error {}
export class ConfirmBlockedError extends Error {
  constructor(public issues: Issue[], message: string) { super(message); }
}
const json = (v: unknown) => v as Prisma.InputJsonValue;
const d = (s: string) => new Date(`${s}T00:00:00.000Z`);

const loadResult = (tx: Tx, orgId: string, resultId: string) =>
  tx.ocrResult.findFirst({ where: { id: resultId, orgId }, include: { job: { select: { id: true, documentId: true, status: true, stage: true } } } });

/** Everything the side-by-side screen needs. OCR text and candidates are returned unchanged next to the corrected structure. */
export async function getReview(actor: Actor, orgId: string, resultId: string, deps?: PipelineDeps) {
  assertCan(actor, "documents:read", { orgId });
  const data = await withTenant(ctxFor(actor, orgId), async (tx) => {
    const r = await loadResult(tx, orgId, resultId);
    if (!r) return null;
    const [pages, history, doc] = await Promise.all([
      tx.ocrPage.findMany({ where: { jobId: r.jobId }, orderBy: { pageNo: "asc" }, select: { pageNo: true, text: true, confidence: true, readable: true, engine: true } }),
      tx.documentFieldReview.findMany({ where: { ocrResultId: r.id }, orderBy: { createdAt: "desc" }, take: 200, select: { fieldName: true, extractedValue: true, correctedValue: true, reviewedBy: true, reviewedAt: true } }),
      tx.document.findUniqueOrThrow({ where: { id: r.job.documentId }, select: { id: true, fileName: true, mimeType: true } }),
    ]);
    return { r, pages, history, doc };
  });
  if (!data) return null;
  const file = await getDocumentUrl(actor, orgId, data.doc.id, deps);
  if (!file) return null;
  const candidates = data.r.fields as unknown as InvoiceFields;
  return {
    resultId: data.r.id, state: data.r.state, version: data.r.version, invoiceId: data.r.invoiceId, engine: data.r.engine, extractor: data.r.extractor,
    document: data.doc, fileUrl: file.url, fileUrlExpiresInSeconds: file.expiresInSeconds,
    pages: data.pages.map((p) => ({ ...p, confidence: p.confidence === null ? null : Number(p.confidence) })),
    candidates, original: toReviewed(candidates), reviewed: (data.r.reviewed as Reviewed | null) ?? toReviewed(candidates),
    issues: (data.r.validation as Issue[] | null) ?? [], history: data.history,
  };
}

/** Saves a human correction. The OCR candidates and recognized text are untouched; each changed field gets a history row. */
export async function saveReview(actor: Actor, orgId: string, resultId: string, input: unknown, expectedVersion: number) {
  assertCan(actor, "documents:write", { orgId });
  const next = reviewedSchema.parse(input);
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const r = await loadResult(tx, orgId, resultId);
    if (!r) throw new NotFoundError("Review not found");
    if (r.state === "CONFIRMED" || r.state === "REJECTED") throw new ConflictError("This invoice is already finalized.");
    if (r.version !== expectedVersion) throw new ConflictError("Someone else changed this review. Reload to continue.");
    const original = toReviewed(r.fields as unknown as InvoiceFields);
    const before = flatten((r.reviewed as Reviewed | null) ?? original), after = flatten(next), orig = flatten(original);
    const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((k) => (before[k] ?? null) !== (after[k] ?? null));
    if (changed.length)
      await tx.documentFieldReview.createMany({
        data: changed.map((k) => ({ orgId, ocrResultId: r.id, fieldName: k, extractedValue: orig[k] ?? null, correctedValue: after[k] ?? null, status: (after[k] ?? null) === (orig[k] ?? null) ? ("ACCEPTED" as const) : ("CORRECTED" as const), reviewedBy: actor.userId, reviewedAt: new Date() })),
      });
    const issues = [...validateInvoice(next), ...(await duplicateIssues(tx, orgId, next, r.id))];
    const upd = await tx.ocrResult.updateMany({ where: { id: r.id, orgId, version: expectedVersion }, data: { reviewed: json(next), validation: json(issues), state: "IN_REVIEW", version: { increment: 1 } } });
    if (upd.count !== 1) throw new ConflictError("Someone else changed this review. Reload to continue.");
    await recordAudit(tx, { orgId, actor, action: "ocr.review_saved", entityType: "ocr_result", entityId: r.id, after: { changedFields: changed } });
    return { version: expectedVersion + 1, issues };
  });
}

export type ConfirmInput = { kind: "SALES" | "PURCHASE"; counterpartyType: CounterpartyType; acknowledgeWarnings: boolean; expectedVersion: number };
export type ConfirmOutcome = {
  invoiceId: string; transactionId: string; txnNumber: string; idempotent: boolean;
  /** Day 4: sales invoices are offered to the resolved buyer in the same DB transaction. */
  sync?: ShareResult;
  tax?: { ruleVersion: string | null; supplyType: string; reviewRequired: boolean; reasons: { code: string; message: string }[] };
};

/**
 * REVIEWED → CONFIRMED. One database transaction creates the invoice, items, transaction, parties and audit rows,
 * or nothing. The server re-validates; OCR completion or an earlier "valid" screen is never trusted.
 */
export async function confirmInvoice(actor: Actor, orgId: string, resultId: string, input: ConfirmInput): Promise<ConfirmOutcome> {
  assertCan(actor, "documents:write", { orgId });
  assertCan(actor, input.kind === "SALES" ? "sales:write" : "purchases:write", { orgId });
  const me = actor.membership;
  if (!me || me.orgId !== orgId) throw new ForbiddenError("documents:write");
  const rel = relationshipFor(me.orgType as OrgType, input.kind, input.counterpartyType);
  try {
    return await withTenant(ctxFor(actor, orgId), async (tx) => {
      // Row lock serializes concurrent confirms of the same result; the second sees CONFIRMED and returns the first's transaction.
      await tx.$queryRaw`SELECT id FROM ocr_results WHERE id = ${resultId}::uuid AND "orgId" = ${orgId}::uuid FOR UPDATE`;
      const r = await loadResult(tx, orgId, resultId);
      if (!r) throw new NotFoundError("Review not found");
      if (r.state === "CONFIRMED" && r.invoiceId) {
        const t = await tx.transaction.findFirstOrThrow({ where: { orgId, invoiceId: r.invoiceId }, select: { id: true, txnNumber: true } });
        return { invoiceId: r.invoiceId, transactionId: t.id, txnNumber: t.txnNumber!, idempotent: true };
      }
      if (r.state === "REJECTED") throw new ConflictError("This upload was rejected.");
      if (r.job.status !== "COMPLETED") throw new ConflictError("OCR has not finished for this document.");
      if (r.version !== input.expectedVersion) throw new ConflictError("The review changed since you loaded it. Reload and check it again.");
      const rv = (r.reviewed as Reviewed | null) ?? toReviewed(r.fields as unknown as InvoiceFields);
      const parsed = reviewedSchema.parse(rv);
      const profile = await tx.businessProfile.findUnique({ where: { orgId }, select: { gstin: true, stateCode: true } });
      const issues = [...validateInvoice(parsed), ...identityIssues(input.kind, profile?.gstin, parsed), ...(await duplicateIssues(tx, orgId, parsed, r.id))];
      // A supplier already sent this exact invoice through AccuLedger: accept it from the inbox instead of recording it twice.
      if (input.kind === "PURCHASE" && parsed.invoiceNumber && parsed.sellerGstin) {
        const shared = await tx.sharedTransaction.findFirst({
          where: { buyerOrgId: orgId, status: { not: "CANCELLED" }, AND: [{ snapshot: { path: ["invoiceNumber"], equals: parsed.invoiceNumber } }, { snapshot: { path: ["supplier", "gstin"], equals: parsed.sellerGstin } }] },
          select: { id: true },
        });
        if (shared) issues.push({ severity: "error", code: "SHARED_BY_SUPPLIER", field: "invoiceNumber", message: "Your supplier already sent this invoice through AccuLedger. Accept or dispute it from Purchases instead of recording it again." });
      }
      if (hasBlocking(issues)) throw new ConfirmBlockedError(issues, "Resolve the errors before confirming.");
      if (issues.length && !input.acknowledgeWarnings) throw new ConfirmBlockedError(issues, "Acknowledge the warnings to confirm.");

      const taxable = BigInt(parsed.taxableValuePaise!), other = BigInt(parsed.otherChargesPaise ?? 0);
      const cgst = BigInt(parsed.cgstPaise ?? 0), sgst = BigInt(parsed.sgstPaise ?? 0), igst = BigInt(parsed.igstPaise ?? 0);
      const tax = cgst + sgst + igst, subtotal = taxable + other;
      const itemsTaxable = parsed.items.reduce((a, i) => a + BigInt(i.taxablePaise ?? 0), 0n);
      // Counterparty directory link (own org's directory only; nothing is created implicitly).
      const cpGstin = input.kind === "SALES" ? parsed.buyerGstin : parsed.sellerGstin;
      const cust = input.kind === "SALES" && cpGstin ? await tx.customer.findFirst({ where: { orgId, gstin: cpGstin }, select: { id: true, linkedUserId: true, linkedOrgId: true } }) : null;
      const sup = input.kind === "PURCHASE" && cpGstin ? await tx.supplier.findFirst({ where: { orgId, gstin: cpGstin }, select: { id: true, linkedOrgId: true } }) : null;

      // GST engine: intra/inter-state from the transaction context (supplier state vs place of supply), rule set by
      // invoice date. The printed tax is kept as recorded; differences are flagged for human review, never corrected.
      const engineLines = parsed.items.map((it) => ({ taxablePaise: BigInt(it.taxablePaise ?? 0), rateBp: it.taxRateBp, hsn: it.hsn }));
      const gst = calculateGst({
        supplyDate: parsed.invoiceDate!,
        supplierStateCode: parsed.sellerGstin?.slice(0, 2) ?? (input.kind === "SALES" ? profile?.stateCode ?? null : null),
        placeOfSupplyStateCode: parsed.buyerGstin?.slice(0, 2) ?? null, // B2C place of supply is not inferred
      }, engineLines);
      const taxReasons = [...gst.reviewReasons, ...(engineLines.every((l) => l.rateBp !== null) ? compareWithPrinted(gst, { cgstPaise: cgst, sgstPaise: sgst, igstPaise: igst }) : [])];

      const invoice = await tx.invoice.create({
        data: {
          orgId, kind: input.kind, number: parsed.invoiceNumber!, status: "ISSUED", source: "OCR",
          issueDate: d(parsed.invoiceDate!), dueDate: parsed.dueDate ? d(parsed.dueDate) : null,
          sellerName: parsed.sellerName, sellerGstin: parsed.sellerGstin ?? "", buyerName: parsed.buyerName, buyerGstin: parsed.buyerGstin,
          poReference: parsed.poReference, paymentTerms: parsed.paymentTerms,
          subtotalPaise: subtotal, otherChargesPaise: other, cgstPaise: cgst, sgstPaise: sgst, igstPaise: igst, taxPaise: tax, totalPaise: subtotal + tax,
          customerId: cust?.id, supplierId: sup?.id, customerUserId: cust?.linkedUserId ?? null, createdBy: actor.userId,
          taxRuleVersion: gst.ruleVersion, supplyType: gst.supplyType, taxReviewRequired: needsReview(taxReasons), taxReviewNotes: json(taxReasons),
          placeOfSupplyState: (parsed.buyerGstin ?? parsed.sellerGstin)?.slice(0, 2),
          items: {
            create: parsed.items.map((it, i) => {
              const t = BigInt(it.taxablePaise ?? 0);
              // Per-line tax: the printed rate if present, otherwise the invoice tax allocated pro-rata. Derived, so it is stated in the docs.
              const lt = it.taxRateBp !== null ? (t * BigInt(it.taxRateBp) + 5000n) / 10000n : itemsTaxable > 0n ? (tax * t * 2n + itemsTaxable) / (itemsTaxable * 2n) : 0n;
              return { orgId, lineNo: i + 1, description: it.description!, hsnCode: it.hsn, unit: it.unit, discountPaise: BigInt(it.discountPaise ?? 0), quantity: it.quantity!, unitPricePaise: BigInt(it.unitPricePaise ?? 0), taxRateBp: it.taxRateBp ?? (t > 0n ? Number((lt * 10000n + t / 2n) / t) : 0), taxablePaise: t, taxPaise: lt, totalPaise: t + lt };
            }),
          },
        },
        select: { id: true },
      });
      const year = new Date().getUTCFullYear();
      const [{ n }] = await tx.$queryRaw<{ n: string }[]>`SELECT next_txn_number(${year}::int) AS n`;
      const own = { name: input.kind === "SALES" ? parsed.sellerName! : parsed.buyerName!, gstin: input.kind === "SALES" ? parsed.sellerGstin : parsed.buyerGstin };
      const cp = { name: input.kind === "SALES" ? parsed.buyerName! : parsed.sellerName!, gstin: cpGstin };
      const txn = await tx.transaction.create({
        data: {
          orgId, type: input.kind === "SALES" ? "SALE" : "PURCHASE", status: "PENDING", occurredAt: d(parsed.invoiceDate!), amountPaise: subtotal + tax,
          invoiceId: invoice.id, reference: parsed.invoiceNumber, txnNumber: n, relationship: rel,
          dueDate: parsed.dueDate ? d(parsed.dueDate) : null, paymentTerms: parsed.paymentTerms, createdBy: actor.userId,
          parties: {
            create: [
              { orgId, role: "SELLER", nameSnapshot: input.kind === "SALES" ? own.name : cp.name, gstinSnapshot: input.kind === "SALES" ? own.gstin : cp.gstin, partyOrgId: input.kind === "SALES" ? orgId : (sup?.linkedOrgId ?? null) },
              { orgId, role: "BUYER", nameSnapshot: input.kind === "SALES" ? cp.name : own.name, gstinSnapshot: input.kind === "SALES" ? cp.gstin : own.gstin, partyOrgId: input.kind === "SALES" ? (cust?.linkedOrgId ?? null) : orgId, partyUserId: input.kind === "SALES" ? (cust?.linkedUserId ?? null) : null },
            ],
          },
        },
        select: { id: true },
      });
      // Accounting: one journal per invoice (idempotent key = invoice id). An issued sale is a receivable, not cash.
      const amounts = { subtotalPaise: subtotal, cgstPaise: cgst, sgstPaise: sgst, igstPaise: igst, totalPaise: subtotal + tax };
      if (amounts.totalPaise > 0n)
        await postJournal(tx, {
          orgId, actor, event: input.kind === "SALES" ? "SALES_INVOICE_ISSUED" : "PURCHASE_INVOICE_RECORDED", sourceType: "invoice", sourceId: invoice.id, invoiceId: invoice.id,
          entryDate: d(parsed.invoiceDate!), memo: `${input.kind === "SALES" ? "Sale" : "Purchase"} ${parsed.invoiceNumber}`,
          lines: input.kind === "SALES" ? salesInvoiceIssued(amounts) : purchaseInvoiceRecorded(amounts),
        });
      await tx.ocrResult.update({ where: { id: r.id }, data: { state: "CONFIRMED", invoiceId: invoice.id, confirmedAt: new Date(), confirmedBy: actor.userId, reviewed: json(parsed), validation: json(issues) } });
      await tx.ocrJob.update({ where: { id: r.job.id }, data: { stage: "CONFIRMED" } });
      await tx.document.update({ where: { id: r.job.documentId }, data: { invoiceId: invoice.id } });
      await recordAudit(tx, { orgId, actor, action: "invoice.confirmed_from_ocr", entityType: "invoice", entityId: invoice.id, after: { kind: input.kind, relationship: rel, txnNumber: n, warningCodes: issues.map((i) => i.code), totalPaise: Number(subtotal + tax) } });
      await recordAudit(tx, { orgId, actor, action: "transaction.created", entityType: "transaction", entityId: txn.id, after: { txnNumber: n, relationship: rel } });
      // Seller side: offer the invoice to the resolved buyer (exact GSTIN + explicit link only). Resolution failures
      // are reported in `sync` and do not undo the seller's own confirmation.
      const sync = input.kind === "SALES" ? await shareInTx(tx, invoice.id) : undefined;
      return { invoiceId: invoice.id, transactionId: txn.id, txnNumber: n, idempotent: false, sync, tax: { ruleVersion: gst.ruleVersion, supplyType: gst.supplyType, reviewRequired: needsReview(taxReasons), reasons: taxReasons } };
    });
  } catch (e) {
    if ((e as { code?: string }).code === "P2002" && /sellerGstin|invoices/.test(JSON.stringify((e as { meta?: unknown }).meta) + String((e as Error).message))) throw new ConfirmBlockedError([{ severity: "error", code: "DUPLICATE_INVOICE", field: "invoiceNumber", message: "This invoice was already recorded." }], "Duplicate invoice");
    throw e;
  }
}
