import "server-only";
import { createHash, randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { withTenant, type Tx } from "@/server/db/tenant";
import { assertCan, type Actor } from "@/server/security/permissions";
import { objectKey, getStorage, type StorageAdapter, PRESIGN_TTL_SECONDS } from "@/server/files/storage";
import { safeFileName, UploadError, validateUpload } from "@/server/files/validate";
import { fromDevicePages, recognizeDocument, type ServerOcrMode } from "@/server/ocr/recognize";
import type { devicePagesSchema } from "@/lib/ocr/device-pages";
import type { z } from "zod";
import { getEnv } from "@/lib/env";
import { TesseractProvider } from "@/server/ocr/tesseract-provider";
import { OcrError, type OcrProvider } from "@/server/ocr/types";
import { EXTRACTOR_ID, extractInvoiceFields } from "@/server/extraction/invoice-parser";
import { toReviewed, validateInvoice, type Reviewed } from "@/server/extraction/reviewed";
import type { Issue } from "@/server/extraction/types";
import { recordAudit } from "./audit.service";
import { ctxFor } from "./business-profile.service";
import { notifySafely } from "@/server/notifications/notify";
import { indexDocumentQuietly } from "@/server/rag/ingest.service";

export const MAX_ATTEMPTS = 3;
export const UPLOADS_PER_HOUR = 60;
export const JOB_TIMEOUT_MS = 120_000;
const json = (v: unknown) => v as Prisma.InputJsonValue;

export type PipelineDeps = { storage: StorageAdapter; ocr: OcrProvider; timeoutMs?: number; serverMode?: ServerOcrMode; indexDocument?: (orgId: string, userId: string, documentId: string, mimeType: string) => Promise<void> };
let defaultOcr: OcrProvider | undefined;
export const defaultDeps = (): PipelineDeps => ({ storage: getStorage(), ocr: (defaultOcr ??= new TesseractProvider()), serverMode: getEnv().OCR_SERVER_MODE });
/** Text the uploader's device already read (see src/lib/ocr/device-pages.ts). */
export type DeviceReading = z.output<typeof devicePagesSchema>;

/** Possible duplicates of an invoice already confirmed in THIS organization (RLS keeps the search tenant-local). */
export async function duplicateIssues(tx: Tx, orgId: string, r: Reviewed, ownResultId?: string): Promise<Issue[]> {
  if (!r.invoiceNumber) return [];
  const same = await tx.invoice.findFirst({
    where: { orgId, number: r.invoiceNumber, sellerGstin: r.sellerGstin ?? "" },
    select: { kind: true },
  });
  if (same) return [{ severity: "error", code: "DUPLICATE_INVOICE", field: "invoiceNumber", message: `An invoice with this number from the same seller is already recorded (${same.kind.toLowerCase()}).` }];
  const near = await tx.invoice.findFirst({
    where: { orgId, number: r.invoiceNumber, ...(r.totalPaise !== null ? { totalPaise: BigInt(r.totalPaise) } : {}) },
    select: { id: true },
  });
  const pending = await tx.ocrResult.findFirst({
    where: { orgId, state: { in: ["EXTRACTED", "IN_REVIEW"] }, NOT: ownResultId ? { id: ownResultId } : undefined, reviewed: { path: ["invoiceNumber"], equals: r.invoiceNumber } },
    select: { id: true },
  });
  return near || pending
    ? [{ severity: "warning", code: "POSSIBLE_DUPLICATE", field: "invoiceNumber", message: "Another invoice or pending upload has the same number. Check this is not a duplicate." }]
    : [];
}

export type UploadOutcome = { documentId: string; jobId: string; duplicate: boolean };
export async function uploadDocument(actor: Actor, orgId: string, file: { bytes: Buffer; name: string; declaredMime: string }, deps = defaultDeps()): Promise<UploadOutcome> {
  assertCan(actor, "documents:write", { orgId });
  const mime = validateUpload(file.bytes, file.declaredMime);
  const sha256 = createHash("sha256").update(file.bytes).digest("hex");
  const ctx = ctxFor(actor, orgId);
  // Per-user upload rate limit (OCR is CPU-heavy). Counted in the database so it holds across instances.
  const recent = await withTenant(ctx, (tx) => tx.document.count({ where: { orgId, uploadedBy: actor.userId, createdAt: { gt: new Date(Date.now() - 3_600_000) } } }));
  if (recent >= UPLOADS_PER_HOUR) throw new UploadError("RATE_LIMITED", `Upload limit reached (${UPLOADS_PER_HOUR} per hour). Try again later.`);
  const existing = await withTenant(ctx, (tx) => tx.document.findFirst({ where: { orgId, sha256 }, select: { id: true, ocrJobs: { orderBy: { createdAt: "desc" }, take: 1, select: { id: true } } } }));
  if (existing?.ocrJobs[0]) return { documentId: existing.id, jobId: existing.ocrJobs[0].id, duplicate: true };
  const documentId = randomUUID();
  const storageKey = objectKey(orgId, documentId);
  await deps.storage.put(storageKey, file.bytes, mime);
  try {
    return await withTenant(ctx, async (tx) => {
      await tx.document.create({ data: { id: documentId, orgId, storageKey, fileName: safeFileName(file.name), mimeType: mime, sizeBytes: BigInt(file.bytes.length), sha256, adapter: deps.storage.name, uploadedBy: actor.userId } });
      const job = await tx.ocrJob.create({ data: { orgId, documentId, status: "QUEUED", stage: "UPLOAD" }, select: { id: true } });
      await recordAudit(tx, { orgId, actor, action: "document.uploaded", entityType: "document", entityId: documentId, after: { mime, sizeBytes: file.bytes.length, adapter: deps.storage.name } });
      return { documentId, jobId: job.id, duplicate: false };
    });
  } catch (e) {
    if ((e as { code?: string }).code === "P2002") { // lost a race with an identical upload
      const d = await withTenant(ctx, (tx) => tx.document.findFirst({ where: { orgId, sha256 }, select: { id: true, ocrJobs: { take: 1, select: { id: true } } } }));
      if (d?.ocrJobs[0]) return { documentId: d.id, jobId: d.ocrJobs[0].id, duplicate: true };
    }
    throw e;
  }
}

const withTimeout = async <T,>(ms: number, fn: (s: AbortSignal) => Promise<T>): Promise<T> => {
  const ac = new AbortController();
  let t: NodeJS.Timeout;
  const timeout = new Promise<never>((_, rej) => { t = setTimeout(() => { ac.abort(); rej(new OcrError("TIMEOUT", "Processing timed out")); }, ms); });
  try { return await Promise.race([fn(ac.signal), timeout]); } finally { clearTimeout(t!); }
};

export type RunOutcome = "completed" | "failed" | "timed_out" | "unreadable" | "already_running" | "exhausted";
/**
 * Runs UPLOAD→…→HUMAN_REVIEW for one job. With `device`, the text the uploader's browser read is used instead of server
 * OCR (the stored file is unchanged and still opens for comparison). System-invoked: runs as the uploader inside their organization.
 * Day 9: afterwards, the business's auto-confirm rules may confirm the bill (off by default; automation.service.ts).
 * Atomic claim prevents two workers (or a double click) from processing the same job. This function itself never confirms.
 */
export async function runOcrJob(jobId: string, orgId: string, userId: string, deps = defaultDeps(), device?: DeviceReading | null): Promise<RunOutcome> {
  const ctx = { userId, orgId, mode: "member" as const };
  const timeoutMs = deps.timeoutMs ?? JOB_TIMEOUT_MS;
  const claimed = await withTenant(ctx, async (tx) => {
    const now = new Date();
    const n = await tx.ocrJob.updateMany({
      where: { id: jobId, orgId, attempts: { lt: MAX_ATTEMPTS }, OR: [{ status: { in: ["QUEUED", "FAILED", "TIMED_OUT", "UNREADABLE"] } }, { status: "PROCESSING", deadlineAt: { lt: now } }] },
      data: { status: "PROCESSING", stage: "FILE_PROCESSING", attempts: { increment: 1 }, error: null, errorCode: null, startedAt: now, deadlineAt: new Date(now.getTime() + timeoutMs + 5_000) },
    });
    if (n.count === 0) return null;
    return tx.ocrJob.findUniqueOrThrow({ where: { id: jobId }, select: { document: { select: { storageKey: true, mimeType: true } } } });
  });
  if (!claimed) {
    const j = await withTenant(ctx, (tx) => tx.ocrJob.findFirst({ where: { id: jobId, orgId }, select: { attempts: true } }));
    return j && j.attempts >= MAX_ATTEMPTS ? "exhausted" : "already_running";
  }
  const setStage = async (stage: "FILE_PROCESSING" | "OCR" | "TEXT_EXTRACTION") => {
    await withTenant(ctx, (tx) => tx.ocrJob.update({ where: { id: jobId }, data: { stage } }));
  };
  try {
    // Free hosting: the bill was normally already read on the uploader's device, so the server only extracts fields.
    // Otherwise the server reads it, as far as OCR_SERVER_MODE allows.
    const pages = device?.length
      ? (await setStage("TEXT_EXTRACTION"), fromDevicePages(device))
      : await (async () => {
          const bytes = await deps.storage.get(claimed.document.storageKey);
          return withTimeout(timeoutMs, (sig) => recognizeDocument(bytes, claimed.document.mimeType, deps.ocr, sig, setStage, deps.serverMode ?? "full"));
        })();
    await withTenant(ctx, (tx) => tx.ocrJob.update({ where: { id: jobId }, data: { stage: "FIELD_EXTRACTION" } }));
    const fields = extractInvoiceFields(pages.filter((p) => p.readable).map((p) => ({ pageNo: p.pageNo, text: p.text })));
    const read = await withTenant(ctx, async (tx) => {
      await tx.ocrJob.update({ where: { id: jobId }, data: { stage: "VALIDATION" } });
      const reviewed = toReviewed(fields);
      const issues = [...validateInvoice(reviewed), ...(await duplicateIssues(tx, orgId, reviewed))];
      await tx.ocrPage.deleteMany({ where: { jobId } }); // retry replaces the previous attempt's text
      await tx.ocrPage.createMany({ data: pages.map((p) => ({ orgId, jobId, pageNo: p.pageNo, engine: p.engine, text: p.text, confidence: p.confidence, readable: p.readable, regions: json(p.regions), width: p.width, height: p.height })) });
      const confs = pages.filter((p) => p.confidence !== null).map((p) => p.confidence!);
      const result = await tx.ocrResult.create({ data: { orgId, jobId, engine: pages[0].engine, extractor: EXTRACTOR_ID, fields: json(fields), validation: json(issues), confidence: confs.length ? confs.reduce((a, b) => a + b, 0) / confs.length : null } });
      await tx.ocrJob.update({ where: { id: jobId }, data: { status: "COMPLETED", stage: "HUMAN_REVIEW", completedAt: new Date() } });
      await tx.document.update({ where: { id: (await tx.ocrJob.findUniqueOrThrow({ where: { id: jobId }, select: { documentId: true } })).documentId }, data: { pageCount: pages.length, status: "SCANNED" } });
      return { resultId: result.id, invoiceNumber: reviewed.invoiceNumber, blocking: issues.filter((x) => x.severity === "error").length };
    });
    // Day 9: auto-confirm (if the business switched it on and every rule passes), then tell the uploader the outcome.
    // Loaded lazily: automation.service → invoice-review.service → this module would otherwise be an import cycle.
    const { notifyAfterReading, tryAutoConfirm } = await import("@/server/automation/automation.service");
    const auto = await tryAutoConfirm(orgId, userId, read.resultId);
    await notifyAfterReading(orgId, userId, read.resultId, jobId, read, auto).catch(() => undefined);
    // Day 6: add the recognised text to the assistant's knowledge base (best effort; never fails the OCR job).
    const { documentId } = await withTenant(ctx, (tx) => tx.ocrJob.findUniqueOrThrow({ where: { id: jobId }, select: { documentId: true } }));
    await (deps.indexDocument ?? indexDocumentQuietly)(orgId, userId, documentId, claimed.document.mimeType);
    return "completed";
  } catch (e) {
    const code = e instanceof OcrError ? e.code : "ENGINE_FAILURE";
    const status = code === "TIMEOUT" ? "TIMED_OUT" : code === "UNREADABLE" ? "UNREADABLE" : "FAILED";
    const msg = e instanceof OcrError ? e.message : "Processing failed unexpectedly.";
    await withTenant(ctx, async (tx) => {
      await tx.ocrJob.update({ where: { id: jobId }, data: { status, errorCode: code, error: msg.slice(0, 300), completedAt: new Date() } });
      await notifySafely(tx, {
        orgId, userId, kind: "ocr.unreadable", entityType: "ocr_job", entityId: jobId, dedupKey: `ocr:${jobId}:failed:${code}`,
        title: status === "UNREADABLE" ? "An uploaded bill could not be read" : "Reading an uploaded bill failed",
        body: status === "UNREADABLE" ? "The scan is too unclear. Try a sharper photo or the original PDF." : "Try again from the upload page; if it keeps failing, upload a clearer copy.",
      });
    });
    return status === "TIMED_OUT" ? "timed_out" : status === "UNREADABLE" ? "unreadable" : "failed";
  }
}

export async function retryJob(actor: Actor, orgId: string, jobId: string, deps = defaultDeps()): Promise<RunOutcome | "not_found"> {
  assertCan(actor, "documents:write", { orgId });
  const job = await withTenant(ctxFor(actor, orgId), (tx) => tx.ocrJob.findFirst({ where: { id: jobId, orgId }, select: { id: true, document: { select: { uploadedBy: true } } } }));
  if (!job) return "not_found";
  return runOcrJob(jobId, orgId, actor.userId, deps);
}

export async function listDocuments(actor: Actor, orgId: string) {
  assertCan(actor, "documents:read", { orgId });
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const docs = await tx.document.findMany({
      where: { orgId }, orderBy: { createdAt: "desc" }, take: 50,
      select: { id: true, fileName: true, mimeType: true, createdAt: true, ocrJobs: { orderBy: { createdAt: "desc" }, take: 1, select: { id: true, status: true, stage: true, attempts: true, error: true, results: { take: 1, select: { id: true, state: true, invoiceId: true } } } } },
    });
    return docs.map((d) => ({ id: d.id, fileName: d.fileName, createdAt: d.createdAt, job: d.ocrJobs[0] ? { id: d.ocrJobs[0].id, status: d.ocrJobs[0].status, stage: d.ocrJobs[0].stage, attempts: d.ocrJobs[0].attempts, error: d.ocrJobs[0].error, resultId: d.ocrJobs[0].results[0]?.id ?? null, resultState: d.ocrJobs[0].results[0]?.state ?? null } : null }));
  });
}

export async function getDocumentUrl(actor: Actor, orgId: string, documentId: string, deps = defaultDeps()) {
  assertCan(actor, "documents:read", { orgId });
  const doc = await withTenant(ctxFor(actor, orgId), async (tx) => {
    const d = await tx.document.findFirst({ where: { id: documentId, orgId }, select: { storageKey: true, mimeType: true, invoice: { select: { issueDate: true } } } });
    if (d && actor.persona === "AUDITOR") {
      // Auditors see only evidence for confirmed invoices inside their engagement period.
      if (!d.invoice) return null;
      assertCan(actor, "documents:read", { orgId, date: d.invoice.issueDate });
    }
    if (d && actor.persona === "AUDITOR") await recordAudit(tx, { orgId, actor, action: "audit.document_viewed", entityType: "document", entityId: documentId });
    return d;
  });
  if (!doc) return null;
  return { url: await deps.storage.presignGet(doc.storageKey, PRESIGN_TTL_SECONDS), mimeType: doc.mimeType, expiresInSeconds: PRESIGN_TTL_SECONDS };
}

/**
 * Onboarding (Phase 3): how far one uploaded bill has got, and the first fields read from it, so the first bill can be
 * read "in front of" the person. Read-only; the same permission and tenant scope as the bills list.
 */
export async function documentProgress(actor: Actor, orgId: string, documentId: string) {
  assertCan(actor, "documents:read", { orgId });
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const d = await tx.document.findFirst({
      where: { id: documentId, orgId },
      select: { id: true, ocrJobs: { orderBy: { createdAt: "desc" }, take: 1, select: { status: true, stage: true, error: true, results: { take: 1, orderBy: { createdAt: "desc" }, select: { fields: true, state: true } } } } },
    });
    if (!d) return null;
    const j = d.ocrJobs[0];
    const f = (j?.results[0]?.fields ?? {}) as Record<string, { value?: unknown } | unknown>;
    const v = (k: string) => { const x = f[k] as { value?: unknown } | undefined; return x && typeof x === "object" && "value" in x ? x.value ?? null : null; };
    const items = Array.isArray(f.items) ? f.items.length : 0;
    const done = j?.status === "COMPLETED" && !!j.results[0];
    const failed = !!j && ["FAILED", "UNREADABLE", "TIMED_OUT"].includes(j.status);
    return {
      state: done ? ("ready" as const) : failed ? ("failed" as const) : ("reading" as const), stage: j?.stage ?? "UPLOAD", error: failed ? j?.error ?? null : null,
      fields: done ? { sellerName: v("sellerName"), invoiceNumber: v("invoiceNumber"), invoiceDate: v("invoiceDate"), totalPaise: v("totalPaise"), items } : null,
    };
  });
}
