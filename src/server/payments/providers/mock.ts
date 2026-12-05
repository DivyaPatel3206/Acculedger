/**
 * Simulated provider for development and tests. No money moves and nothing leaves the server. Every result it
 * produces is labelled SIMULATED in the UI and in payments.checkoutMode. Refused when NODE_ENV=production.
 * Its webhooks use the Razorpay body format and signature scheme with MOCK_PAYMENT_WEBHOOK_SECRET, so simulated events
 * go through exactly the same verification and processing path as real ones.
 */
import { randomBytes } from "node:crypto";
import { normalizeRazorpay } from "./normalize";
import { signHex, verifyRazorpayWebhook } from "./signatures";
import { ProviderError, type PaymentProvider } from "./types";

export type MockOutcome = "captured" | "failed" | "authorized" | "timeout";
export function mockProvider(cfg: { webhookSecret: string; production: boolean; failCreate?: "timeout" | "error" }): PaymentProvider & { simulateEvent(orderId: string, amountPaise: bigint, outcome: Exclude<MockOutcome, "timeout">, eventId?: string): { raw: string; headers: Headers } } {
  if (cfg.production) throw new ProviderError("NOT_CONFIGURED", "The mock payment provider is disabled in production");
  return {
    id: "mock",
    mode: "SIMULATED",
    async createOrder(o) {
      if (cfg.failCreate === "timeout") throw new ProviderError("TIMEOUT", "simulated provider timeout");
      if (cfg.failCreate === "error") throw new ProviderError("HTTP_5XX", "simulated provider error");
      return { orderId: `order_mock_${randomBytes(8).toString("hex")}`, amountPaise: o.amountPaise, currency: "INR" };
    },
    verifyWebhook: (raw, h) => verifyRazorpayWebhook(raw, h.get("x-razorpay-signature"), cfg.webhookSecret),
    parseWebhook: (raw, h) => normalizeRazorpay(JSON.parse(raw), h.get("x-razorpay-event-id"), "mock"),
    verifyCheckout: () => false, // the simulated checkout has no browser callback
    fetchOrderPayments: async () => [], // nothing to reconcile against: unfinished simulated orders expire
    checkoutConfig: (o) => ({ kind: "mock", orderId: o.orderId, amountPaise: o.amountPaise.toString(), currency: "INR", mode: "SIMULATED" }),
    simulateEvent(orderId, amountPaise, outcome, eventId = `evt_mock_${randomBytes(8).toString("hex")}`) {
      const paymentId = `pay_mock_${randomBytes(6).toString("hex")}`;
      const event = outcome === "captured" ? "payment.captured" : outcome === "authorized" ? "payment.authorized" : "payment.failed";
      const raw = JSON.stringify({
        entity: "event", event, created_at: Math.floor(Date.now() / 1000),
        payload: { payment: { entity: { id: paymentId, order_id: orderId, amount: Number(amountPaise), currency: "INR", status: outcome, method: "upi", ...(outcome === "failed" ? { error_code: "SIMULATED_DECLINE", error_description: "Simulated failure" } : {}) } } },
      });
      return { raw, headers: new Headers({ "x-razorpay-signature": signHex(raw, cfg.webhookSecret), "x-razorpay-event-id": eventId }) };
    },
  };
}
