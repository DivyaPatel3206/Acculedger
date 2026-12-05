import "server-only";
import { getEnv } from "@/lib/env";
import { cashfree } from "./cashfree";
import { mockProvider } from "./mock";
import { razorpay } from "./razorpay";
import { ProviderError, type PaymentProvider } from "./types";

/** The configured provider, or null when online payments are off (PAYMENT_PROVIDER=none). Throws on misconfiguration. */
export function getPaymentProvider(): PaymentProvider | null {
  const e = getEnv();
  switch (e.PAYMENT_PROVIDER) {
    case "none": return null;
    case "mock": return mockProvider({ webhookSecret: e.MOCK_PAYMENT_WEBHOOK_SECRET, production: e.NODE_ENV === "production" });
    case "razorpay": return razorpay({ keyId: e.RAZORPAY_KEY_ID, keySecret: e.RAZORPAY_KEY_SECRET, webhookSecret: e.RAZORPAY_WEBHOOK_SECRET, allowLive: e.RAZORPAY_ALLOW_LIVE, timeoutMs: e.PROVIDER_TIMEOUT_MS });
    case "cashfree": return cashfree({ appId: e.CASHFREE_APP_ID, secretKey: e.CASHFREE_SECRET_KEY });
    default: return null;
  }
}
/** Provider for an incoming webhook path segment: only the configured one is accepted. */
export function providerForWebhook(id: string): PaymentProvider | null {
  try {
    const p = getPaymentProvider();
    return p && p.id === id ? p : null;
  } catch (e) {
    if (e instanceof ProviderError) return null;
    throw e;
  }
}
export { ProviderError };
