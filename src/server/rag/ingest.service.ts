import "server-only";
import { getEnv } from "@/lib/env";
import { inr } from "@/lib/format";
import { withTenant, type TenantContext, type Tx } from "@/server/db/tenant";
import { NotFoundDbError, RuleError } from "@/server/db/pg-errors";
import { assertCan, type Actor } from "@/server/security/permissions";
import { ctxFor } from "@/server/services/business-profile.service";
import { recordAudit } from "@/server/services/audit.service";
import { getLlm, type Embedder } from "@/server/llm";
import { localDate } from "@/server/reminders/plan";
import * as q from "@/server/analytics/queries";
import { completeMonths } from "@/server/analytics/periods";
import { chunk, mask, normalize, sha256, type Page } from "./text";
import { logUsage } from "./usage";

/**
 * Knowledge-base ingestion. What is indexed (deliberately not every financial record):
 *  - OCR text of uploaded invoices/receipts and PDFs (OCR_INVOICE / UPLOADED_PDF)
 *  - master data descriptions: products, suppliers, customers (contact details masked)
 *  - free-text terms/notes on invoices that have them (SALES_RECORD / PURCHASE_RECORD) — amounts stay in the database
 *  - monthly business summaries (BUSINESS_SUMMARY), generated from exact aggregates
 *  - GST/accounting reference and business report text added by an owner/accountant
 * Numbers in indexed text are for context only: answers to "how much" questions come from the analytics tools.
 *
 * Lifecycle: unchanged content (same hash of normalized+masked text) is skipped; changed content creates a new
 * version and supersedes the old one; deletion removes chunks and embeddings and keeps a DELETED marker row.
 */
export type SourceType = "OCR_INVOICE" | "UPLOADED_PDF" | "BUSINESS_REPORT" | "SALES_RECORD" | "PURCHASE_RECORD" | "PRODUCT" | "SUPPLIER" | "CUSTOMER" | "GST_REFERENCE" | "ACCOUNTING_REFERENCE" | "BUSINESS_SUMMARY";
type Resource = "documents" | "sales" | "purchases" | "parties" | "products" | "gst" | "reports" | "ledger";
export const SOURCE_RESOURCE: Record<SourceType, Resource> = {
  OCR_INVOICE: "documents", UPLOADED_PDF: "documents", BUSINESS_REPORT: "reports", SALES_RECORD: "sales", PURCHASE_RECORD: "purchases",
  PRODUCT: "products", SUPPLIER: "parties", CUSTOMER: "parties", GST_REFERENCE: "gst", ACCOUNTING_REFERENCE: "ledger", BUSINESS_SUMMARY: "reports",
};
export type Source =
  | { type: "OCR_INVOICE" | "UPLOADED_PDF"; documentId: string }
  | { type: "PRODUCT" | "SUPPLIER" | "CUSTOMER" | "SALES_RECORD" | "PURCHASE_RECORD"; id: string }
  | { type: "BUSINESS_SUMMARY"; month: string }
  | { type: "GST_REFERENCE" | "ACCOUNTING_REFERENCE" | "BUSINESS_REPORT"; recordId: string; title: string; text: string };
type Loaded = { sourceRecordId: string; title: string; pages: Page[]; storageDocumentId?: string | null } | null;
export type IngestOutcome = { status: "DONE" | "UNCHANGED" | "DELETED" | "SKIPPED"; documentId: string | null; chunks: number; embedded: boolean; warning?: string };

const EMBED_BATCH = 16;

async function load(tx: Tx, orgId: string, s: Source): Promise<Loaded> {
  switch (s.type) {
    case "OCR_INVOICE": case "UPLOADED_PDF": {
      const d = await tx.document.findFirst({ where: { id: s.documentId, orgId, status: { not: "DELETED" } }, select: { id: true, fileName: true, invoice: { select: { number: true } }, ocrJobs: { where: { status: "COMPLETED" }, orderBy: { completedAt: "desc" }, take: 1, select: { pages: { orderBy: { pageNo: "asc" }, select: { pageNo: true, text: true, readable: true } } } } } });
      if (!d) return null;
      const pages = (d.ocrJobs[0]?.pages ?? []).filter((p) => p.readable && p.text.trim()).map((p) => ({ page: p.pageNo, text: p.text }));
      return { sourceRecordId: d.id, title: d.invoice ? `${d.fileName} (invoice ${d.invoice.number})` : d.fileName, pages, storageDocumentId: d.id };
    }
    case "PRODUCT": {
      // purchase cost is deliberately not indexed (supplier pricing stays in the database behind products:read)
      const p = await tx.product.findFirst({ where: { id: s.id, orgId }, select: { id: true, name: true, sku: true, unit: true, isActive: true, gstRateBp: true, hsnConfirmedAt: true, hsnCode: { select: { code: true, description: true } } } });
      if (!p) return null;
      const hsn = p.hsnCode ? `HSN/SAC ${p.hsnCode.code} (${p.hsnConfirmedAt ? "confirmed" : "not confirmed"}): ${p.hsnCode.description}.` : "No HSN/SAC code recorded.";
      return { sourceRecordId: p.id, title: `Product: ${p.name}`, pages: [{ page: null, section: "Product", text: `Product ${p.name} (SKU ${p.sku}), unit ${p.unit}, GST rate ${p.gstRateBp / 100}%${p.isActive ? "" : ", inactive"}.\n${hsn}` }] };
    }
    case "SUPPLIER": case "CUSTOMER": {
      const sel = { id: true, name: true, gstin: true, email: true, phone: true } as const;
      const r = s.type === "SUPPLIER" ? await tx.supplier.findFirst({ where: { id: s.id, orgId }, select: sel }) : await tx.customer.findFirst({ where: { id: s.id, orgId }, select: sel });
      if (!r) return null;
      const label = s.type === "SUPPLIER" ? "Supplier" : "Customer";
      // identifiers pass through mask() before storage; only their presence is useful for retrieval
      return { sourceRecordId: r.id, title: `${label}: ${r.name}`, pages: [{ page: null, section: label, text: `${label} ${r.name}.${r.gstin ? ` GSTIN ${r.gstin}.` : " No GSTIN recorded."}${r.email ? ` Email ${r.email}.` : ""}${r.phone ? ` Phone ${r.phone}.` : ""}` }] };
    }
    case "SALES_RECORD": case "PURCHASE_RECORD": {
      const v = await tx.invoice.findFirst({ where: { id: s.id, orgId, kind: s.type === "SALES_RECORD" ? "SALES" : "PURCHASE", status: { in: ["ISSUED", "PARTIALLY_PAID", "PAID"] } }, select: { id: true, number: true, notes: true, paymentTerms: true, poReference: true, buyerName: true, sellerName: true } });
      if (!v || !(v.notes?.trim() || v.paymentTerms?.trim())) return null; // nothing descriptive to index
      const who = s.type === "SALES_RECORD" ? `customer ${v.buyerName ?? "unknown"}` : `supplier ${v.sellerName ?? "unknown"}`;
      return { sourceRecordId: v.id, title: `Invoice ${v.number} notes`, pages: [{ page: null, section: "Terms and notes", text: [`Invoice ${v.number} with ${who}.`, v.paymentTerms ? `Payment terms: ${v.paymentTerms}` : "", v.poReference ? `PO reference: ${v.poReference}` : "", v.notes ? `Notes: ${v.notes}` : ""].filter(Boolean).join("\n") }] };
    }
    case "BUSINESS_SUMMARY": {
      if (!/^\d{4}-\d{2}$/.test(s.month)) throw new RuleError("Month must be YYYY-MM.", "22023");
      const [y, m] = s.month.split("-").map(Number);
      const from = `${s.month}-01`, to = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10), tz = getEnv().APP_TIMEZONE;
      const [l, cash, st, prods, custs] = await Promise.all([q.ledgerPeriod(tx, orgId, from, to), q.cashFlow(tx, orgId, from, to, tz), q.invoiceStats(tx, orgId, from, to), q.topProducts(tx, orgId, "SALES", from, to, 5), q.topParties(tx, orgId, "SALES", from, to, 5)]);
      if (st.sales + st.purchases === 0 && cash.inCount + cash.outCount === 0) return null;
      const text = [
        `Business summary for ${s.month} (generated from recorded data; figures are exact database totals at generation time).`,
        `Net sales ${inr(l.pl.netSalesPaise)} from ${st.sales} sales invoices; net purchases ${inr(l.pl.netPurchasesPaise)} from ${st.purchases} purchase invoices.`,
        `Payments received ${inr(cash.inPaise)} (${cash.inCount}); payments made ${inr(cash.outPaise)} (${cash.outCount}).`,
        `Output GST ${inr(l.outputGstPaise)}; input GST ${inr(l.inputGstPaise)} (indicative).`,
        prods.length ? `Top products: ${prods.map((p) => `${p.label} ${inr(p.value)}`).join("; ")}.` : "",
        custs.length ? `Top customers: ${custs.map((c) => `${c.label} ${inr(c.value)}`).join("; ")}.` : "",
        st.voided ? `${st.voided} invoices were cancelled or void and are excluded.` : "",
      ].filter(Boolean).join("\n");
      return { sourceRecordId: s.month, title: `Business summary ${s.month}`, pages: [{ page: null, section: "Monthly summary", text }] };
    }
    default:
      return { sourceRecordId: s.recordId.slice(0, 120), title: s.title.slice(0, 200), pages: s.text.split(/\f/).map((t, i, a) => ({ page: a.length > 1 ? i + 1 : null, text: t })) };
  }
}

async function embedChunks(tx: Tx, ctx: TenantContext & { orgId: string }, embedder: Embedder, chunks: { id: string; content: string }[]) {
  for (let i = 0; i < chunks.length; i += EMBED_BATCH) {
    const batch = chunks.slice(i, i + EMBED_BATCH), t0 = Date.now();
    try {
      const r = await embedder.embed(batch.map((c) => c.content));
      for (let j = 0; j < batch.length; j++)
        await tx.$executeRaw`INSERT INTO rag_embeddings ("orgId", "chunkId", provider, model, dims, embedding)
          VALUES (${ctx.orgId}::uuid, ${batch[j].id}::uuid, ${embedder.provider}, ${r.model}, ${r.dims}::int, ${r.vectors[j]}::real[]::vector)
          ON CONFLICT ("chunkId", model) DO NOTHING`;
      await logUsage(tx, { orgId: ctx.orgId, userId: ctx.userId, kind: "EMBEDDING", purpose: "INGEST", provider: embedder.provider, model: embedder.model, usage: { promptTokens: r.promptTokens, completionTokens: 0 }, latencyMs: Date.now() - t0, status: "OK" });
    } catch (e) {
      await logUsage(tx, { orgId: ctx.orgId, userId: ctx.userId, kind: "EMBEDDING", purpose: "INGEST", provider: embedder.provider, model: embedder.model, usage: null, latencyMs: Date.now() - t0, status: "ERROR", error: e });
      return { ok: false as const, error: e };
    }
  }
  return { ok: true as const };
}

/** Core ingestion inside an existing tenant context (used by services and the OCR pipeline hook). */
export async function ingestWithContext(ctx: TenantContext & { orgId: string }, s: Source, opts: { force?: boolean } = {}): Promise<IngestOutcome> {
  const orgId = ctx.orgId, { embedder } = getLlm();
  return withTenant(ctx, async (tx) => {
    const loaded = await load(tx, orgId, s);
    const sourceRecordId = loaded?.sourceRecordId ?? ("documentId" in s ? s.documentId : "id" in s ? s.id : "month" in s ? s.month : s.recordId);
    const job = await tx.ragIngestionJob.create({ data: { orgId, sourceType: s.type, sourceRecordId, status: "RUNNING", stage: "LOAD", createdBy: ctx.userId }, select: { id: true } });
    const finish = (data: Record<string, unknown>) => tx.ragIngestionJob.update({ where: { id: job.id }, data: { ...data, finishedAt: new Date() } });
    const active = await tx.ragDocument.findFirst({ where: { orgId, sourceType: s.type, sourceRecordId, status: "ACTIVE" }, select: { id: true, version: true, contentHash: true } });
    const maxVersion = await tx.ragDocument.aggregate({ where: { orgId, sourceType: s.type, sourceRecordId }, _max: { version: true } });
    const cleaned = (loaded?.pages ?? []).map((p) => ({ ...p, text: mask(normalize(p.text)).text })).filter((p) => p.text);
    if (!loaded || cleaned.length === 0) {
      if (active) await removeActive(tx, active.id);
      await finish({ status: active ? "DELETED" : "DONE", stage: "NO_TEXT", documentId: active?.id ?? null, chunkCount: 0 });
      return { status: active ? "DELETED" : "SKIPPED", documentId: active?.id ?? null, chunks: 0, embedded: false };
    }
    const contentHash = sha256(cleaned.map((p) => `${p.page ?? ""}\u0001${p.section ?? ""}\u0001${p.text}`).join("\u0002"));
    if (active && active.contentHash === contentHash && !opts.force) {
      const missing = embedder ? await tx.$queryRaw<{ id: string; content: string }[]>`
        SELECT c.id, c.content FROM rag_document_chunks c WHERE c."documentId" = ${active.id}::uuid
          AND NOT EXISTS (SELECT 1 FROM rag_embeddings e WHERE e."chunkId" = c.id AND e.model = ${embedder.model}) ORDER BY c."chunkIndex"` : [];
      const emb = embedder && missing.length ? await embedChunks(tx, ctx, embedder, missing) : { ok: true as const };
      await finish({ status: "UNCHANGED", stage: missing.length ? "EMBED_MISSING" : "HASH_MATCH", documentId: active.id, embeddingModel: embedder?.model ?? null, error: emb.ok ? null : "EMBEDDING_FAILED" });
      return { status: "UNCHANGED", documentId: active.id, chunks: 0, embedded: emb.ok && !!embedder };
    }
    if (active) await tx.ragDocument.update({ where: { id: active.id }, data: { status: "SUPERSEDED", updatedAt: new Date() } });
    const doc = await tx.ragDocument.create({
      data: { orgId, sourceType: s.type, sourceRecordId, title: loaded.title, version: (maxVersion._max.version ?? 0) + 1, contentHash, requiredResource: SOURCE_RESOURCE[s.type], storageDocumentId: loaded.storageDocumentId ?? null, pageCount: cleaned.some((p) => p.page) ? cleaned.length : null, createdBy: ctx.userId },
      select: { id: true },
    });
    if (active) await tx.ragDocumentChunk.deleteMany({ where: { documentId: active.id } }); // old text is not retained
    const chunks = chunk(cleaned);
    await tx.ragDocumentChunk.createMany({ data: chunks.map((c) => ({ orgId, documentId: doc.id, chunkIndex: c.index, page: c.page, section: c.section, content: c.content, contentHash: c.contentHash, tokenCount: c.tokenCount })) });
    const stored = await tx.ragDocumentChunk.findMany({ where: { documentId: doc.id }, orderBy: { chunkIndex: "asc" }, select: { id: true, content: true } });
    const emb = embedder ? await embedChunks(tx, ctx, embedder, stored) : { ok: false as const, error: null };
    await finish({ status: "DONE", stage: emb.ok ? "EMBEDDED" : "KEYWORD_ONLY", documentId: doc.id, chunkCount: chunks.length, embeddingModel: emb.ok ? embedder!.model : null, error: emb.ok ? null : embedder ? "EMBEDDING_FAILED" : null });
    return { status: "DONE", documentId: doc.id, chunks: chunks.length, embedded: emb.ok, warning: emb.ok ? undefined : "Indexed for keyword search only (embeddings unavailable)." };
  });
}
async function removeActive(tx: Tx, id: string) {
  await tx.ragDocumentChunk.deleteMany({ where: { documentId: id } });
  await tx.ragDocument.update({ where: { id }, data: { status: "DELETED", deletedAt: new Date(), updatedAt: new Date() } });
}

/** Indexing writes to the knowledge base (documents:write) and must not expose more than the actor may read. */
export async function ingest(actor: Actor, orgId: string, s: Source, opts: { force?: boolean } = {}) {
  assertCan(actor, "documents:write", { orgId });
  assertCan(actor, `${SOURCE_RESOURCE[s.type]}:read`, { orgId });
  if (actor.persona === "AUDITOR") throw new RuleError("Auditors cannot change the knowledge base.", "42501");
  const out = await ingestWithContext({ ...ctxFor(actor, orgId), orgId }, s, opts);
  await withTenant(ctxFor(actor, orgId), (tx) => recordAudit(tx, { orgId, actor, action: "rag.indexed", entityType: "rag_document", entityId: out.documentId ?? undefined, after: { sourceType: s.type, status: out.status, chunks: out.chunks } }));
  return out;
}

/** Removes a source from the knowledge base (chunks and embeddings are deleted; a DELETED marker remains). */
export async function removeSource(actor: Actor, orgId: string, sourceType: SourceType, sourceRecordId: string) {
  assertCan(actor, "documents:write", { orgId });
  if (actor.persona === "AUDITOR") throw new RuleError("Auditors cannot change the knowledge base.", "42501");
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const d = await tx.ragDocument.findFirst({ where: { orgId, sourceType, sourceRecordId, status: "ACTIVE" }, select: { id: true } });
    if (!d) throw new NotFoundDbError();
    await removeActive(tx, d.id);
    await tx.ragIngestionJob.create({ data: { orgId, documentId: d.id, sourceType, sourceRecordId, status: "DELETED", stage: "REMOVED", createdBy: actor.userId, finishedAt: new Date() } });
    await recordAudit(tx, { orgId, actor, action: "rag.removed", entityType: "rag_document", entityId: d.id, after: { sourceType } });
    return { removed: true };
  });
}

/**
 * Rebuilds the organization's index: OCR documents, master data, invoice notes, and the last 12 monthly summaries.
 * Unchanged sources are skipped (and only missing embeddings are filled), so this is safe to re-run, e.g. after
 * changing RAG_EMBEDDING_MODEL.
 */
export async function reindexOrganization(actor: Actor, orgId: string, opts: { force?: boolean } = {}) {
  assertCan(actor, "documents:write", { orgId });
  assertCan(actor, "reports:read", { orgId });
  if (actor.persona === "AUDITOR") throw new RuleError("Auditors cannot change the knowledge base.", "42501");
  return reindexIn({ ...ctxFor(actor, orgId), orgId }, actor, orgId, opts);
}
/** Day 9: the reindex itself; the daily job calls it nightly as the system user (unchanged sources are skipped). */
export async function reindexIn(ctx: TenantContext & { orgId: string }, actor: Actor, orgId: string, opts: { force?: boolean } = {}) {
  const ids = await withTenant(ctx, async (tx) => ({
    docs: await tx.document.findMany({ where: { orgId, status: { not: "DELETED" }, ocrJobs: { some: { status: "COMPLETED" } } }, select: { id: true, mimeType: true }, take: 500 }),
    products: await tx.product.findMany({ where: { orgId }, select: { id: true }, take: 2000 }),
    suppliers: await tx.supplier.findMany({ where: { orgId }, select: { id: true }, take: 2000 }),
    customers: await tx.customer.findMany({ where: { orgId }, select: { id: true }, take: 2000 }),
    notes: await tx.invoice.findMany({ where: { orgId, status: { in: ["ISSUED", "PARTIALLY_PAID", "PAID"] }, OR: [{ notes: { not: null } }, { paymentTerms: { not: null } }] }, select: { id: true, kind: true }, orderBy: { issueDate: "desc" }, take: 500 }),
  }));
  const sources: Source[] = [
    ...ids.docs.map((d): Source => ({ type: d.mimeType === "application/pdf" ? "UPLOADED_PDF" : "OCR_INVOICE", documentId: d.id })),
    ...ids.products.map((p): Source => ({ type: "PRODUCT", id: p.id })),
    ...ids.suppliers.map((p): Source => ({ type: "SUPPLIER", id: p.id })),
    ...ids.customers.map((p): Source => ({ type: "CUSTOMER", id: p.id })),
    ...ids.notes.map((n): Source => ({ type: n.kind === "SALES" ? "SALES_RECORD" : "PURCHASE_RECORD", id: n.id })),
    ...completeMonths(localDate(new Date(), getEnv().APP_TIMEZONE), 12).months.map((month): Source => ({ type: "BUSINESS_SUMMARY", month })),
  ];
  const tally: Record<string, number> = {};
  let failed = 0;
  for (const s of sources) {
    try { const r = await ingestWithContext(ctx, s, opts); tally[r.status] = (tally[r.status] ?? 0) + 1; }
    catch { failed++; }
  }
  await withTenant(ctx, (tx) => recordAudit(tx, { orgId, actor, action: "rag.reindexed", entityType: "organization", entityId: orgId, after: { ...tally, failed } }));
  return { ...tally, failed, total: sources.length } as Partial<Record<IngestOutcome["status"], number>> & { failed: number; total: number };
}

/** Best-effort hook after OCR completes. Indexing failure never fails the OCR job. */
export async function indexDocumentQuietly(orgId: string, userId: string, documentId: string, mimeType: string) {
  try { await ingestWithContext({ userId, orgId, mode: "member" }, { type: mimeType === "application/pdf" ? "UPLOADED_PDF" : "OCR_INVOICE", documentId }); }
  catch (e) { console.warn("rag: document indexing failed", { documentId, error: (e as Error).name }); }
}

/** Index status for the assistant page. */
export async function indexStatus(actor: Actor, orgId: string) {
  assertCan(actor, "documents:read", { orgId });
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const docs = await tx.ragDocument.groupBy({ by: ["sourceType"], where: { orgId, status: "ACTIVE" }, _count: { _all: true } });
    const [emb] = await tx.$queryRaw<{ chunks: number; embedded: number; models: string[] | null }[]>`
      SELECT (SELECT count(*)::int FROM rag_document_chunks c JOIN rag_documents d ON d.id = c."documentId" WHERE d."orgId" = ${orgId}::uuid AND d.status = 'ACTIVE') AS chunks,
             (SELECT count(DISTINCT e."chunkId")::int FROM rag_embeddings e JOIN rag_document_chunks c ON c.id = e."chunkId" JOIN rag_documents d ON d.id = c."documentId" WHERE d."orgId" = ${orgId}::uuid AND d.status = 'ACTIVE') AS embedded,
             (SELECT array_agg(DISTINCT model) FROM rag_embeddings WHERE "orgId" = ${orgId}::uuid) AS models`;
    const lastJob = await tx.ragIngestionJob.findFirst({ where: { orgId }, orderBy: { createdAt: "desc" }, select: { createdAt: true, status: true } });
    return { bySource: Object.fromEntries(docs.map((d) => [d.sourceType, d._count._all])), chunks: emb?.chunks ?? 0, embedded: emb?.embedded ?? 0, models: emb?.models ?? [], lastJob };
  });
}
