"use server";
import { revalidatePath } from "next/cache";
import { z, ZodError } from "zod";
import { getCurrentActor } from "@/server/auth/session";
import { assertCan, ForbiddenError } from "@/server/security/permissions";
import { NotFoundDbError, RuleError } from "@/server/db/pg-errors";
import { withTenant } from "@/server/db/tenant";
import { ctxFor } from "@/server/services/business-profile.service";
import { recordAudit } from "@/server/services/audit.service";
import { applyRememberedHsn, confirmHsn, rejectHsn, searchHsn, suggestHsn } from "./hsn.service";
import { checkGstin, type Subject } from "@/server/gstin/gstin.service";

type Fail = { ok: false; message: string };
async function org() {
  const s = await getCurrentActor();
  const orgId = s?.actor.membership?.orgId;
  if (!s || !orgId) throw new ForbiddenError("org");
  return { actor: s.actor, orgId };
}
function fail(e: unknown): Fail {
  if (e instanceof ForbiddenError) return { ok: false, message: "You do not have permission to do that." };
  if (e instanceof NotFoundDbError) return { ok: false, message: "Not found." };
  if (e instanceof RuleError) return { ok: false, message: e.message };
  if (e instanceof ZodError) return { ok: false, message: "Some fields are missing or invalid." };
  console.error("hsn/gstin action failed", (e as Error).name);
  return { ok: false, message: "Something went wrong. Please try again." };
}
type Cand = { id: string; code: string; description: string; kind: string; score: number; path?: { code: string; description: string }[] };
const slim = (c: { id: string; code: string; description: string; kind: string; score: number; path?: { code: string; description: string }[] }[]): Cand[] => c.map(({ id, code, description, kind, score, path }) => ({ id, code, description, kind, score, path: path ?? [] }));

export async function suggestHsnAction(description: string, productId?: string) {
  try {
    const { actor, orgId } = await org();
    const r = await suggestHsn(actor, orgId, { description, productId: productId ?? null });
    return { ok: true as const, suggestionId: r.suggestionId, candidates: slim(r.candidates), suggestedId: r.suggestedId, confidence: r.confidence, uncertain: r.uncertain, reasons: r.reasons, rationale: r.rationale, source: r.source, master: r.master ? { versionLabel: r.master.versionLabel, isSample: r.master.isSample, source: r.master.source } : null };
  } catch (e) { return fail(e); }
}
export async function searchHsnAction(q: string) {
  try { const { actor, orgId } = await org(); const r = await searchHsn(actor, orgId, q); return { ok: true as const, candidates: slim(r.candidates) }; } catch (e) { return fail(e); }
}
export async function confirmHsnAction(suggestionId: string, codeId: string) {
  try { const { actor, orgId } = await org(); const r = await confirmHsn(actor, orgId, suggestionId, codeId); revalidatePath("/products"); return { ok: true as const, code: r.code, gstRateBp: r.gstRateBp }; } catch (e) { return fail(e); }
}
export async function applyRememberedHsnAction() {
  try { const { actor, orgId } = await org(); const r = await applyRememberedHsn(actor, orgId); revalidatePath("/products"); return { ok: true as const, message: `${r.applied} product${r.applied === 1 ? "" : "s"} given the code decided before.` }; } catch (e) { return fail(e); }
}
export async function rejectHsnAction(suggestionId: string) {
  try { const { actor, orgId } = await org(); await rejectHsn(actor, orgId, suggestionId); return { ok: true as const }; } catch (e) { return fail(e); }
}
export async function checkGstinAction(gstin: string, subject: Subject, force = false) {
  try {
    const { actor, orgId } = await org();
    const r = await checkGstin(actor, orgId, gstin, { subject, force });
    revalidatePath("/parties"); revalidatePath("/admin");
    return { ok: true as const, label: r.label, outcome: r.outcome, isMock: r.isMock, cached: r.cached };
  } catch (e) { return fail(e); }
}
const custSchema = z.object({ customerId: z.string().uuid(), reminderEmail: z.string().trim().email().max(200).or(z.literal("")), remindersOptOut: z.boolean(), whatsappOptIn: z.boolean().optional(), whatsappOptInSource: z.string().trim().min(3).max(200).optional() });
/** Seller sets where reminders go for an off-platform customer, or records the customer's opt-out. */
export async function updateCustomerRemindersAction(input: unknown) {
  try {
    const { actor, orgId } = await org();
    const c = custSchema.parse(input);
    assertCan(actor, "parties:write", { orgId });
    await withTenant(ctxFor(actor, orgId), async (tx) => {
      const cur = await tx.customer.findFirst({ where: { id: c.customerId, orgId }, select: { whatsappOptInAt: true } });
      if (!cur) throw new NotFoundDbError("customer not found");
      // WhatsApp opt-in is a record of the customer's agreement: the seller says how it was given (e.g. "signed order form 12 Nov").
      if (c.whatsappOptIn && !cur.whatsappOptInAt && !c.whatsappOptInSource) throw new RuleError("Say how the customer agreed to WhatsApp messages.", "22023");
      const wa = c.whatsappOptIn === undefined ? {} : c.whatsappOptIn
        ? (cur.whatsappOptInAt ? {} : { whatsappOptInAt: new Date(), whatsappOptInSource: c.whatsappOptInSource!, whatsappOptInBy: actor.userId })
        : { whatsappOptInAt: null, whatsappOptInSource: null, whatsappOptInBy: null };
      await tx.customer.updateMany({ where: { id: c.customerId, orgId }, data: { reminderEmail: c.reminderEmail || null, remindersOptOut: c.remindersOptOut, ...wa } });
      await recordAudit(tx, { orgId, actor, action: "customer.reminder_preferences", entityType: "customer", entityId: c.customerId, after: { optOut: c.remindersOptOut, emailSet: !!c.reminderEmail, whatsappOptIn: c.whatsappOptIn ?? null } });
    });
    revalidatePath("/parties");
    return { ok: true as const, message: "Saved." };
  } catch (e) { return fail(e); }
}
