/**
 * Turns a provider webhook body into a normalized event plus an allow-listed payload for storage.
 * Card details, VPA, bank, contact and email are never stored (only method and ids).
 */
import type { EventKind } from "../payment-state";

export type NormalizedEvent = {
  provider: string; eventId: string; type: string; kind: EventKind;
  orderId: string | null; paymentId: string | null; amountPaise: bigint | null; currency: string | null;
  method: string | null; failureCode: string | null; failureReason: string | null; occurredAt: Date | null;
  payload: Record<string, unknown>;
};
export class MalformedEventError extends Error {}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const str = (v: unknown) => (typeof v === "string" && v.length > 0 && v.length <= 200 ? v : null);
const int = (v: unknown) => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? BigInt(v) : typeof v === "string" && /^\d{1,15}$/.test(v) ? BigInt(v) : null);

const RAZORPAY_KINDS: Record<string, EventKind> = {
  "payment.authorized": "AUTHORIZED",
  "payment.captured": "CAPTURED",
  "order.paid": "CAPTURED",
  "payment.failed": "FAILED",
  "refund.created": "REFUNDED",
  "refund.processed": "REFUNDED",
  "payment.refunded": "REFUNDED",
};
/**
 * Razorpay event body: { event, created_at, payload: { payment: { entity: {...} }, order: { entity: {...} } } }.
 * The idempotency key is the X-Razorpay-Event-Id header; if absent we fall back to a key derived from the
 * event type and payment id (stable across retries of the same event).
 */
export function normalizeRazorpay(body: unknown, headerEventId: string | null, provider = "razorpay"): NormalizedEvent {
  const b = obj(body), type = str(b.event);
  if (!type) throw new MalformedEventError("missing event type");
  const pl = obj(b.payload), pay = obj(obj(pl.payment).entity), ord = obj(obj(pl.order).entity), ref = obj(obj(pl.refund).entity);
  const paymentId = str(pay.id) ?? str(ref.payment_id);
  const orderId = str(pay.order_id) ?? str(ord.id);
  const eventId = str(headerEventId) ?? (paymentId ? `${type}:${paymentId}` : null);
  if (!eventId) throw new MalformedEventError("missing event id");
  const amount = int(pay.amount) ?? int(ord.amount_paid) ?? int(ord.amount);
  const created = typeof b.created_at === "number" ? new Date(b.created_at * 1000) : null;
  const kind = RAZORPAY_KINDS[type] ?? "OTHER";
  return {
    provider, eventId, type, kind, orderId, paymentId, amountPaise: amount, currency: str(pay.currency) ?? str(ord.currency),
    method: str(pay.method), failureCode: str(pay.error_code), failureReason: str(pay.error_description), occurredAt: created,
    payload: {
      event: type, created_at: b.created_at ?? null,
      payment: Object.keys(pay).length ? { id: pay.id ?? null, order_id: pay.order_id ?? null, amount: pay.amount ?? null, currency: pay.currency ?? null, status: pay.status ?? null, method: pay.method ?? null, captured: pay.captured ?? null, error_code: pay.error_code ?? null, error_reason: pay.error_reason ?? null, created_at: pay.created_at ?? null } : null,
      order: Object.keys(ord).length ? { id: ord.id ?? null, amount: ord.amount ?? null, amount_paid: ord.amount_paid ?? null, currency: ord.currency ?? null, status: ord.status ?? null } : null,
    },
  };
}
