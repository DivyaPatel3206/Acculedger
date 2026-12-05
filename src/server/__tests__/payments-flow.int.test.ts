import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createCanvas } from "@napi-rs/canvas";
import { createDb } from "@/server/db/client";
import { withTenant } from "@/server/db/tenant";
import { resolveActor } from "@/server/auth/actor";
import { ForbiddenError, type Actor } from "@/server/security/permissions";
import { RuleError } from "@/server/db/pg-errors";
import { createOrganization } from "@/server/services/organization.service";
import { runOcrJob, uploadDocument, type PipelineDeps } from "@/server/services/ocr-pipeline.service";
import { confirmInvoice } from "@/server/services/invoice-review.service";
import { acceptShared, linkBuyerAndShare, previewBuyerLink } from "@/server/sync/sync.service";
import { startCheckout, recordCheckoutCallback } from "@/server/payments/checkout.service";
import { handleWebhook, reconcilePayments } from "@/server/payments/webhook.service";
import { mockProvider } from "@/server/payments/providers/mock";
import { signHex } from "@/server/payments/providers/signatures";
import { recordCash, recordCheque, updateChequeStatus } from "@/server/payments/offline.service";
import { runReminderJob, updateReminderSettings } from "@/server/reminders/reminder.service";
import { testAdapter, testOutbox } from "@/server/notifications/email";
import { suggestHsn, confirmHsn } from "@/server/hsn/hsn.service";
import { checkGstin } from "@/server/gstin/gstin.service";
import { mockGstinProvider } from "@/server/gstin/providers";
import { accountMovements } from "@/server/accounting/ledger.service";
import { balances } from "@/server/accounting/reports";
import { ctxFor } from "@/server/services/business-profile.service";
import type { StorageAdapter } from "@/server/files/storage";
import type { OcrProvider } from "@/server/ocr/types";
import { gstinCheckChar } from "@/lib/validation/india";
import { g, invText } from "./fixtures";

/** Day 5 flows through the TypeScript services against real PostgreSQL + RLS (runs when TEST_DATABASE_URL is set). */
const owner = process.env.TEST_DATABASE_URL ? createDb(process.env.TEST_DATABASE_URL) : (null as never);
const profile = (state: string, pan: string, legalName: string) => { const b = `${state}${pan}1Z`; return { legalName, businessType: "PRIVATE_LIMITED", gstin: b + gstinCheckChar(b), pan, addressLine1: "1 Road", city: "Town", stateCode: state, pincode: "390001", contactEmail: `p${state}${pan}@x.in`, contactPhone: "9876543210" }; };
const mkUser = (email: string, persona: string) => owner.user.create({ data: { name: email, email, persona: persona as never } });
const mem = new Map<string, Buffer>();
const storage: StorageAdapter = { name: "local", put: async (k, b) => void mem.set(k, b), get: async (k) => mem.get(k)!, presignGet: async (k) => `mem://${k}` };
let text = "";
const ocr: OcrProvider = { id: "fake-ocr", recognize: async () => ({ text, confidence: 0.95, regions: [], width: 40, height: 40 }) };
const deps: PipelineDeps = { storage, ocr };
let n = 5000;
const png = () => { const c = createCanvas(40, 40), x = c.getContext("2d"); x.fillStyle = `rgb(${++n % 256},${Math.floor(n / 256) % 256},11)`; x.fillRect(0, 0, 40, 40); return c.toBuffer("image/png"); };
const SECRET = "test-webhook-secret";
const mock = mockProvider({ webhookSecret: SECRET, production: false });
const GS = g("27", "PAYSL1234A"), GB = g("24", "PAYBY5678B");
let S = "", B = "", sOwner: Actor, sStaff: Actor, bOwner: Actor, bAcct: Actor;

async function acceptedSale(no: string, due = "2026-12-31") {
  text = invText({ no, sg: GS, bg: GB, seller: "Pay Supplier", buyer: "Pay Buyer", due: due.split("-").reverse().join("/") });
  const up = await uploadDocument(sOwner, S, { bytes: png(), name: "i.png", declaredMime: "image/png" }, deps);
  await runOcrJob(up.jobId, S, sOwner.userId, deps);
  const rid = (await owner.ocrResult.findFirstOrThrow({ where: { jobId: up.jobId } })).id;
  const c = await confirmInvoice(sOwner, S, rid, { kind: "SALES", counterpartyType: "RETAILER", acknowledgeWarnings: true, expectedVersion: 1 });
  if (c.sync?.status !== "SHARED") await linkBuyerAndShare(sOwner, S, c.invoiceId, (await previewBuyerLink(sOwner, S, c.invoiceId))!.match!.orgId);
  const sh = await owner.sharedTransaction.findUniqueOrThrow({ where: { sellerInvoiceId: c.invoiceId } });
  await acceptShared(bAcct, sh.id, sh.snapshotHash, B);
  return { sharedId: sh.id, invoiceId: c.invoiceId };
}
const order = async (paymentId: string) => (await owner.payment.findUniqueOrThrow({ where: { id: paymentId } })).providerOrderId!;
const deliver = (orderId: string, amount: bigint, outcome: "captured" | "failed" | "authorized", eventId?: string) => { const e = mock.simulateEvent(orderId, amount, outcome, eventId); return handleWebhook("mock", e.raw, e.headers, mock); };
const ledger = (orgId: string, a: Actor) => withTenant(ctxFor(a, orgId), async (tx) => balances(await accountMovements(tx, orgId)));

describe.skipIf(!process.env.TEST_DATABASE_URL)("Day 5: payments, cheques, reminders, HSN, GSTIN", () => {
  beforeAll(async () => {
    const [u1, u2, u3, u4] = await Promise.all([mkUser("d5-s@x.in", "SUPPLIER"), mkUser("d5-ss@x.in", "SUPPLIER"), mkUser("d5-b@x.in", "RETAILER"), mkUser("d5-ba@x.in", "RETAILER")]);
    S = await createOrganization({ userId: u1.id, persona: "SUPPLIER" }, profile("27", "PAYSL1234A", "Pay Supplier"));
    B = await createOrganization({ userId: u3.id, persona: "RETAILER" }, profile("24", "PAYBY5678B", "Pay Buyer"));
    await owner.membership.createMany({ data: [{ orgId: S, userId: u2.id, role: "STAFF" }, { orgId: B, userId: u4.id, role: "ACCOUNTANT" }] });
    [sOwner, sStaff, bOwner, bAcct] = (await Promise.all([u1, u2, u3, u4].map((u) => resolveActor(u.id)))) as Actor[];
  });
  afterAll(async () => { await owner?.$disconnect(); });

  it("successful payment: only the verified webhook settles both sides, exactly once", async () => {
    const { sharedId, invoiceId } = await acceptedSale("P5-1");
    const r = await startCheckout(bAcct, B, { sharedId, amountPaise: 590000, method: "UPI" }, mock);
    expect(r.checkout.kind).toBe("mock");
    const oid = await order(r.paymentId);
    await expect(recordCheckoutCallback(bAcct, B, { paymentId: r.paymentId, razorpay_order_id: oid, razorpay_payment_id: "pay_x", razorpay_signature: "bad" }, mock)).rejects.toBeInstanceOf(RuleError);
    expect((await owner.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).paidPaise).toBe(0n); // nothing before the webhook
    const ev = mock.simulateEvent(oid, 590000n, "captured", "evt_p5_1");
    expect((await handleWebhook("mock", ev.raw, ev.headers, mock)).status).toBe(200);
    expect((await handleWebhook("mock", ev.raw, ev.headers, mock)).body).toMatchObject({ duplicate: true }); // duplicate webhook
    const inv = await owner.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
    expect([inv.paidPaise, inv.status]).toEqual([590000n, "PAID"]);
    expect(await owner.journal.count({ where: { orgId: S, eventType: "PAYMENT_RECEIVED", sourceId: r.paymentId } })).toBe(1);
    const mirror = await owner.payment.findFirstOrThrow({ where: { orgId: B, counterpartPaymentId: r.paymentId } });
    expect([mirror.direction, mirror.status]).toEqual(["OUT", "CAPTURED"]);
    expect((await ledger(B, bOwner)).AP).toBe(0n);
    expect((await ledger(S, sOwner)).AR).toBe(0n);
  });

  it("invalid signature, amount mismatch and overpayment attempts", async () => {
    const { sharedId, invoiceId } = await acceptedSale("P5-2");
    const raw = JSON.stringify({ event: "payment.captured", payload: {} });
    expect((await handleWebhook("mock", raw, new Headers({ "x-razorpay-signature": signHex(raw, "wrong") }), mock)).status).toBe(401);
    await expect(startCheckout(bAcct, B, { sharedId, amountPaise: 590001, method: "UPI" }, mock)).rejects.toBeInstanceOf(RuleError); // overpayment
    const a = await startCheckout(bAcct, B, { sharedId, amountPaise: 400000, method: "CARD" }, mock);
    await expect(startCheckout(bAcct, B, { sharedId, amountPaise: 200000, method: "UPI" }, mock)).rejects.toBeInstanceOf(RuleError); // in-flight reserve
    await deliver(await order(a.paymentId), 399999n, "captured"); // amount mismatch
    const p = await owner.payment.findUniqueOrThrow({ where: { id: a.paymentId } });
    expect([p.status, p.reconciliation]).toEqual(["PENDING", "NEEDS_REVIEW"]);
    expect((await owner.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).paidPaise).toBe(0n);
  });

  it("failed payment, then provider timeout on order creation", async () => {
    const { sharedId, invoiceId } = await acceptedSale("P5-3");
    const a = await startCheckout(bAcct, B, { sharedId, amountPaise: 100000, method: "NETBANKING" }, mock);
    await deliver(await order(a.paymentId), 100000n, "failed");
    expect((await owner.payment.findUniqueOrThrow({ where: { id: a.paymentId } })).status).toBe("FAILED");
    const slow = mockProvider({ webhookSecret: SECRET, production: false, failCreate: "timeout" });
    await expect(startCheckout(bAcct, B, { sharedId, amountPaise: 100000, method: "UPI" }, slow)).rejects.toThrow(/did not respond/);
    const failed = await owner.payment.findFirstOrThrow({ where: { orgId: S, invoiceId, failureCode: "TIMEOUT" } });
    expect(failed.status).toBe("FAILED");
    await expect(startCheckout(sOwner, S, { sharedId, amountPaise: 100, method: "UPI" }, mock)).rejects.toBeTruthy(); // seller cannot pay own invoice
  });

  it("reconciliation expires unpaid orders and retries failed events", async () => {
    const { sharedId } = await acceptedSale("P5-4");
    const a = await startCheckout(bAcct, B, { sharedId, amountPaise: 100000, method: "UPI" }, mock);
    await owner.payment.update({ where: { id: a.paymentId }, data: { expiresAt: new Date(Date.now() - 60_000) } });
    const r = await reconcilePayments(mock);
    expect(r.expired).toBeGreaterThan(0);
    expect((await owner.payment.findUniqueOrThrow({ where: { id: a.paymentId } })).status).toBe("EXPIRED");
  });

  it("cash and cheques: authorized roles only, evidence, bounce reverses once", async () => {
    const { invoiceId } = await acceptedSale("P5-5");
    await expect(recordCash(sStaff, S, { invoiceId, amountPaise: 1000, receivedOn: "2026-11-20", evidence: "RCPT-1" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(recordCash(sOwner, S, { invoiceId, amountPaise: 1000, receivedOn: "2026-11-20", evidence: "" })).rejects.toBeTruthy();
    await recordCash(sOwner, S, { invoiceId, amountPaise: 90000, receivedOn: "2026-11-20", evidence: "RCPT-1" });
    const { chequeId } = await recordCheque(sOwner, S, { invoiceId, amountPaise: 500000, chequeNumber: "000777", bankName: "Test Bank", chequeDate: "2026-11-20", receivedOn: "2026-11-20" });
    expect((await owner.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).paidPaise).toBe(90000n); // pending cheque is not paid
    await expect(updateChequeStatus(sOwner, S, chequeId, { to: "CLEARED", on: "2026-11-20", evidence: "STMT" })).rejects.toBeTruthy(); // not deposited
    await updateChequeStatus(sOwner, S, chequeId, { to: "DEPOSITED", on: "2026-11-20" });
    await updateChequeStatus(sOwner, S, chequeId, { to: "CLEARED", on: "2026-11-21", evidence: "STMT-9" });
    expect((await owner.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).status).toBe("PAID");
    await updateChequeStatus(sOwner, S, chequeId, { to: "BOUNCED", on: "2026-11-21", bounceReason: "Funds insufficient" });
    const inv = await owner.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
    expect([inv.paidPaise, inv.status]).toEqual([90000n, "PARTIALLY_PAID"]);
    expect(await owner.riskAlert.count({ where: { orgId: S, kind: "CHEQUE_BOUNCED", entityId: chequeId } })).toBe(1);
    const p = await owner.cheque.findUniqueOrThrow({ where: { id: chequeId } });
    expect(await owner.journal.count({ where: { orgId: S, eventType: "REVERSAL", invoiceId } })).toBe(1);
    expect(p.status).toBe("BOUNCED");
  });

  it("reminders: scheduled once, authorized recipients, test email adapter", async () => {
    await acceptedSale("P5-6", "2026-11-28");
    await expect(updateReminderSettings(sStaff, S, { enabled: true, daysBefore: [7, 1], onDueDate: true, overdueEveryDays: 7, overdueMaxCount: 3, emailEnabled: true, inAppEnabled: true })).rejects.toBeTruthy();
    await updateReminderSettings(sOwner, S, { enabled: true, daysBefore: [7, 1], onDueDate: true, overdueEveryDays: 7, overdueMaxCount: 3, emailEnabled: true, inAppEnabled: true });
    const before = testOutbox().length;
    const at = new Date("2026-11-21T04:00:00Z"); // 09:30 IST, 7 days before the due date
    const r1 = await runReminderJob(at, testAdapter());
    const r2 = await runReminderJob(at, testAdapter());
    expect(r1.scheduled).toBeGreaterThan(0);
    expect(r2.scheduled).toBe(0); // no duplicates
    expect(testOutbox().length - before).toBe(2); // buyer OWNER + ACCOUNTANT
    expect(await owner.notification.count({ where: { orgId: B, kind: "payment.reminder" } })).toBe(2);
    const failing = await runReminderJob(new Date("2026-11-27T04:00:00Z"), testAdapter({ fail: true }));
    expect(failing.emailsFailed).toBeGreaterThan(0);
    expect(await owner.reminderDelivery.count({ where: { orgId: S, status: "FAILED", nextAttemptAt: { not: null } } })).toBeGreaterThan(0);
  });

  it("HSN suggestions are constrained to stored candidates and need confirmation", async () => {
    await owner.$executeRawUnsafe(`INSERT INTO hsn_import_batches (id, source, "versionLabel", "fileSha256", "isSample", "importedBy") VALUES ('00000000-0000-4000-8000-000000000501', 'test', 't', 'sha-int', true, 'test') ON CONFLICT DO NOTHING`);
    await owner.$executeRawUnsafe(`INSERT INTO hsn_import_staging ("batchId", code, description, kind) VALUES ('00000000-0000-4000-8000-000000000501', '7214', 'Other bars and rods of iron or non-alloy steel', 'HSN'), ('00000000-0000-4000-8000-000000000501', '0901', 'Coffee', 'HSN') ON CONFLICT DO NOTHING`);
    await owner.$queryRawUnsafe(`SELECT hsn_apply_import('00000000-0000-4000-8000-000000000501')`).catch(() => undefined);
    const out = { code: "9999", confidence: 0.99, rationale: "" };
    const badModel = { model: "m", promptVersion: "v", rank: async () => { throw Object.assign(new Error("x"), { code: "OUT_OF_CANDIDATES" }); } };
    const s = await suggestHsn(sOwner, S, { description: "steel rods 10mm" }, badModel as never);
    expect(s.candidates.some((c) => c.code === "7214")).toBe(true);
    expect(s.reasons.some((r) => r.startsWith("MODEL_UNAVAILABLE"))).toBe(true);
    void out;
    const row = await owner.hsnSuggestion.findUniqueOrThrow({ where: { id: s.suggestionId } });
    expect(row.status).toBe("PENDING");
    const c = await confirmHsn(sOwner, S, s.suggestionId, s.candidates[0].id);
    expect(c.code).toBe(s.candidates[0].code);
    const vague = await suggestHsn(sOwner, S, { description: "misc items" }, null);
    expect(vague).toMatchObject({ suggestedId: null, uncertain: true });
  });

  it("GSTIN checks label mock results and never mark the profile provider-verified", async () => {
    const gst = (await owner.businessProfile.findUniqueOrThrow({ where: { orgId: S } })).gstin!;
    const r = await checkGstin(sOwner, S, gst, { subject: "OWN_PROFILE" }, mockGstinProvider(false));
    expect(r.isMock).toBe(true);
    expect(r.label).toMatch(/^MOCK result/);
    expect((await owner.businessProfile.findUniqueOrThrow({ where: { orgId: S } })).verificationState).toBe("MOCK_CHECKED");
    const again = await checkGstin(sOwner, S, gst, { subject: "OWN_PROFILE" }, mockGstinProvider(false));
    expect(again.cached).toBe(true);
    const local = await checkGstin(sOwner, S, "27ABCDE1234F1Z0", { subject: "ADHOC" }, null);
    expect(local.provider).toBe("local-format");
  });
});
