"use server";
import { revalidatePath } from "next/cache";
import { ZodError } from "zod";
import { getCurrentActor } from "@/server/auth/session";
import { ForbiddenError } from "@/server/security/permissions";
import { ForbiddenDbError, NotFoundDbError, RuleError } from "@/server/db/pg-errors";
import { recordCheckoutCallback, simulateMockPayment, startCheckout } from "./checkout.service";
import { recordCash, recordCheque, updateChequeStatus } from "./offline.service";
import { acknowledgeAlert, recheckPayment, resolvePayment, retryInboxEvent } from "./finance.service";
import { recordPayment } from "./payment.service";
import { updateReminderSettings } from "@/server/reminders/reminder.service";
import { setReminderEmails } from "@/server/notifications/notification.service";
import type { CheckoutConfig } from "./providers/types";

type Fail = { ok: false; message: string };
async function who() {
  const s = await getCurrentActor();
  if (!s) throw new ForbiddenError("session");
  return { actor: s.actor, orgId: s.actor.membership?.orgId ?? null };
}
async function org() { const w = await who(); if (!w.orgId) throw new ForbiddenError("org"); return w as { actor: typeof w.actor; orgId: string }; }
function fail(e: unknown): Fail {
  if (e instanceof ForbiddenError || e instanceof ForbiddenDbError) return { ok: false, message: "You do not have permission to do that." };
  if (e instanceof NotFoundDbError) return { ok: false, message: "Not found." };
  if (e instanceof RuleError) return { ok: false, message: e.message };
  if (e instanceof ZodError) return { ok: false, message: e.issues[0]?.message && !/^Invalid|Expected/.test(e.issues[0].message) ? e.issues[0].message : "Some fields are missing or invalid." };
  console.error("payment action failed", (e as Error).name);
  return { ok: false, message: "Something went wrong. Please try again." };
}
const refresh = () => { for (const p of ["/payments", "/payments/reconciliation", "/purchases", "/sales", "/"]) revalidatePath(p); };

export async function startCheckoutAction(input: { sharedId: string; amountPaise: number; method: "UPI" | "CARD" | "NETBANKING" }): Promise<{ ok: true; paymentId: string; checkout: CheckoutConfig; invoiceNumber: string } | Fail> {
  try {
    const { actor, orgId } = await who();
    const r = await startCheckout(actor, orgId, input);
    revalidatePath(`/shared/${input.sharedId}`);
    return { ok: true, paymentId: r.paymentId, checkout: r.checkout, invoiceNumber: r.invoiceNumber };
  } catch (e) { return fail(e); }
}
export async function checkoutCallbackAction(input: { paymentId: string; razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string }) {
  try {
    const { actor, orgId } = await who();
    await recordCheckoutCallback(actor, orgId, input);
    return { ok: true as const, message: "Payment submitted. It will show as paid once the provider confirms it (usually within a minute)." };
  } catch (e) { return fail(e); }
}
export async function simulatePaymentAction(paymentId: string, outcome: "captured" | "failed", sharedId: string) {
  try {
    const { actor, orgId } = await who();
    const r = await simulateMockPayment(actor, orgId, paymentId, outcome);
    revalidatePath(`/shared/${sharedId}`); refresh();
    return r.status === 200 ? { ok: true as const, message: `Simulated ${outcome} event delivered to the webhook.` } : { ok: false as const, message: `Webhook rejected the simulated event (${r.status}).` };
  } catch (e) { return fail(e); }
}
export async function recordCashAction(input: unknown) {
  try { const { actor, orgId } = await org(); await recordCash(actor, orgId, input); refresh(); return { ok: true as const, message: "Cash recorded." }; } catch (e) { return fail(e); }
}
export async function recordTransferAction(input: unknown) {
  try { const { actor, orgId } = await org(); await recordPayment(actor, orgId, input); refresh(); return { ok: true as const, message: "Transfer recorded." }; } catch (e) { return fail(e); }
}
export async function recordChequeAction(input: unknown) {
  try { const { actor, orgId } = await org(); await recordCheque(actor, orgId, input); refresh(); return { ok: true as const, message: "Cheque recorded as pending. It is not counted as paid until cleared." }; } catch (e) { return fail(e); }
}
export async function updateChequeAction(chequeId: string, input: unknown) {
  try { const { actor, orgId } = await org(); const r = await updateChequeStatus(actor, orgId, chequeId, input); refresh(); return { ok: true as const, message: `Cheque marked ${r.status.toLowerCase()}.` }; } catch (e) { return fail(e); }
}
export async function resolvePaymentAction(paymentId: string, note: string) {
  try { const { actor, orgId } = await org(); await resolvePayment(actor, orgId, paymentId, note); refresh(); return { ok: true as const, message: "Marked resolved." }; } catch (e) { return fail(e); }
}
export async function recheckPaymentAction(paymentId: string) {
  try { const { actor, orgId } = await org(); const r = await recheckPayment(actor, orgId, paymentId); refresh(); return { ok: true as const, message: `Provider says: ${r.toLowerCase()}.` }; } catch (e) { return fail(e); }
}
export async function retryEventAction(eventId: string) {
  try { const { actor, orgId } = await org(); const r = await retryInboxEvent(actor, orgId, eventId); refresh(); return { ok: true as const, message: `Event ${r.toLowerCase()}.` }; } catch (e) { return fail(e); }
}
export async function acknowledgeAlertAction(alertId: string) {
  try { const { actor, orgId } = await org(); await acknowledgeAlert(actor, orgId, alertId); refresh(); return { ok: true as const, message: "Acknowledged." }; } catch (e) { return fail(e); }
}
export async function saveReminderSettingsAction(input: unknown) {
  try { const { actor, orgId } = await org(); await updateReminderSettings(actor, orgId, input); revalidatePath("/payments/reminders"); return { ok: true as const, message: "Reminder settings saved." }; } catch (e) { return fail(e); }
}
export async function setReminderEmailsAction(on: boolean) {
  try { const { actor } = await who(); await setReminderEmails(actor, on); revalidatePath("/notifications"); return { ok: true as const, message: on ? "Reminder emails on." : "Reminder emails off." }; } catch (e) { return fail(e); }
}
