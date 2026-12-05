import { describe, expect, it } from "vitest";
import { canTransition, decide, type PaymentView, type ProviderEvent } from "@/server/payments/payment-state";
import { signHex, verifyCashfreeWebhook, verifyRazorpayCheckout, verifyRazorpayWebhook } from "@/server/payments/providers/signatures";
import { MalformedEventError, normalizeRazorpay } from "@/server/payments/providers/normalize";
import { paymentMade, paymentReceived } from "@/server/accounting/posting-rules";
import { balances } from "@/server/accounting/reports";
import { CHART } from "@/server/accounting/chart";
import { createHmac } from "node:crypto";

const pay = (o: Partial<PaymentView> = {}): PaymentView => ({ status: "PENDING", amountPaise: 400000n, providerOrderId: "order_1", providerPaymentId: null, currency: "INR", ...o });
const ev = (o: Partial<ProviderEvent> = {}): ProviderEvent => ({ kind: "CAPTURED", orderId: "order_1", paymentId: "pay_1", amountPaise: 400000n, currency: "INR", ...o });

describe("payment state machine (mirror of guard_payment)", () => {
  it("allows the provider lifecycle and nothing backwards", () => {
    expect(canTransition("PENDING", "AUTHORIZED", true)).toBe(true);
    expect(canTransition("AUTHORIZED", "CAPTURED", true)).toBe(true);
    expect(canTransition("CAPTURED", "PENDING", true)).toBe(false);
    expect(canTransition("CAPTURED", "FAILED", true)).toBe(false);
    expect(canTransition("REVERSED", "CAPTURED", true)).toBe(false);
  });
  it("retry/late capture on a failed or expired order only via the provider", () => {
    expect(canTransition("FAILED", "CAPTURED", true)).toBe(true);
    expect(canTransition("FAILED", "CAPTURED", false)).toBe(false);
    expect(canTransition("EXPIRED", "CAPTURED", true)).toBe(true);
  });
});

describe("applying verified provider events", () => {
  it("captures exactly the order amount", () => {
    expect(decide(pay(), ev(), 590000n)).toEqual({ action: "CAPTURE", appliedPaise: 400000n, unappliedPaise: 0n });
  });
  it("a duplicate capture changes nothing", () => {
    expect(decide(pay({ status: "CAPTURED", providerPaymentId: "pay_1" }), ev(), 190000n)).toEqual({ action: "IGNORE", reason: "ALREADY_CAPTURED" });
  });
  it("a second, different capture on the same order goes to review", () => {
    expect(decide(pay({ status: "CAPTURED", providerPaymentId: "pay_1" }), ev({ paymentId: "pay_2" }), 190000n).action).toBe("REVIEW");
  });
  it("amount, currency or order mismatch never updates the invoice", () => {
    expect(decide(pay(), ev({ amountPaise: 399999n }), 590000n)).toEqual({ action: "REVIEW", reason: "AMOUNT_MISMATCH" });
    expect(decide(pay(), ev({ currency: "USD" }), 590000n)).toEqual({ action: "REVIEW", reason: "CURRENCY_MISMATCH" });
    expect(decide(pay(), ev({ orderId: "order_2" }), 590000n)).toEqual({ action: "REVIEW", reason: "ORDER_MISMATCH" });
    expect(decide(pay(), ev({ amountPaise: null }), 590000n).action).toBe("REVIEW");
  });
  it("overpayment: the excess is kept unapplied, the invoice is never over-paid", () => {
    expect(decide(pay(), ev(), 150000n)).toEqual({ action: "CAPTURE", appliedPaise: 150000n, unappliedPaise: 250000n });
    expect(decide(pay(), ev(), 0n)).toEqual({ action: "CAPTURE", appliedPaise: 0n, unappliedPaise: 400000n });
    expect(decide(pay(), ev(), -5n)).toEqual({ action: "CAPTURE", appliedPaise: 0n, unappliedPaise: 400000n });
  });
  it("failures: recorded with a code; a late failure after capture is ignored", () => {
    expect(decide(pay(), ev({ kind: "FAILED", failureCode: "BAD_REQUEST_ERROR", failureReason: "declined" }), 590000n)).toEqual({ action: "FAIL", code: "BAD_REQUEST_ERROR", reason: "declined" });
    expect(decide(pay({ status: "CAPTURED" }), ev({ kind: "FAILED" }), 0n)).toEqual({ action: "IGNORE", reason: "ALREADY_FINAL" });
  });
  it("authorization does not capture; refunds need manual handling", () => {
    expect(decide(pay(), ev({ kind: "AUTHORIZED" }), 590000n)).toEqual({ action: "AUTHORIZE" });
    expect(decide(pay({ status: "CAPTURED" }), ev({ kind: "REFUNDED" }), 0n).action).toBe("REVIEW");
  });
  it("capture after a failed attempt on the same order is accepted", () => {
    expect(decide(pay({ status: "FAILED" }), ev(), 590000n).action).toBe("CAPTURE");
  });
});

describe("signatures", () => {
  const body = JSON.stringify({ event: "payment.captured", payload: {} });
  it("Razorpay webhook: HMAC over the exact raw body", () => {
    const sig = signHex(body, "whsec");
    expect(verifyRazorpayWebhook(body, sig, "whsec")).toBe(true);
    expect(verifyRazorpayWebhook(body + " ", sig, "whsec")).toBe(false); // re-serialised body fails
    expect(verifyRazorpayWebhook(body, sig, "other")).toBe(false);
    expect(verifyRazorpayWebhook(body, "zz", "whsec")).toBe(false);
    expect(verifyRazorpayWebhook(body, null, "whsec")).toBe(false);
    expect(verifyRazorpayWebhook(body, sig, undefined)).toBe(false);
  });
  it("Razorpay checkout callback: HMAC(order_id|payment_id)", () => {
    const sig = createHmac("sha256", "key_secret").update("order_1|pay_1").digest("hex");
    expect(verifyRazorpayCheckout("order_1", "pay_1", sig, "key_secret")).toBe(true);
    expect(verifyRazorpayCheckout("order_1", "pay_2", sig, "key_secret")).toBe(false);
  });
  it("Cashfree webhook: base64 HMAC(timestamp + body)", () => {
    const sig = createHmac("sha256", "cf").update("1700000000" + body).digest("base64");
    expect(verifyCashfreeWebhook(body, "1700000000", sig, "cf")).toBe(true);
    expect(verifyCashfreeWebhook(body, "1700000001", sig, "cf")).toBe(false);
  });
});

describe("Razorpay event normalization", () => {
  const raw = {
    entity: "event", event: "payment.captured", created_at: 1763700000,
    payload: { payment: { entity: { id: "pay_1", order_id: "order_1", amount: 400000, currency: "INR", status: "captured", method: "card", card: { last4: "1111", network: "Visa" }, email: "a@b.in", contact: "+919999999999", vpa: null, bank: null } } },
  };
  it("extracts ids and amount; idempotency key from the header", () => {
    const n = normalizeRazorpay(raw, "evt_abc");
    expect(n).toMatchObject({ eventId: "evt_abc", kind: "CAPTURED", orderId: "order_1", paymentId: "pay_1", amountPaise: 400000n, currency: "INR", method: "card" });
  });
  it("never stores card, contact or email", () => {
    const s = JSON.stringify(normalizeRazorpay(raw, "evt_abc").payload);
    expect(s.includes("1111") || s.includes("a@b.in") || s.includes("9999999999") || s.includes("Visa")).toBe(false);
  });
  it("falls back to a stable key and rejects malformed bodies", () => {
    expect(normalizeRazorpay(raw, null).eventId).toBe("payment.captured:pay_1");
    expect(() => normalizeRazorpay({ payload: {} }, "e")).toThrow(MalformedEventError);
    expect(normalizeRazorpay({ ...raw, event: "payment.dispute.created" }, "e").kind).toBe("OTHER");
  });
  it("rejects non-integer or negative amounts", () => {
    expect(normalizeRazorpay({ ...raw, payload: { payment: { entity: { ...raw.payload.payment.entity, amount: 40.5 } } } }, "e").amountPaise).toBeNull();
    expect(normalizeRazorpay({ ...raw, payload: { payment: { entity: { ...raw.payload.payment.entity, amount: -1 } } } }, "e").amountPaise).toBeNull();
  });
});

describe("payment postings with unapplied excess", () => {
  const rows = (ls: ReturnType<typeof paymentReceived>) => ls.map((l) => ({ code: CHART[l.account].code, debitPaise: l.debitPaise, creditPaise: l.creditPaise }));
  it("receipt: excess goes to customer advances, AR only by the applied part", () => {
    const b = balances(rows(paymentReceived(400000n, 250000n)));
    expect([b.BANK, b.AR, b.CUSTOMER_ADVANCES]).toEqual([400000n, -150000n, 250000n]);
  });
  it("payment made: excess goes to supplier advances", () => {
    const b = balances(rows(paymentMade(400000n, 100000n)));
    expect([b.BANK, b.AP, b.SUPPLIER_ADVANCES]).toEqual([-400000n, -300000n, 100000n]);
  });
  it("unapplied cannot exceed the amount", () => {
    expect(() => paymentReceived(100n, 101n)).toThrow();
  });
});
