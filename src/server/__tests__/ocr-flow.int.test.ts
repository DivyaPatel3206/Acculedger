import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createCanvas } from "@napi-rs/canvas";
import { createDb } from "@/server/db/client";
import { resolveActor } from "@/server/auth/actor";
import { ForbiddenError, type Actor } from "@/server/security/permissions";
import { createOrganization } from "@/server/services/organization.service";
import { gstinCheckChar } from "@/lib/validation/india";
import { MAX_ATTEMPTS, getDocumentUrl, listDocuments, retryJob, runOcrJob, uploadDocument, type PipelineDeps } from "@/server/services/ocr-pipeline.service";
import { ConfirmBlockedError, ConflictError, confirmInvoice, getReview, saveReview } from "@/server/services/invoice-review.service";
import type { StorageAdapter } from "@/server/files/storage";
import type { OcrProvider } from "@/server/ocr/types";
import { g, invText } from "./fixtures";

const owner = process.env.TEST_DATABASE_URL ? createDb(process.env.TEST_DATABASE_URL) : (null as never);
const profile = (state: string, pan: string) => {
  const b = `${state}${pan}1Z`;
  return { legalName: `Biz ${state}`, businessType: "PRIVATE_LIMITED", gstin: b + gstinCheckChar(b), pan, addressLine1: "1 Road", city: "Town", stateCode: state, pincode: "390001", contactEmail: `o${state}@x.in`, contactPhone: "9876543210" };
};
const mkUser = (email: string, persona: string) => owner.user.create({ data: { name: email, email, persona: persona as never } });

const mem = new Map<string, Buffer>();
const storage: StorageAdapter = { name: "local", put: async (k, b) => void mem.set(k, b), get: async (k) => mem.get(k)!, presignGet: async (k, t) => `mem://${k}?ttl=${t}` };
type Script = { text?: string; confidence?: number; fail?: boolean; delayMs?: number };
let script: Script = {};
const ocr: OcrProvider = {
  id: "fake-ocr",
  recognize: async () => {
    if (script.delayMs) await new Promise((r) => setTimeout(r, script.delayMs));
    if (script.fail) throw new Error("engine down");
    return { text: script.text ?? "", confidence: script.confidence ?? 0.9, regions: [], width: 40, height: 40 };
  },
};
const deps: PipelineDeps = { storage, ocr };
let n = 0;
const png = () => { const c = createCanvas(40, 40), x = c.getContext("2d"); x.fillStyle = `rgb(${++n % 256},${Math.floor(n / 256)},9)`; x.fillRect(0, 0, 40, 40); return c.toBuffer("image/png"); };

const GA = g("24", "BCDEF2345G"), GB = g("27", "QRSTU7890L"), GC = g("29", "LMNOP4321Q"), GD = g("33", "UVWXY5678Z");
let A = "", B = "", C = "";
let ownerA: Actor, staffA: Actor, ownerB: Actor, ownerC: Actor, cust: Actor, admin: Actor, auditor: Actor;
const ids: Record<string, string> = {};

/** upload + run pipeline as `actor` with the given document text. */
async function ingest(actor: Actor, orgId: string, text: string, s: Script = {}) {
  script = { text, ...s };
  const up = await uploadDocument(actor, orgId, { bytes: png(), name: "inv.png", declaredMime: "image/png" }, deps);
  const outcome = await runOcrJob(up.jobId, orgId, actor.userId, deps);
  return { ...up, outcome };
}
const resultIdFor = async (jobId: string) => (await owner.ocrResult.findFirstOrThrow({ where: { jobId } })).id;
const ack = (kind: "SALES" | "PURCHASE", cp: "SUPPLIER" | "RETAILER" | "CUSTOMER" | "INDUSTRY", version = 1) => ({ kind, counterpartyType: cp, acknowledgeWarnings: true, expectedVersion: version });
/** Full happy path for one document. */
async function confirmed(actor: Actor, orgId: string, text: string, kind: "SALES" | "PURCHASE", cp: "SUPPLIER" | "RETAILER" | "CUSTOMER" | "INDUSTRY") {
  const { jobId } = await ingest(actor, orgId, text);
  return confirmInvoice(actor, orgId, await resultIdFor(jobId), ack(kind, cp));
}

describe.skipIf(!process.env.TEST_DATABASE_URL)("OCR → review → transaction (real PostgreSQL + RLS)", () => {
  beforeAll(async () => {
    const [uA, uS, uB, uC, uCu, uAd, uAu] = await Promise.all([
      mkUser("a@x.in", "RETAILER"), mkUser("sa@x.in", "RETAILER"), mkUser("b@x.in", "SUPPLIER"), mkUser("c@x.in", "INDUSTRY"),
      mkUser("cu@x.in", "CUSTOMER"), mkUser("ad@x.in", "ADMIN"), mkUser("au@x.in", "AUDITOR"),
    ]);
    A = await createOrganization({ userId: uA.id, persona: "RETAILER" }, profile("24", "BCDEF2345G"));
    B = await createOrganization({ userId: uB.id, persona: "SUPPLIER" }, profile("27", "QRSTU7890L"));
    C = await createOrganization({ userId: uC.id, persona: "INDUSTRY" }, profile("29", "LMNOP4321Q"));
    ownerA = (await resolveActor(uA.id))!;
    await owner.membership.create({ data: { orgId: A, userId: uS.id, role: "STAFF" } });
    [staffA, ownerB, ownerC, cust, admin, auditor] = (await Promise.all([uS.id, uB.id, uC.id, uCu.id, uAd.id, uAu.id].map((i) => resolveActor(i)))) as Actor[];
    await owner.auditEngagement.create({ data: { orgId: A, auditorUserId: uAu.id, periodStart: new Date("2025-04-01"), periodEnd: new Date("2026-03-31"), scopes: ["sales"], status: "ACTIVE", grantedBy: uA.id } });
    auditor = (await resolveActor(uAu.id))!;
  });
  afterAll(async () => { await owner?.$disconnect(); });

  describe("pipeline states", () => {
    it("runs upload → review and does NOT confirm just because OCR finished", async () => {
      const r = await ingest(ownerA, A, invText({ sg: GB, bg: GA, no: "P-1" }));
      expect(r.outcome).toBe("completed");
      const job = await owner.ocrJob.findUniqueOrThrow({ where: { id: r.jobId } });
      expect(job).toMatchObject({ status: "COMPLETED", stage: "HUMAN_REVIEW", attempts: 1 });
      const rev = (await getReview(ownerA, A, await resultIdFor(r.jobId), deps))!;
      expect(rev.state).toBe("EXTRACTED");
      expect(rev.pages[0].text).toContain("Grand Total"); // OCR text persisted separately from field candidates
      expect(rev.original.invoiceNumber).toBe("P-1"); expect(rev.fileUrl).toMatch(/^mem:\/\/org\/.*ttl=300/);
      expect(await owner.invoice.count({ where: { orgId: A } })).toBe(0);
      expect(await owner.transaction.count({ where: { orgId: A } })).toBe(0);
    });
    it("treats an identical re-upload as a duplicate, not a second document", async () => {
      script = { text: invText({ no: "DUP-1", sg: GB, bg: GA }) };
      const bytes = png();
      const a = await uploadDocument(ownerA, A, { bytes, name: "a.png", declaredMime: "image/png" }, deps);
      const b = await uploadDocument(ownerA, A, { bytes, name: "again.png", declaredMime: "image/png" }, deps);
      expect(b).toMatchObject({ duplicate: true, documentId: a.documentId, jobId: a.jobId });
      expect(await owner.document.count({ where: { orgId: A, sha256: (await owner.document.findUniqueOrThrow({ where: { id: a.documentId } })).sha256 } })).toBe(1);
    });
    it("records OCR failure, allows retry, and stops after the attempt limit", async () => {
      const r = await ingest(ownerA, A, "", { fail: true });
      expect(r.outcome).toBe("failed");
      expect(await owner.ocrJob.findUniqueOrThrow({ where: { id: r.jobId } })).toMatchObject({ status: "FAILED", errorCode: "ENGINE_FAILURE", stage: "OCR" });
      expect(await owner.ocrResult.count({ where: { jobId: r.jobId } })).toBe(0);
      script = { text: invText({ no: "RETRY-1", sg: GB, bg: GA }) };
      expect(await retryJob(ownerA, A, r.jobId, deps)).toBe("completed");
      expect((await owner.ocrJob.findUniqueOrThrow({ where: { id: r.jobId } })).attempts).toBe(2);
      const f = await ingest(ownerA, A, "", { fail: true });
      for (let i = 1; i < MAX_ATTEMPTS; i++) await retryJob(ownerA, A, f.jobId, deps);
      expect(await retryJob(ownerA, A, f.jobId, deps)).toBe("exhausted");
    });
    it("marks blank scans UNREADABLE and slow jobs TIMED_OUT", async () => {
      const u = await ingest(ownerA, A, "   ", { confidence: 0.05 });
      expect(u.outcome).toBe("unreadable");
      expect((await owner.ocrJob.findUniqueOrThrow({ where: { id: u.jobId } })).status).toBe("UNREADABLE");
      script = { text: invText(), delayMs: 400 };
      const up = await uploadDocument(ownerA, A, { bytes: png(), name: "slow.png", declaredMime: "image/png" }, deps);
      expect(await runOcrJob(up.jobId, A, ownerA.userId, { ...deps, timeoutMs: 50 })).toBe("timed_out");
      expect((await owner.ocrJob.findUniqueOrThrow({ where: { id: up.jobId } })).status).toBe("TIMED_OUT");
    });
    it("lets only one worker process a job at a time", async () => {
      script = { text: invText({ no: "CONC-1", sg: GB, bg: GA }), delayMs: 150 };
      const up = await uploadDocument(ownerA, A, { bytes: png(), name: "c.png", declaredMime: "image/png" }, deps);
      const outcomes = await Promise.all([runOcrJob(up.jobId, A, ownerA.userId, deps), runOcrJob(up.jobId, A, ownerA.userId, deps)]);
      expect(outcomes.sort()).toEqual(["already_running", "completed"]);
      expect(await owner.ocrResult.count({ where: { jobId: up.jobId } })).toBe(1);
    });
    it("rejects unsupported files before storing anything", async () => {
      await expect(uploadDocument(ownerA, A, { bytes: Buffer.from("MZ\x90"), name: "x.exe", declaredMime: "application/pdf" }, deps)).rejects.toThrow(/Only JPG/);
    });
  });

  describe("review history and source preservation", () => {
    it("keeps OCR output intact, records each edit, and detects stale versions", async () => {
      const { jobId } = await ingest(ownerA, A, invText({ no: "REV-1", sg: GB, bg: GA, total: "5900.00" }));
      const rid = await resultIdFor(jobId);
      const rev = (await getReview(ownerA, A, rid, deps))!;
      const edited = { ...rev.reviewed, invoiceNumber: "REV-1-FIXED", poReference: "PO-9" };
      const s1 = await saveReview(ownerA, A, rid, edited, rev.version);
      expect(s1.version).toBe(2);
      await expect(saveReview(ownerA, A, rid, edited, rev.version)).rejects.toBeInstanceOf(ConflictError);
      const after = (await getReview(ownerA, A, rid, deps))!;
      expect(after.original.invoiceNumber).toBe("REV-1"); // untouched OCR candidate
      expect(after.reviewed.invoiceNumber).toBe("REV-1-FIXED");
      expect(after.pages[0].text).toContain("REV-1");
      expect(after.history.find((h) => h.fieldName === "invoiceNumber")).toMatchObject({ extractedValue: "REV-1", correctedValue: "REV-1-FIXED" });
      expect(after.state).toBe("IN_REVIEW");
    });
    it("makes OCR source evidence immutable at the database level", async () => {
      const { jobId } = await ingest(ownerA, A, invText({ no: "IMM-1", sg: GB, bg: GA }));
      await expect(owner.$executeRaw`UPDATE ocr_results SET fields = '{}'::jsonb WHERE "jobId" = ${jobId}::uuid`).rejects.toThrow(/immutable/);
      await expect(owner.$executeRaw`UPDATE ocr_pages SET text = 'tampered' WHERE "jobId" = ${jobId}::uuid`).rejects.toThrow(/immutable/);
    });
  });

  describe("confirmation → transaction", () => {
    it("blocks calculation mismatches and missing fields (server re-validates)", async () => {
      const bad = await ingest(ownerA, A, invText({ no: "BAD-1", sg: GB, bg: GA, total: "6000.00" }));
      const err = await confirmInvoice(ownerA, A, await resultIdFor(bad.jobId), ack("PURCHASE", "SUPPLIER")).catch((e) => e);
      expect(err).toBeInstanceOf(ConfirmBlockedError);
      expect(err.issues.map((i: { code: string }) => i.code)).toContain("TOTAL_MISMATCH");
      const empty = await ingest(ownerA, A, "Some readable words but no invoice fields at all here");
      const e2 = await confirmInvoice(ownerA, A, await resultIdFor(empty.jobId), ack("PURCHASE", "SUPPLIER")).catch((e) => e);
      expect(e2.issues.map((i: { code: string }) => i.code)).toEqual(expect.arrayContaining(["MISSING_REQUIRED", "NO_ITEMS"]));
      expect(await owner.invoice.count({ where: { orgId: A } })).toBe(0);
    });
    it("requires warnings to be acknowledged and the document to name my business", async () => {
      const { jobId } = await ingest(ownerA, A, invText({ no: "WARN-1", sg: GB, bg: GA }));
      const rid = await resultIdFor(jobId);
      await expect(confirmInvoice(ownerA, A, rid, { ...ack("PURCHASE", "SUPPLIER"), acknowledgeWarnings: false })).rejects.toBeInstanceOf(ConfirmBlockedError);
      const other = await ingest(ownerA, A, invText({ no: "WARN-2", sg: GB, bg: GD })); // buyer is org D, not me
      const e = await confirmInvoice(ownerA, A, await resultIdFor(other.jobId), ack("PURCHASE", "SUPPLIER")).catch((x) => x);
      expect(e.issues.map((i: { code: string }) => i.code)).toContain("NOT_MY_BUSINESS");
    });
    it("creates one TXN-YYYY-######## transaction linked to the invoice, and is idempotent", async () => {
      const { jobId } = await ingest(ownerA, A, invText({ no: "OK-1", sg: GB, bg: GA, due: "11/06/2025", po: "PO-5" }));
      const rid = await resultIdFor(jobId);
      const [r1, r2] = await Promise.all([confirmInvoice(ownerA, A, rid, ack("PURCHASE", "SUPPLIER")), confirmInvoice(ownerA, A, rid, ack("PURCHASE", "SUPPLIER"))]);
      expect(r1.txnNumber).toMatch(new RegExp(`^TXN-${new Date().getUTCFullYear()}-\\d{8}$`));
      expect(r2.transactionId).toBe(r1.transactionId); expect([r1.idempotent, r2.idempotent].sort()).toEqual([false, true]);
      expect(await owner.transaction.count({ where: { invoiceId: r1.invoiceId } })).toBe(1);
      const t = await owner.transaction.findUniqueOrThrow({ where: { id: r1.transactionId }, include: { parties: true, invoice: { include: { items: true } } } });
      expect(t).toMatchObject({ type: "PURCHASE", status: "PENDING", relationship: "SUPPLIER_TO_RETAILER", amountPaise: 590000n, paymentTerms: "Net 30", reference: "OK-1" });
      expect(t.dueDate?.toISOString().slice(0, 10)).toBe("2025-06-11");
      expect(t.invoice!).toMatchObject({ sellerGstin: GB, buyerGstin: GA, subtotalPaise: 500000n, cgstPaise: 45000n, sgstPaise: 45000n, totalPaise: 590000n, poReference: "PO-5", source: "OCR" });
      expect(t.invoice!.items[0]).toMatchObject({ hsnCode: "7214", taxablePaise: 500000n, totalPaise: 590000n });
      expect(t.parties.map((p) => p.role).sort()).toEqual(["BUYER", "SELLER"]);
      expect(t.parties.find((p) => p.role === "BUYER")).toMatchObject({ partyOrgId: A, gstinSnapshot: GA });
      expect((await owner.ocrResult.findUniqueOrThrow({ where: { id: rid } })).state).toBe("CONFIRMED");
      const again = await ingest(ownerA, A, invText({ no: "OK-1", sg: GB, bg: GA })); // same seller + number
      expect((await getReview(ownerA, A, await resultIdFor(again.jobId), deps))!.issues.map((i) => i.code)).toContain("DUPLICATE_INVOICE");
      const logs = await owner.auditLog.findMany({ where: { orgId: A, entityId: r1.invoiceId } });
      expect(logs.map((l) => l.action)).toContain("invoice.confirmed_from_ocr");
    });
    it("leaves no partial records when creation fails midway", async () => {
      const y = new Date().getUTCFullYear();
      const next = (await owner.$queryRaw<{ n: string }[]>`SELECT next_txn_number(${y}::int) AS n`)[0].n; // burn one number
      const clash = `TXN-${y}-${String(Number(next.slice(-8)) + 1).padStart(8, "0")}`;
      await owner.transaction.create({ data: { orgId: C, type: "SALE", amountPaise: 1n, occurredAt: new Date(), createdBy: ownerC.userId, txnNumber: clash } });
      const { jobId } = await ingest(ownerA, A, invText({ no: "ROLL-1", sg: GB, bg: GA }));
      const rid = await resultIdFor(jobId);
      await expect(confirmInvoice(ownerA, A, rid, ack("PURCHASE", "SUPPLIER"))).rejects.toBeTruthy();
      expect(await owner.invoice.count({ where: { orgId: A, number: "ROLL-1" } })).toBe(0);
      expect((await owner.ocrResult.findUniqueOrThrow({ where: { id: rid } })).state).not.toBe("CONFIRMED");
      expect(await owner.ocrJob.findFirst({ where: { id: jobId, stage: "CONFIRMED" } })).toBeNull();
      await owner.transaction.deleteMany({ where: { txnNumber: clash } }); // clear the collision
      expect((await confirmInvoice(ownerA, A, rid, ack("PURCHASE", "SUPPLIER"))).txnNumber).toBe(clash); // counter rolled back with the failed attempt: no gap
    });
    it("supports all four relationships on the same model", async () => {
      const ind = await confirmed(ownerC, C, invText({ no: "R1", sg: GC, bg: GB, seller: "Mega Industries" }), "SALES", "SUPPLIER");
      const sup = await confirmed(ownerB, B, invText({ no: "R2", sg: GB, bg: GA }), "SALES", "RETAILER");
      await owner.customer.create({ data: { orgId: A, name: "Walk-in Priya", linkedUserId: cust.userId } });
      const cus = await confirmed(ownerA, A, invText({ no: "R3", sg: GA, bg: "", buyer: "Priya Shah", seller: "Alpha Retail" }), "SALES", "CUSTOMER");
      const ret = await confirmed(ownerA, A, invText({ no: "R4", sg: GA, bg: GD, buyer: "Delta Retail", seller: "Alpha Retail" }), "SALES", "RETAILER");
      const rel = async (r: { transactionId: string }) => (await owner.transaction.findUniqueOrThrow({ where: { id: r.transactionId } })).relationship;
      expect([await rel(ind), await rel(sup), await rel(cus), await rel(ret)]).toEqual(["INDUSTRY_TO_SUPPLIER", "SUPPLIER_TO_RETAILER", "RETAILER_TO_CUSTOMER", "RETAILER_TO_RETAILER"]);
      expect(new Set([ind, sup, cus, ret].map((r) => r.txnNumber)).size).toBe(4); // globally unique
      ids.retailerSale = cus.invoiceId;
    });
    it("rejects an unsupported relationship", async () => {
      const { jobId } = await ingest(ownerB, B, invText({ no: "X1", sg: GB, bg: "" }));
      await expect(confirmInvoice(ownerB, B, await resultIdFor(jobId), ack("SALES", "CUSTOMER"))).rejects.toThrow(/not a supported relationship/);
    });
  });

  describe("authorization", () => {
    it("staff may upload/review and confirm sales, but not purchases", async () => {
      const { jobId } = await ingest(staffA, A, invText({ no: "ST-1", sg: GA, bg: GD, seller: "Alpha Retail" }));
      const rid = await resultIdFor(jobId);
      expect((await confirmInvoice(staffA, A, rid, ack("SALES", "RETAILER"))).idempotent).toBe(false);
      const p = await ingest(staffA, A, invText({ no: "ST-2", sg: GB, bg: GA }));
      await expect(confirmInvoice(staffA, A, await resultIdFor(p.jobId), ack("PURCHASE", "SUPPLIER"))).rejects.toBeInstanceOf(ForbiddenError);
    });
    it("denies customers, admins and auditors any upload, review write or confirm", async () => {
      const { jobId } = await ingest(ownerA, A, invText({ no: "AU-1", sg: GB, bg: GA }));
      const rid = await resultIdFor(jobId);
      for (const a of [cust, admin, auditor]) {
        await expect(uploadDocument(a, A, { bytes: png(), name: "x.png", declaredMime: "image/png" }, deps)).rejects.toBeInstanceOf(ForbiddenError);
        await expect(saveReview(a, A, rid, {}, 1)).rejects.toBeInstanceOf(ForbiddenError);
        await expect(confirmInvoice(a, A, rid, ack("PURCHASE", "SUPPLIER"))).rejects.toBeInstanceOf(ForbiddenError);
        await expect(getReview(a, A, rid)).rejects.toBeInstanceOf(ForbiddenError); // auditor lacks the documents scope; customer/admin never have it
      }
    });
  });

  describe("organization isolation", () => {
    it("hides another organization's documents, reviews and files and blocks cross-org writes", async () => {
      const { jobId, documentId } = await ingest(ownerA, A, invText({ no: "ISO-1", sg: GB, bg: GA }));
      const rid = await resultIdFor(jobId);
      await expect(getReview(ownerB, A, rid)).rejects.toBeInstanceOf(ForbiddenError); // claiming A's org
      expect(await getReview(ownerB, B, rid)).toBeNull(); // own org, A's result id
      expect(await getDocumentUrl(ownerB, B, documentId, deps)).toBeNull();
      await expect(saveReview(ownerB, B, rid, (await getReview(ownerA, A, rid, deps))!.reviewed, 1)).rejects.toThrow();
      await expect(confirmInvoice(ownerB, B, rid, ack("SALES", "RETAILER"))).rejects.toThrow();
      expect((await listDocuments(ownerB, B)).some((d) => d.id === documentId)).toBe(false);
      await expect(listDocuments(ownerB, A)).rejects.toBeInstanceOf(ForbiddenError);
      expect((await owner.ocrResult.findUniqueOrThrow({ where: { id: rid } })).state).toBe("EXTRACTED");
    });
    it("does not leak other organizations' invoices through duplicate detection or file hashes", async () => {
      script = { text: invText({ no: "OK-1", sg: GB, bg: GA }) }; // same number A already confirmed
      const bytes = png();
      const up = await uploadDocument(ownerB, B, { bytes, name: "b.png", declaredMime: "image/png" }, deps);
      await runOcrJob(up.jobId, B, ownerB.userId, deps);
      const rev = (await getReview(ownerB, B, await resultIdFor(up.jobId), deps))!;
      expect(rev.issues.map((i) => i.code)).not.toContain("DUPLICATE_INVOICE");
      expect(rev.issues.map((i) => i.code)).not.toContain("POSSIBLE_DUPLICATE");
      const same = await uploadDocument(ownerA, A, { bytes, name: "a-copy.png", declaredMime: "image/png" }, deps);
      expect(same.duplicate).toBe(false); // identical bytes in a different org are independent
    });
  });
});
