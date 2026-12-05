"use server";
import { revalidatePath } from "next/cache";
import { ZodError } from "zod";
import { getCurrentActor } from "@/server/auth/session";
import { ForbiddenError } from "@/server/security/permissions";
import { ForbiddenDbError, NotFoundDbError, RuleError } from "@/server/db/pg-errors";
import { SHARE_STATUS_TEXT, acceptShared, actOnCase, disputeShared, linkBuyerAndShare, previewBuyerLink, shareSalesInvoice } from "./sync.service";
import type { CaseAction } from "./dispute-rules";
import { recordPayment, reversePayment } from "@/server/payments/payment.service";
import { markRead } from "@/server/notifications/notification.service";

type Res = { ok: true; message?: string } | { ok: false; message: string };
async function who() {
  const s = await getCurrentActor();
  if (!s) throw new ForbiddenError("session");
  return { actor: s.actor, orgId: s.actor.membership?.orgId ?? null };
}
function fail(e: unknown): { ok: false; message: string } {
  if (e instanceof ForbiddenError || e instanceof ForbiddenDbError) return { ok: false, message: "You do not have permission to do that." };
  if (e instanceof NotFoundDbError) return { ok: false, message: "Not found." };
  if (e instanceof RuleError) return { ok: false, message: e.message };
  if (e instanceof ZodError) return { ok: false, message: "Some fields are missing or invalid." };
  console.error("sync action failed", (e as Error).name); // never log payloads
  return { ok: false, message: "Something went wrong. Please try again." };
}
const refresh = (id?: string) => { revalidatePath("/purchases"); revalidatePath("/sales"); revalidatePath("/"); if (id) revalidatePath(`/shared/${id}`); };

export async function acceptAction(sharedId: string, expectedHash: string): Promise<Res> {
  try {
    const { actor, orgId } = await who();
    const r = await acceptShared(actor, sharedId, expectedHash, orgId);
    refresh(sharedId);
    return { ok: true, message: r.idempotent ? "Already accepted." : "Accepted and recorded in your purchases." };
  } catch (e) { return fail(e); }
}
export async function disputeAction(sharedId: string, expectedHash: string, input: unknown): Promise<Res> {
  try {
    const { actor, orgId } = await who();
    await disputeShared(actor, sharedId, expectedHash, input, orgId);
    refresh(sharedId);
    return { ok: true, message: "Dispute opened. The seller has been notified." };
  } catch (e) { return fail(e); }
}
export async function caseAction(sharedId: string, caseId: string, action: CaseAction, payload: unknown): Promise<Res> {
  try {
    const { actor, orgId } = await who();
    const r = await actOnCase(actor, caseId, action, payload, orgId);
    refresh(sharedId);
    return { ok: true, message: `Done (${r.status.toLowerCase().replace("_", " ")}).` };
  } catch (e) { return fail(e); }
}
export async function shareAction(invoiceId: string): Promise<Res> {
  try {
    const { actor, orgId } = await who();
    if (!orgId) throw new ForbiddenError("sales:write");
    const r = await shareSalesInvoice(actor, orgId, invoiceId);
    refresh();
    return { ok: r.status === "SHARED" || r.status === "ALREADY_SHARED", message: SHARE_STATUS_TEXT[r.status] } as Res;
  } catch (e) { return fail(e); }
}
export async function linkAndShareAction(invoiceId: string, confirmedOrgId: string): Promise<Res> {
  try {
    const { actor, orgId } = await who();
    if (!orgId) throw new ForbiddenError("parties:write");
    const r = await linkBuyerAndShare(actor, orgId, invoiceId, confirmedOrgId);
    refresh();
    return { ok: r.status === "SHARED" || r.status === "ALREADY_SHARED", message: SHARE_STATUS_TEXT[r.status] } as Res;
  } catch (e) { return fail(e); }
}
export async function recordPaymentAction(input: unknown): Promise<Res> {
  try {
    const { actor, orgId } = await who();
    if (!orgId) throw new ForbiddenError("payments:write");
    await recordPayment(actor, orgId, input);
    revalidatePath("/payments"); refresh();
    return { ok: true, message: "Payment recorded." };
  } catch (e) { return fail(e); }
}
export async function reversePaymentAction(paymentId: string, reason: string): Promise<Res> {
  try {
    const { actor, orgId } = await who();
    if (!orgId) throw new ForbiddenError("payments:write");
    const r = await reversePayment(actor, orgId, paymentId, reason);
    revalidatePath("/payments"); refresh();
    return { ok: true, message: r.idempotent ? "Already reversed." : "Payment reversed." };
  } catch (e) { return fail(e); }
}
export async function markReadAction(id?: string): Promise<Res> {
  try {
    const { actor } = await who();
    await markRead(actor, id);
    revalidatePath("/notifications");
    return { ok: true };
  } catch (e) { return fail(e); }
}
export async function previewLinkAction(invoiceId: string): Promise<{ ok: true; match: { orgId: string; legalName: string; gstin: string; verificationState: string } | null; buyerName: string | null } | { ok: false; message: string }> {
  try {
    const { actor, orgId } = await who();
    if (!orgId) throw new ForbiddenError("parties:write");
    const r = await previewBuyerLink(actor, orgId, invoiceId);
    if (!r) return { ok: false, message: "Not found." };
    return { ok: true, match: r.match, buyerName: r.invoice.buyerName };
  } catch (e) { return fail(e); }
}
