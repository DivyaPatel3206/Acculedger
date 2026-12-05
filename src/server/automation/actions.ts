"use server";
import { revalidatePath } from "next/cache";
import { ZodError } from "zod";
import { getCurrentActor } from "@/server/auth/session";
import { ForbiddenError } from "@/server/security/permissions";
import { ForbiddenDbError, NotFoundDbError, RuleError } from "@/server/db/pg-errors";
import { updateAutomationSettings } from "./automation.service";
import { acceptMatch, candidatesFor, ignoreLine, importStatement, unlinkReconciled } from "./bank-statement.service";
import { connectBank, disconnectBank, syncNow } from "./bank-connection.service";

type Res = { ok: boolean; message?: string };
async function org() {
  const s = await getCurrentActor();
  const orgId = s?.actor.membership?.orgId;
  if (!s || !orgId) throw new ForbiddenError("org");
  return { actor: s.actor, orgId };
}
function fail(e: unknown): Res {
  if (e instanceof ForbiddenError || e instanceof ForbiddenDbError) return { ok: false, message: "You do not have permission to do that." };
  if (e instanceof NotFoundDbError) return { ok: false, message: "Not found." };
  if (e instanceof RuleError) return { ok: false, message: e.message };
  if (e instanceof ZodError) return { ok: false, message: "Some fields are missing or invalid." };
  if (e instanceof Error && /column headings|more than \d+ transactions/.test(e.message)) return { ok: false, message: e.message };
  console.error("automation action failed", (e as Error).name);
  return { ok: false, message: "Something went wrong. Please try again." };
}
const refresh = () => { for (const p of ["/payments", "/payments/bank-statement", "/sales", "/purchases", "/", "/admin"]) revalidatePath(p); };

export async function saveAutomationSettingsAction(input: unknown): Promise<Res> {
  try { const { actor, orgId } = await org(); await updateAutomationSettings(actor, orgId, input); revalidatePath("/admin"); return { ok: true, message: "Automation settings saved." }; } catch (e) { return fail(e); }
}

export async function importStatementAction(form: FormData): Promise<Res> {
  try {
    const { actor, orgId } = await org();
    const f = form.get("file");
    if (!(f instanceof File) || f.size === 0) return { ok: false, message: "Choose a CSV file." };
    if (!/\.csv$/i.test(f.name) && f.type !== "text/csv") return { ok: false, message: "Upload the CSV download from your bank (PDF and Excel statements are not read yet)." };
    const r = await importStatement(actor, orgId, { fileName: f.name, text: await f.text(), accountLabel: String(form.get("accountLabel") ?? "") || null });
    refresh();
    if (r.duplicate) return { ok: true, message: "This file was imported before; nothing new was added." };
    return { ok: true, message: `${r.lines} transactions imported: ${r.reconciled} matched your books automatically, ${r.suggested} with a suggested invoice.${r.skipped.length ? ` ${r.skipped.length} rows skipped (opening/closing balances or unreadable rows).` : ""}` };
  } catch (e) { return fail(e); }
}

/** Connect a bank account through the Account Aggregator (Owner). Returns the AA approval page, if any. */
export async function connectBankAction(input: { mobile: string; accountLabel?: string }): Promise<Res & { approvalUrl?: string | null }> {
  try {
    const { actor, orgId } = await org();
    const r = await connectBank(actor, orgId, input);
    refresh();
    return r.approvalUrl
      ? { ok: true, message: "Approve the request in your Account Aggregator to finish connecting.", approvalUrl: r.approvalUrl }
      : { ok: true, message: "Connected (mock bank, sample data only).", approvalUrl: null };
  } catch (e) { return fail(e); }
}
export async function syncBankAction(connectionId: string): Promise<Res> {
  try {
    const { actor, orgId } = await org();
    const r = await syncNow(actor, orgId, connectionId);
    refresh();
    const text: Record<string, string> = { PENDING: "Waiting for you to approve the request in your Account Aggregator.", WAITING_FOR_BANK: "Asked the bank for new entries; they will appear on the next sync.", ERROR: "The sync did not complete; see the note on the connection.", REJECTED: "The request was rejected in the Account Aggregator.", EXPIRED: "The consent has expired. Connect again." };
    return { ok: r.status !== "ERROR", message: text[r.status] ?? `${r.imported} new entr${r.imported === 1 ? "y" : "ies"}, ${r.reconciled} matched your books automatically.` };
  } catch (e) { return fail(e); }
}
export async function disconnectBankAction(connectionId: string): Promise<Res> {
  try { const { actor, orgId } = await org(); await disconnectBank(actor, orgId, connectionId); refresh(); return { ok: true, message: "Disconnected here. Also revoke the consent in your Account Aggregator app." }; } catch (e) { return fail(e); }
}
export async function unlinkReconciledAction(lineId: string): Promise<Res> {
  try { const { actor, orgId } = await org(); await unlinkReconciled(actor, orgId, lineId); refresh(); return { ok: true, message: "Match undone; the entry is back in the list to check." }; } catch (e) { return fail(e); }
}

export async function acceptMatchAction(lineId: string, invoiceId?: string): Promise<Res> {
  try { const { actor, orgId } = await org(); const r = await acceptMatch(actor, orgId, lineId, invoiceId); refresh(); return { ok: true, message: r.idempotent ? "Already matched." : "Payment recorded against the invoice." }; } catch (e) { return fail(e); }
}
export async function ignoreLineAction(lineId: string): Promise<Res> {
  try { const { actor, orgId } = await org(); await ignoreLine(actor, orgId, lineId); refresh(); return { ok: true, message: "Marked as not an invoice payment." }; } catch (e) { return fail(e); }
}
export async function candidatesAction(lineId: string) {
  try { const { actor, orgId } = await org(); return { ok: true as const, items: await candidatesFor(actor, orgId, lineId) }; } catch (e) { return { ...fail(e), items: [] }; }
}

/** Development only: send this month's draft to the mock GSP. Saves nothing on the GST portal and files nothing. */
export async function uploadDraftToGspAction(period: string, returnType: "GSTR1" | "GSTR3B"): Promise<Res> {
  try {
    const { actor, orgId } = await org();
    const { getEnv } = await import("@/lib/env");
    const { gspProvider } = await import("@/server/tax/gsp");
    const { gstReturnDraft } = await import("@/server/tax/gst-return.service");
    const { assertCan } = await import("@/server/security/permissions");
    assertCan(actor, "gst:write", { orgId });
    const gsp = gspProvider(getEnv());
    if (!gsp) return { ok: false, message: "No GSP is connected. Use the draft to file on the GST portal yourself." };
    const d = await gstReturnDraft(actor, orgId, period);
    if (!d.business.gstin) return { ok: false, message: "Add your GSTIN in the business profile first." };
    const r = await gsp.saveDraft({ gstin: d.business.gstin, period, returnType, payload: returnType === "GSTR1" ? d.gstr1 : d.gstr3b });
    if (!r.ok) return { ok: false, message: `The GSP refused the draft (${r.error}).` };
    const { withTenant } = await import("@/server/db/tenant");
    const { ctxFor } = await import("@/server/services/business-profile.service");
    const { recordAudit } = await import("@/server/services/audit.service");
    await withTenant(ctxFor(actor, orgId), (tx) => recordAudit(tx, { orgId, actor, action: "gst.draft_uploaded", entityType: "organization", entityId: orgId, after: { period, returnType, provider: gsp.name, mock: gsp.isMock, reference: r.reference } }));
    return { ok: true, message: `${r.message} Reference ${r.reference}. The return is not filed.` };
  } catch (e) { return fail(e); }
}
