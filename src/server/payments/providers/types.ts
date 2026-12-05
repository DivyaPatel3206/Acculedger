import type { NormalizedEvent } from "./normalize";

/**
 * Server-side payment provider boundary. Card, UPI and netbanking details are entered on the provider's hosted
 * checkout; this application only ever sees provider ids, amounts and statuses.
 */
export type ProviderId = "razorpay" | "cashfree" | "mock";
export type ProviderMode = "TEST" | "LIVE" | "SIMULATED";
export type ProviderOrder = { orderId: string; amountPaise: bigint; currency: string };
export type ProviderPayment = { paymentId: string; status: "created" | "authorized" | "captured" | "failed" | "refunded"; amountPaise: bigint; currency: string; failureCode: string | null; failureReason: string | null; createdAt: Date | null };
export type CheckoutConfig =
  | { kind: "razorpay"; keyId: string; orderId: string; amountPaise: string; currency: "INR"; mode: ProviderMode }
  | { kind: "mock"; orderId: string; amountPaise: string; currency: "INR"; mode: "SIMULATED" }
  | { kind: "cashfree"; orderId: string; paymentSessionId: string; mode: ProviderMode };

export class ProviderError extends Error {
  constructor(public code: "NOT_CONFIGURED" | "NOT_IMPLEMENTED" | "TIMEOUT" | "NETWORK" | "HTTP_4XX" | "HTTP_5XX" | "BAD_RESPONSE" | "LIVE_KEYS_REFUSED", message: string) { super(message); this.name = "ProviderError"; }
}

export interface PaymentProvider {
  readonly id: ProviderId;
  readonly mode: ProviderMode;
  createOrder(o: { amountPaise: bigint; receipt: string; notes: Record<string, string> }): Promise<ProviderOrder>;
  /** Signature over the EXACT raw body; must be checked before parsing. */
  verifyWebhook(rawBody: string, headers: Headers): boolean;
  parseWebhook(rawBody: string, headers: Headers): NormalizedEvent;
  /** Browser checkout callback signature. A valid callback is recorded but never settles a payment. */
  verifyCheckout(c: { orderId: string; paymentId: string; signature: string }): boolean;
  /** Server-to-server status lookup used by reconciliation for delayed or missing webhooks. */
  fetchOrderPayments(orderId: string): Promise<ProviderPayment[]>;
  checkoutConfig(o: ProviderOrder): CheckoutConfig;
}

/** fetch with a hard timeout; maps failures to ProviderError codes. */
export async function providerFetch(url: string, init: RequestInit, timeoutMs: number): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    const name = (e as Error).name;
    throw new ProviderError(name === "TimeoutError" || name === "AbortError" ? "TIMEOUT" : "NETWORK", `provider request failed (${name})`);
  }
  if (res.status >= 500) throw new ProviderError("HTTP_5XX", `provider returned ${res.status}`);
  if (res.status >= 400) throw new ProviderError("HTTP_4XX", `provider returned ${res.status}`);
  try { return await res.json(); } catch { throw new ProviderError("BAD_RESPONSE", "provider returned invalid JSON"); }
}
