import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createCanvas } from "@napi-rs/canvas";
import { createDb } from "@/server/db/client";
import { withTenant } from "@/server/db/tenant";
import { resolveActor } from "@/server/auth/actor";
import { ForbiddenError, type Actor } from "@/server/security/permissions";
import { NotFoundDbError, RuleError } from "@/server/db/pg-errors";
import { createOrganization } from "@/server/services/organization.service";
import { runOcrJob, uploadDocument, type PipelineDeps } from "@/server/services/ocr-pipeline.service";
import { ConfirmBlockedError, confirmInvoice } from "@/server/services/invoice-review.service";
import { acceptShared, actOnCase, disputeShared, getSharedDetail, linkBuyerAndShare, listShared, previewBuyerLink, shareSalesInvoice } from "@/server/sync/sync.service";
import { recordPayment, reversePayment } from "@/server/payments/payment.service";
import { buyerDashboard, gstReport, mainDashboard, sellerDashboard } from "@/server/dashboards/dashboard.service";
import { balances } from "@/server/accounting/reports";
import { accountMovements } from "@/server/accounting/ledger.service";
import { listNotifications } from "@/server/notifications/notification.service";
import { ctxFor } from "@/server/services/business-profile.service";
import type { StorageAdapter } from "@/server/files/storage";
import type { OcrProvider } from "@/server/ocr/types";
import { gstinCheckChar } from "@/lib/validation/india";
import { g, invText } from "./fixtures";

/** Day 4: buyer/seller sync, disputes, ledger and dashboards against real PostgreSQL + RLS (runs when TEST_DATABASE_URL is set). */
const owner = process.env.TEST_DATABASE_URL ? createDb(process.env.TEST_DATABASE_URL) : (null as never);
const profile = (state: string, pan: string, legalName: string) => {
  const b = `${state}${pan}1Z`;
  return { legalName, businessType: "PRIVATE_LIMITED", gstin: b + gstinCheckChar(b), pan, addressLine1: "1 Road", city: "Town", stateCode: state, pincode: "390001", contactEmail: `o${state}${pan}@x.in`, contactPhone: "9876543210" };
};
const mkUser = (email: string, persona: string) => owner.user.create({ data: { name: email, email, persona: persona as never } });
const mem = new Map<string, Buffer>();
const storage: StorageAdapter = { name: "local", put: async (k, b) => void mem.set(k, b), get: async (k) => mem.get(k)!, presignGet: async (k) => `mem://${k}` };
let text = "";
const ocr: OcrProvider = { id: "fake-ocr", recognize: async () => ({ text, confidence: 0.95, regions: [], width: 40, height: 40 }) };
const deps: PipelineDeps = { storage, ocr };
let n = 1000;
const png = () => { const c = createCanvas(40, 40), x = c.getContext("2d"); x.fillStyle = `rgb(${++n % 256},${Math.floor(n / 256) % 256},77)`; x.fillRect(0, 0, 40, 40); return c.toBuffer("image/png"); };

const GS = g("27", "SUPPL1234A"), GB = g("24", "BUYER5678B"), GX = g("24", "XSIMI9999C"), GI = g("29", "INDUS4321D");
let S = "", B = "", X = "", I = "";
let ownerS: Actor, staffS: Actor, ownerB: Actor, acctB: Actor, staffB: Actor, ownerX: Actor;

async function confirmText(actor: Actor, orgId: string, t: string, kind: "SALES" | "PURCHASE", cp: "SUPPLIER" | "RETAILER" | "CUSTOMER" | "INDUSTRY") {
  text = t;
  const up = await uploadDocument(actor, orgId, { bytes: png(), name: "i.png", declaredMime: "image/png" }, deps);
  await runOcrJob(up.jobId, orgId, actor.userId, deps);
  const rid = (await owner.ocrResult.findFirstOrThrow({ where: { jobId: up.jobId } })).id;
  return confirmInvoice(actor, orgId, rid, { kind, counterpartyType: cp, acknowledgeWarnings: true, expectedVersion: 1 });
}
/** S sells to B (SUPPLIER_TO_RETAILER), links B explicitly and shares. Returns the shared id. */
async function saleToB(no: string, o: Partial<Record<string, string>> = {}) {
  const c = await confirmText(ownerS, S, invText({ no, sg: GS, bg: GB, seller: "Acme Supplies", buyer: "Beta Retail LLP", ...o }), "SALES", "RETAILER");
  if (c.sync?.status !== "SHARED") {
    const p = (await previewBuyerLink(ownerS, S, c.invoiceId))!;
    const r = await linkBuyerAndShare(ownerS, S, c.invoiceId, p.match!.orgId);
    expect(r.status).toBe("SHARED");
  }
  const sh = await owner.sharedTransaction.findUniqueOrThrow({ where: { sellerInvoiceId: c.invoiceId } });
  return { ...c, sharedId: sh.id, hash: sh.snapshotHash };
}
const ledger = (orgId: string, actor: Actor) => withTenant(ctxFor(actor, orgId), async (tx) => balances(await accountMovements(tx, orgId)));
async function journalsBalance(orgId: string) {
  const rows = await owner.$queryRaw<{ unbalanced: bigint }[]>`SELECT count(*)::bigint AS unbalanced FROM (SELECT "journalId" FROM ledger_entries WHERE "orgId" = ${orgId}::uuid GROUP BY 1 HAVING sum("debitPaise") <> sum("creditPaise")) x`;
  return rows[0].unbalanced;
}

describe.skipIf(!process.env.TEST_DATABASE_URL)("Day 4: buyer/seller sync, disputes, ledger, dashboards", () => {
  beforeAll(async () => {
    const [uS, uSs, uB, uBa, uBs, uX, uI] = await Promise.all([
      mkUser("d4-s@x.in", "SUPPLIER"), mkUser("d4-ss@x.in", "SUPPLIER"), mkUser("d4-b@x.in", "RETAILER"), mkUser("d4-ba@x.in", "RETAILER"),
      mkUser("d4-bs@x.in", "RETAILER"), mkUser("d4-x@x.in", "RETAILER"), mkUser("d4-i@x.in", "INDUSTRY"),
    ]);
    S = await createOrganization({ userId: uS.id, persona: "SUPPLIER" }, profile("27", "SUPPL1234A", "Acme Supplies"));
    B = await createOrganization({ userId: uB.id, persona: "RETAILER" }, profile("24", "BUYER5678B", "Beta Retail LLP"));
    X = await createOrganization({ userId: uX.id, persona: "RETAILER" }, profile("24", "XSIMI9999C", "Beta Retail LLP")); // same name, different GSTIN
    I = await createOrganization({ userId: uI.id, persona: "INDUSTRY" }, profile("29", "INDUS4321D", "Mega Industries"));
    await owner.membership.createMany({ data: [{ orgId: S, userId: uSs.id, role: "STAFF" }, { orgId: B, userId: uBa.id, role: "ACCOUNTANT" }, { orgId: B, userId: uBs.id, role: "STAFF" }] });
    [ownerS, staffS, ownerB, acctB, staffB, ownerX] = (await Promise.all([uS, uSs, uB, uBa, uBs, uX].map((u) => resolveActor(u.id)))) as Actor[];
    void I; void GI; expect(GX).not.toBe(GB); // X shares B's name, not its GSTIN
  });
  afterAll(async () => { await owner?.$disconnect(); });

  it("resolves the buyer by exact GSTIN and an explicit link only; a similar name gets nothing", async () => {
    const c = await confirmText(ownerS, S, invText({ no: "D4-1", sg: GS, bg: GB, seller: "Acme Supplies", buyer: "Beta Retail LLP" }), "SALES", "RETAILER");
    expect(c.sync?.status).toBe("NEEDS_LINK"); // no directory link yet
    expect(await owner.sharedTransaction.count()).toBe(0);
    const p = (await previewBuyerLink(ownerS, S, c.invoiceId))!;
    expect(p.match).toMatchObject({ orgId: B, gstin: GB });
    await expect(linkBuyerAndShare(ownerS, S, c.invoiceId, X)).rejects.toBeInstanceOf(RuleError); // confirming the wrong org is refused
    await expect(linkBuyerAndShare(staffS, S, c.invoiceId, B)).rejects.toBeInstanceOf(ForbiddenError); // staff cannot link parties
    expect((await linkBuyerAndShare(ownerS, S, c.invoiceId, B)).status).toBe("SHARED");
    expect(await owner.notification.count({ where: { orgId: X } })).toBe(0);
    expect(await owner.transaction.count({ where: { orgId: X } })).toBe(0);
  });

  it("creates the buyer's pending entry and notifies authorized buyer users, with no ledger effect", async () => {
    const [pending] = await listShared(ownerB, B, "BUYER", ["PENDING_BUYER"]);
    expect(pending).toMatchObject({ invoiceNumber: "D4-1", supplierName: "Acme Supplies", totalPaise: 590000n });
    const d = (await getSharedDetail(ownerB, pending.id, B))!;
    expect(d.snapshot.items).toHaveLength(1);
    expect(d.canRespond).toBe(true);
    expect((await listNotifications(acctB)).some((x) => x.kind === "invoice.awaiting_acceptance")).toBe(true);
    expect((await listNotifications(staffB)).length).toBe(0);
    expect((await ledger(B, ownerB)).AP).toBe(0n);
    expect(await owner.transaction.count({ where: { orgId: B, type: "PURCHASE", status: "PENDING", sharedTransactionId: pending.id } })).toBe(1);
  });

  it("concurrent duplicate accepts confirm once and post one purchase", async () => {
    const [p] = await listShared(ownerB, B, "BUYER", ["PENDING_BUYER"]);
    const d = (await getSharedDetail(ownerB, p.id, B))!;
    await expect(acceptShared(staffB, p.id, d.snapshotHash, B)).rejects.toBeInstanceOf(ForbiddenError);
    const rs = await Promise.all([acceptShared(acctB, p.id, d.snapshotHash, B), acceptShared(ownerB, p.id, d.snapshotHash, B), acceptShared(acctB, p.id, d.snapshotHash, B)]);
    expect(rs.filter((r) => !r.idempotent)).toHaveLength(1);
    expect(new Set(rs.map((r) => r.acceptedAt)).size).toBe(1);
    expect(await owner.invoice.count({ where: { orgId: B, kind: "PURCHASE", number: "D4-1" } })).toBe(1);
    expect(await owner.journal.count({ where: { orgId: B, eventType: "PURCHASE_INVOICE_RECORDED" } })).toBe(1);
    const sh = await owner.sharedTransaction.findUniqueOrThrow({ where: { id: p.id }, include: { sellerTransaction: true, buyerTransaction: true } });
    expect([sh.status, sh.sellerTransaction.status, sh.buyerTransaction!.status]).toEqual(["ACCEPTED", "CONFIRMED", "CONFIRMED"]);
    expect((await ledger(B, ownerB)).AP).toBe(590000n);
    expect((await ledger(S, ownerS)).AR).toBe(590000n);
    expect(await journalsBalance(B)).toBe(0n);
  });

  it("refuses a wrong buyer mapping", async () => {
    const c = await confirmText(ownerS, S, invText({ no: "D4-W", sg: GS, bg: GB, seller: "Acme Supplies", buyer: "Beta Retail LLP" }), "SALES", "RETAILER");
    expect(c.sync?.status).toBe("SHARED"); // B is linked now
    // Simulate a corrupted directory entry pointing at X while the invoice names B's GSTIN.
    await owner.customer.updateMany({ where: { orgId: S, gstin: GB }, data: { linkedOrgId: X } });
    const c3 = await confirmText(ownerS, S, invText({ no: "D4-W3", sg: GS, bg: GB }), "SALES", "RETAILER");
    expect(c3.sync?.status).toBe("BUYER_MISMATCH");
    expect(await owner.sharedTransaction.count({ where: { buyerOrgId: X } })).toBe(0);
    await owner.customer.updateMany({ where: { orgId: S, gstin: GB }, data: { linkedOrgId: B } });
  });

  it("does not leak across organizations", async () => {
    const [any1] = await listShared(ownerB, B, "BUYER");
    expect(await listShared(ownerX, X, "BUYER")).toEqual([]);
    expect(await getSharedDetail(ownerX, any1.id, X)).toBeNull();
    await expect(acceptShared(ownerX, any1.id, "x", X)).rejects.toBeInstanceOf(NotFoundDbError);
    await expect(listShared(ownerX, B, "BUYER")).rejects.toBeInstanceOf(ForbiddenError);
    expect((await ledger(X, ownerX)).AP).toBe(0n);
    expect(await listNotifications(ownerX)).toEqual([]);
  });

  it("blocks recording a supplier-shared invoice a second time from OCR", async () => {
    const err = await confirmText(ownerB, B, invText({ no: "D4-W", sg: GS, bg: GB, seller: "Acme Supplies", buyer: "Beta Retail LLP" }), "PURCHASE", "SUPPLIER").catch((e) => e);
    expect(err).toBeInstanceOf(ConfirmBlockedError);
    expect((err as ConfirmBlockedError).issues.map((i) => i.code)).toContain("SHARED_BY_SUPPLIER");
  });

  it("dispute keeps both versions; credit note and resolution post on each side once", async () => {
    const { sharedId, hash } = await saleToB("D4-Q");
    await disputeShared(ownerB, sharedId, hash, { category: "QUANTITY_MISMATCH", reason: "Only 8 delivered", buyerClaimed: { totalPaise: 472000, items: [{ lineNo: 1, quantity: "8" }] }, evidence: [{ label: "GRN-77" }] }, B);
    const d = (await getSharedDetail(ownerS, sharedId, S))!;
    expect(d.status).toBe("DISPUTED");
    expect(d.cases[0].differences.map((x) => x.field)).toEqual(["Total", "Line 1 quantity"]);
    expect(d.cases[0].actions).toContain("SELLER_CREDIT_NOTE");
    const inv = await owner.invoice.findFirstOrThrow({ where: { orgId: S, number: "D4-Q" } });
    expect(inv.totalPaise).toBe(590000n); // seller original untouched
    await actOnCase(ownerS, d.cases[0].id, "SELLER_CREDIT_NOTE", { taxablePaise: 100000, cgstPaise: 9000, sgstPaise: 9000, note: "2 short" }, S);
    expect((await owner.invoice.findUniqueOrThrow({ where: { id: inv.id } })).creditedPaise).toBe(118000n);
    const before = await owner.journal.count({ where: { orgId: B } });
    await actOnCase(acctB, d.cases[0].id, "BUYER_ACCEPT_RESOLUTION", {}, B);
    expect(await owner.journal.count({ where: { orgId: B } })).toBe(before + 2); // purchase + credit note received
    const bB = await ledger(B, ownerB), bS = await ledger(S, ownerS);
    expect(bB.PURCHASE_RETURNS).toBe(100000n);
    expect(bS.SALES_RETURNS).toBe(100000n);
    expect(await journalsBalance(S)).toBe(0n);
    expect(await journalsBalance(B)).toBe(0n);
    await expect(actOnCase(acctB, d.cases[0].id, "COMMENT", { note: "late" }, B)).rejects.toBeInstanceOf(RuleError);
  });

  it("wrong-buyer dispute -> seller cancels -> seller's postings reverse to zero", async () => {
    const { sharedId, hash, invoiceId } = await saleToB("D4-C");
    await disputeShared(ownerB, sharedId, hash, { category: "WRONG_BUYER", reason: "Not ours" }, B);
    const caseId = (await getSharedDetail(ownerS, sharedId, S))!.cases[0].id;
    await actOnCase(ownerS, caseId, "SELLER_CANCEL", { note: "billed wrong party" }, S);
    const js = await owner.journal.findMany({ where: { orgId: S, invoiceId }, include: { entries: true } });
    const net = js.flatMap((j) => j.entries).reduce((a, e) => a + e.debitPaise - e.creditPaise, 0n);
    expect(js.map((j) => j.eventType).sort()).toEqual(["REVERSAL", "SALES_INVOICE_ISSUED"]);
    expect(net).toBe(0n);
    expect((await owner.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).status).toBe("CANCELLED");
  });

  it("payments: no overpayment, reversal posts once, cancel blocked while paid", async () => {
    const { invoiceId } = await saleToB("D4-P");
    await expect(recordPayment(ownerS, S, { invoiceId, amountPaise: 590001, method: "UPI", receivedOn: "2026-05-20" })).rejects.toBeInstanceOf(RuleError);
    const arBefore = (await ledger(S, ownerS)).AR;
    const { paymentId } = await recordPayment(ownerS, S, { invoiceId, amountPaise: 200000, method: "CHEQUE", receivedOn: "2026-05-20" });
    let b = await ledger(S, ownerS);
    expect([b.AR, b.BANK]).toEqual([arBefore - 200000n, 200000n]);
    expect((await reversePayment(ownerS, S, paymentId, "cheque bounced")).idempotent).toBe(false);
    expect((await reversePayment(ownerS, S, paymentId, "cheque bounced")).idempotent).toBe(true);
    b = await ledger(S, ownerS);
    expect([b.AR, b.BANK]).toEqual([arBefore, 0n]);
    expect(await owner.journal.count({ where: { orgId: S, eventType: "REVERSAL", sourceId: (await owner.journal.findFirstOrThrow({ where: { sourceId: paymentId } })).id } })).toBe(1);
    expect((await owner.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).status).toBe("ISSUED");
  });

  it("dashboards and GST report come from posted data", async () => {
    const s = await sellerDashboard(ownerS, S); // 12-month window ending now (credit notes are dated today)
    const bS = await ledger(S, ownerS);
    expect(s.sales.creditNotesPaise).toBe(bS.SALES_RETURNS);
    expect(s.sales.netPaise).toBe(s.sales.grossPaise - s.sales.creditNotesPaise);
    expect(s.receivables!.consistent).toBe(true);
    expect(s.queue.some((q) => q.status === "PENDING_BUYER")).toBe(true);
    const b = await buyerDashboard(ownerB, B);
    expect(b.pendingNotInBooksPaise).toBeGreaterThan(0n);
    expect(b.payables!.consistent).toBe(true);
    const m = await mainDashboard(ownerS, S);
    expect(m.pl.profitPaise).toBe(m.pl.netSalesPaise - m.pl.netPurchasesPaise);
    expect(m.balances.receivablesPaise).toBe(bS.AR);
    await expect(sellerDashboard(ownerX, S)).rejects.toBeInstanceOf(ForbiddenError);
    const gr = await gstReport(ownerS, S, "2025-05");
    expect(gr.salesRegister.every((r) => r.taxRuleVersion === "IN-GST-2017-07-01")).toBe(true); // invoices dated May 2025
    expect(gr.salesRegister.some((r) => r.taxReviewRequired)).toBe(true); // inter-state supply printed with CGST/SGST
  });

  it("shareSalesInvoice is idempotent", async () => {
    const inv = await owner.invoice.findFirstOrThrow({ where: { orgId: S, number: "D4-1" } });
    expect((await shareSalesInvoice(ownerS, S, inv.id)).status).toBe("ALREADY_SHARED");
  });
});
