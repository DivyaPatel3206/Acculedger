/**
 * Cashfree adapter boundary. Webhook signature verification is implemented (and unit-tested against the documented
 * scheme); order creation, event mapping and status lookup are NOT implemented yet. Selecting PAYMENT_PROVIDER=cashfree
 * therefore fails at checkout with NOT_IMPLEMENTED instead of half-working.
 * To finish: POST /pg/orders (x-client-id, x-client-secret, x-api-version) -> payment_session_id; map
 * PAYMENT_SUCCESS_WEBHOOK / PAYMENT_FAILED_WEBHOOK to CAPTURED / FAILED in a normalizeCashfree(); GET /pg/orders/{id}/payments.
 */
import { verifyCashfreeWebhook } from "./signatures";
import { ProviderError, type PaymentProvider } from "./types";

export function cashfree(cfg: { appId?: string; secretKey?: string }): PaymentProvider {
  if (!cfg.appId || !cfg.secretKey) throw new ProviderError("NOT_CONFIGURED", "Cashfree app id and secret key are required");
  const todo = (): never => { throw new ProviderError("NOT_IMPLEMENTED", "The Cashfree adapter is a boundary only; use Razorpay test mode"); };
  return {
    id: "cashfree",
    mode: "TEST",
    createOrder: async () => todo(),
    verifyWebhook: (raw, h) => verifyCashfreeWebhook(raw, h.get("x-webhook-timestamp"), h.get("x-webhook-signature"), cfg.secretKey),
    parseWebhook: () => todo(),
    verifyCheckout: () => false,
    fetchOrderPayments: async () => todo(),
    checkoutConfig: () => todo(),
  };
}
