/**
 * Payment lifecycle. The database trigger guard_payment() (migration 0005) enforces the same edges; this module is
 * the readable source and decides how a verified provider event applies. Pure, no I/O.
 *
 *   PENDING ──► AUTHORIZED ──► CAPTURED ──► REFUNDED / REVERSED
 *      │  └──────────────────────►│
 *      ├─► FAILED ─┐ (a retry on the same provider order may still authorize/capture)
 *      └─► EXPIRED ┴─► AUTHORIZED / CAPTURED  (late capture)
 *   MANUALLY_RECORDED ──► REVERSED            (manual receipts, Day 4)
 *
 * Only CAPTURED moves money in the books. AUTHORIZED, a verified browser callback, or a redirect never do.
 */
export type PaymentStatus = "PENDING" | "AUTHORIZED" | "CAPTURED" | "FAILED" | "EXPIRED" | "REFUNDED" | "REVERSED" | "MANUALLY_RECORDED";
const EDGES: Record<PaymentStatus, readonly PaymentStatus[]> = {
  PENDING: ["AUTHORIZED", "CAPTURED", "FAILED", "EXPIRED"],
  AUTHORIZED: ["CAPTURED", "FAILED", "EXPIRED"],
  FAILED: ["AUTHORIZED", "CAPTURED"],
  EXPIRED: ["AUTHORIZED", "CAPTURED"],
  CAPTURED: ["REFUNDED", "REVERSED"],
  MANUALLY_RECORDED: ["REVERSED"],
  REFUNDED: [],
  REVERSED: [],
};
export const canTransition = (from: PaymentStatus, to: PaymentStatus, viaProvider: boolean) =>
  from === to || (EDGES[from].includes(to) && (!["FAILED", "EXPIRED"].includes(from) || viaProvider));

export type EventKind = "AUTHORIZED" | "CAPTURED" | "FAILED" | "REFUNDED" | "OTHER";
export type ProviderEvent = { kind: EventKind; orderId: string | null; paymentId: string | null; amountPaise: bigint | null; currency: string | null; failureCode?: string | null; failureReason?: string | null };
export type PaymentView = { status: PaymentStatus; amountPaise: bigint; providerOrderId: string | null; providerPaymentId: string | null; currency: string };
export type Decision =
  | { action: "CAPTURE"; appliedPaise: bigint; unappliedPaise: bigint }
  | { action: "AUTHORIZE" }
  | { action: "FAIL"; code: string; reason: string | null }
  | { action: "IGNORE"; reason: string }
  | { action: "REVIEW"; reason: string };

/**
 * How a signature-verified provider event applies to our payment. Everything is validated first: order, amount,
 * currency. `openPaise` is the invoice's outstanding balance (total − paid − credited) at the time of capture.
 * A capture larger than the outstanding balance is still recorded (the money was taken) — the excess is kept
 * unapplied (advance) and flagged for review rather than over-paying the invoice.
 */
export function decide(p: PaymentView, e: ProviderEvent, openPaise: bigint): Decision {
  if (!e.orderId || e.orderId !== p.providerOrderId) return { action: "REVIEW", reason: "ORDER_MISMATCH" };
  if (e.kind === "OTHER") return { action: "IGNORE", reason: "UNHANDLED_EVENT" };
  if (e.kind === "REFUNDED") return { action: "REVIEW", reason: "REFUND_NEEDS_MANUAL_HANDLING" };
  if (e.kind === "FAILED") {
    if (p.status === "CAPTURED" || p.status === "REFUNDED" || p.status === "REVERSED") return { action: "IGNORE", reason: "ALREADY_FINAL" };
    if (p.status === "FAILED") return { action: "IGNORE", reason: "ALREADY_FAILED" };
    return { action: "FAIL", code: e.failureCode || "PAYMENT_FAILED", reason: e.failureReason ?? null };
  }
  if (e.currency !== "INR" || e.currency !== p.currency) return { action: "REVIEW", reason: "CURRENCY_MISMATCH" };
  if (e.amountPaise === null || e.amountPaise !== p.amountPaise) return { action: "REVIEW", reason: "AMOUNT_MISMATCH" };
  if (e.kind === "AUTHORIZED") {
    if (p.status === "PENDING" || p.status === "FAILED" || p.status === "EXPIRED") return { action: "AUTHORIZE" };
    return { action: "IGNORE", reason: p.status === "AUTHORIZED" ? "ALREADY_AUTHORIZED" : "ALREADY_FINAL" };
  }
  // CAPTURED
  if (p.status === "CAPTURED") return e.paymentId && p.providerPaymentId && e.paymentId !== p.providerPaymentId ? { action: "REVIEW", reason: "SECOND_CAPTURE_ON_ORDER" } : { action: "IGNORE", reason: "ALREADY_CAPTURED" };
  if (p.status === "REFUNDED" || p.status === "REVERSED" || p.status === "MANUALLY_RECORDED") return { action: "REVIEW", reason: "CAPTURE_AFTER_FINAL" };
  const open = openPaise < 0n ? 0n : openPaise;
  const applied = p.amountPaise < open ? p.amountPaise : open;
  return { action: "CAPTURE", appliedPaise: applied, unappliedPaise: p.amountPaise - applied };
}
