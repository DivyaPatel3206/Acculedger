/**
 * Razorpay adapter (test mode first). Orders API + Checkout.js + webhooks.
 * Not exercised against Razorpay from the build sandbox (no network); see docs/payments.md for the test-mode setup.
 */
import { normalizeRazorpay } from "./normalize";
import { verifyRazorpayCheckout, verifyRazorpayWebhook } from "./signatures";
import { ProviderError, providerFetch, type PaymentProvider, type ProviderOrder, type ProviderPayment } from "./types";

const API = "https://api.razorpay.com/v1";
type Cfg = { keyId?: string; keySecret?: string; webhookSecret?: string; allowLive: boolean; timeoutMs: number };

export function razorpay(cfg: Cfg): PaymentProvider {
  if (!cfg.keyId || !cfg.keySecret || !cfg.webhookSecret) throw new ProviderError("NOT_CONFIGURED", "Razorpay keys and webhook secret are required");
  const live = cfg.keyId.startsWith("rzp_live_");
  if (live && !cfg.allowLive) throw new ProviderError("LIVE_KEYS_REFUSED", "Live Razorpay keys are refused unless RAZORPAY_ALLOW_LIVE=true");
  const auth = "Basic " + Buffer.from(`${cfg.keyId}:${cfg.keySecret}`).toString("base64");
  const call = (path: string, init: RequestInit = {}) => providerFetch(`${API}${path}`, { ...init, headers: { authorization: auth, "content-type": "application/json", ...(init.headers ?? {}) } }, cfg.timeoutMs);
  const toBig = (v: unknown) => (typeof v === "number" && Number.isSafeInteger(v) ? BigInt(v) : null);
  return {
    id: "razorpay",
    mode: live ? "LIVE" : "TEST",
    async createOrder(o): Promise<ProviderOrder> {
      const r = (await call("/orders", { method: "POST", body: JSON.stringify({ amount: Number(o.amountPaise), currency: "INR", receipt: o.receipt.slice(0, 40), notes: o.notes }) })) as Record<string, unknown>;
      const amount = toBig(r.amount);
      if (typeof r.id !== "string" || amount === null || r.currency !== "INR") throw new ProviderError("BAD_RESPONSE", "unexpected order response");
      return { orderId: r.id, amountPaise: amount, currency: "INR" };
    },
    verifyWebhook: (raw, h) => verifyRazorpayWebhook(raw, h.get("x-razorpay-signature"), cfg.webhookSecret),
    parseWebhook: (raw, h) => normalizeRazorpay(JSON.parse(raw), h.get("x-razorpay-event-id")),
    verifyCheckout: (c) => verifyRazorpayCheckout(c.orderId, c.paymentId, c.signature, cfg.keySecret),
    async fetchOrderPayments(orderId): Promise<ProviderPayment[]> {
      const r = (await call(`/orders/${encodeURIComponent(orderId)}/payments`)) as { items?: Record<string, unknown>[] };
      return (r.items ?? []).flatMap((p) => {
        const amount = toBig(p.amount);
        if (typeof p.id !== "string" || amount === null || typeof p.status !== "string") return [];
        return [{ paymentId: p.id, status: p.status as ProviderPayment["status"], amountPaise: amount, currency: String(p.currency), failureCode: (p.error_code as string) ?? null, failureReason: (p.error_description as string) ?? null, createdAt: typeof p.created_at === "number" ? new Date(p.created_at * 1000) : null }];
      });
    },
    checkoutConfig: (o) => ({ kind: "razorpay", keyId: cfg.keyId!, orderId: o.orderId, amountPaise: o.amountPaise.toString(), currency: "INR", mode: live ? "LIVE" : "TEST" }),
  };
}
