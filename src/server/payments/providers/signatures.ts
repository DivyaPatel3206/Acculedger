/** Provider signature checks. Constant-time comparison over the exact raw request body. Pure (node:crypto only). */
import { createHmac, timingSafeEqual } from "node:crypto";

const safeEq = (a: Buffer, b: Buffer) => a.length === b.length && a.length > 0 && timingSafeEqual(a, b);
const hex = (s: string) => (/^[0-9a-f]+$/i.test(s) && s.length % 2 === 0 ? Buffer.from(s, "hex") : Buffer.alloc(0));

/** Razorpay webhook: X-Razorpay-Signature = hex(HMAC-SHA256(rawBody, webhookSecret)). */
export function verifyRazorpayWebhook(rawBody: string | Buffer, signature: string | null, secret: string | undefined): boolean {
  if (!signature || !secret) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest();
  return safeEq(expected, hex(signature.trim()));
}
/** Razorpay Checkout handler: razorpay_signature = hex(HMAC-SHA256(`${order_id}|${payment_id}`, keySecret)). */
export function verifyRazorpayCheckout(orderId: string, paymentId: string, signature: string, keySecret: string | undefined): boolean {
  if (!orderId || !paymentId || !signature || !keySecret) return false;
  const expected = createHmac("sha256", keySecret).update(`${orderId}|${paymentId}`).digest();
  return safeEq(expected, hex(signature.trim()));
}
/** Cashfree PG webhook: x-webhook-signature = base64(HMAC-SHA256(timestamp + rawBody, secret)). Not exercised against Cashfree. */
export function verifyCashfreeWebhook(rawBody: string, timestamp: string | null, signature: string | null, secret: string | undefined): boolean {
  if (!timestamp || !signature || !secret) return false;
  const expected = createHmac("sha256", secret).update(timestamp + rawBody).digest();
  let given: Buffer;
  try { given = Buffer.from(signature.trim(), "base64"); } catch { return false; }
  return safeEq(expected, given);
}
/** Test/mock provider uses the Razorpay scheme with its own secret. */
export const signHex = (body: string, secret: string) => createHmac("sha256", secret).update(body).digest("hex");
