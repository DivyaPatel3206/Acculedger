import "server-only";
import { z } from "zod";
import { getEnv } from "@/lib/env";
import { withTenant, type TenantContext } from "@/server/db/tenant";
import { NotFoundDbError, RuleError, mapDbError } from "@/server/db/pg-errors";
import { assertCan, ForbiddenError, type Actor } from "@/server/security/permissions";
import { ctxFor } from "@/server/services/business-profile.service";
import { getPaymentProvider } from "./providers";
import { mockProvider } from "./providers/mock";
import { ProviderError, type CheckoutConfig, type PaymentProvider } from "./providers/types";
import { handleWebhook } from "./webhook.service";

/**
 * Pay Now (buyer side). The buyer org's OWNER/ACCOUNTANT — or the consumer buyer — pays the seller's invoice through
 * hosted checkout. Server-side order creation only after create_payment_intent() checked the shared transaction,
 * acceptance, the seller invoice's outstanding balance and in-flight payments (no parallel overpayment).
 */
export const startCheckoutSchema = z.object({ sharedId: z.string().uuid(), amountPaise: z.number().int().positive(), method: z.enum(["UPI", "CARD", "NETBANKING"]) });
const ctxOf = (actor: Actor, orgId: string | null): TenantContext => (orgId ? ctxFor(actor, orgId) : { userId: actor.userId, mode: "none" });
function authorizePayer(actor: Actor, orgId: string | null) {
  if (orgId) { assertCan(actor, "payments:write", { orgId }); assertCan(actor, "payables:write", { orgId }); }
  else if (actor.persona === "CUSTOMER") assertCan(actor, "own_transactions:write", { ownerUserId: actor.userId });
  else throw new ForbiddenError("payments:write");
}
async function call<T>(p: Promise<T>) { try { return await p; } catch (e) { return mapDbError(e); } }

export type StartedCheckout = { paymentId: string; checkout: CheckoutConfig; invoiceNumber: string; expiresAt: string };
export async function startCheckout(actor: Actor, orgId: string | null, input: unknown, provider: PaymentProvider | null = getPaymentProvider()): Promise<StartedCheckout> {
  const i = startCheckoutSchema.parse(input);
  authorizePayer(actor, orgId);
  if (!provider) throw new RuleError("Online payments are not enabled for this installation.", "23514");
  const ctx = ctxOf(actor, orgId), ttl = getEnv().PAYMENT_ORDER_TTL_MINUTES;
  const intent = await withTenant(ctx, async (tx) => (await call(tx.$queryRaw<{ r: { paymentId: string; invoiceNumber: string; expiresAt: string } }[]>`
    SELECT create_payment_intent(${i.sharedId}::uuid, ${BigInt(i.amountPaise)}, ${i.method}, ${provider.id}, ${provider.mode}, ${ttl}::int) AS r`))[0].r);
  let order;
  try {
    order = await provider.createOrder({ amountPaise: BigInt(i.amountPaise), receipt: intent.paymentId.replaceAll("-", "").slice(0, 40), notes: { paymentId: intent.paymentId } });
  } catch (e) {
    const code = e instanceof ProviderError ? e.code : "PROVIDER_ERROR";
    await withTenant(ctx, (tx) => tx.$queryRaw`SELECT payment_intent_update(${intent.paymentId}::uuid, 'PROVIDER_FAILED', ${JSON.stringify({ code, reason: (e as Error).message.slice(0, 200) })}::jsonb)`);
    throw new RuleError(code === "TIMEOUT" ? "The payment provider did not respond in time. Nothing was charged; please try again." : "The payment provider could not start checkout. Nothing was charged; please try again.", "40001");
  }
  await withTenant(ctx, (tx) => call(tx.$queryRaw`SELECT payment_intent_update(${intent.paymentId}::uuid, 'ATTACH_ORDER', ${JSON.stringify({ orderId: order.orderId, amountPaise: Number(order.amountPaise), currency: order.currency })}::jsonb)`));
  return { paymentId: intent.paymentId, checkout: provider.checkoutConfig(order), invoiceNumber: intent.invoiceNumber, expiresAt: intent.expiresAt };
}

/** Records a verified Razorpay Checkout handler response. Shows "processing" only; the webhook settles the payment. */
export async function recordCheckoutCallback(actor: Actor, orgId: string | null, input: { paymentId: string; razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string }, provider: PaymentProvider | null = getPaymentProvider()) {
  authorizePayer(actor, orgId);
  if (!provider) throw new RuleError("Online payments are not enabled.", "23514");
  if (!provider.verifyCheckout({ orderId: input.razorpay_order_id, paymentId: input.razorpay_payment_id, signature: input.razorpay_signature }))
    throw new RuleError("The payment confirmation could not be verified. If you were charged, it will appear once the provider confirms it.", "22023");
  await withTenant(ctxOf(actor, orgId), (tx) => call(tx.$queryRaw`SELECT payment_intent_update(${input.paymentId}::uuid, 'CALLBACK_VERIFIED', ${JSON.stringify({ orderId: input.razorpay_order_id, paymentId: input.razorpay_payment_id })}::jsonb)`));
  return { status: "AWAITING_PROVIDER_CONFIRMATION" as const };
}

/** Development only: simulate the provider's webhook for a mock order through the real webhook path. */
export async function simulateMockPayment(actor: Actor, orgId: string | null, paymentId: string, outcome: "captured" | "failed" | "authorized") {
  authorizePayer(actor, orgId);
  const e = getEnv();
  if (e.PAYMENT_PROVIDER !== "mock" || e.NODE_ENV === "production") throw new ForbiddenError("payments:simulate");
  const p = await withTenant(ctxOf(actor, orgId), (tx) => tx.payment.findFirst({ where: { id: paymentId, createdBy: actor.userId }, select: { providerOrderId: true, amountPaise: true, provider: true } }));
  if (!p?.providerOrderId || p.provider !== "mock") throw new NotFoundDbError("not found");
  const mock = mockProvider({ webhookSecret: e.MOCK_PAYMENT_WEBHOOK_SECRET, production: false });
  const { raw, headers } = mock.simulateEvent(p.providerOrderId, p.amountPaise, outcome);
  return handleWebhook("mock", raw, headers, mock);
}

/** Payments the caller initiated for a shared invoice (payer view: status only, never the seller's other data). */
export async function payerPayments(actor: Actor, orgId: string | null, sharedId: string) {
  return withTenant(ctxOf(actor, orgId), (tx) =>
    tx.payment.findMany({
      where: { sharedTransactionId: sharedId, ...(orgId ? { payerOrgId: orgId } : { payerUserId: actor.userId }) },
      orderBy: { createdAt: "desc" }, take: 20,
      select: { id: true, amountPaise: true, method: true, status: true, checkoutMode: true, failureCode: true, failureReason: true, createdAt: true, settledAt: true, expiresAt: true, callbackVerifiedAt: true, provider: true },
    }));
}

/**
 * Balance the buyer sees on a shared invoice. Org buyer: its own purchase invoice (mirrors the seller's payments).
 * Consumer: invoice total − credit notes − payments they made that the provider confirmed.
 */
export async function buyerBalance(actor: Actor, orgId: string | null, sharedId: string) {
  return withTenant(ctxOf(actor, orgId), async (tx) => {
    const st = await tx.sharedTransaction.findUnique({ where: { id: sharedId }, select: { status: true, buyerTransactionId: true, snapshot: true, creditTaxablePaise: true, creditCgstPaise: true, creditSgstPaise: true, creditIgstPaise: true } });
    if (!st) return null;
    const snap = st.snapshot as { totalPaise: number; dueDate: string | null };
    if (orgId) {
      const t = st.buyerTransactionId ? await tx.transaction.findFirst({ where: { id: st.buyerTransactionId, orgId }, select: { invoice: { select: { totalPaise: true, paidPaise: true, creditedPaise: true, dueDate: true, status: true } } } }) : null;
      const i = t?.invoice;
      if (!i) return { status: st.status, outstandingPaise: null, dueDate: snap.dueDate };
      return { status: st.status, outstandingPaise: i.totalPaise - i.paidPaise - i.creditedPaise, dueDate: i.dueDate?.toISOString().slice(0, 10) ?? null };
    }
    const paid = await tx.payment.aggregate({ where: { sharedTransactionId: sharedId, payerUserId: actor.userId, status: "CAPTURED" }, _sum: { amountPaise: true } });
    const credits = st.creditTaxablePaise + st.creditCgstPaise + st.creditSgstPaise + st.creditIgstPaise;
    return { status: st.status, outstandingPaise: BigInt(snap.totalPaise) - credits - (paid._sum.amountPaise ?? 0n), dueDate: snap.dueDate };
  });
}
