"use server";
import { after } from "next/server";
import { revalidatePath } from "next/cache";
import { getCurrentActor } from "@/server/auth/session";
import { ForbiddenError } from "@/server/security/permissions";
import { UploadError } from "@/server/files/validate";
import { retryJob, runOcrJob, uploadDocument } from "@/server/services/ocr-pipeline.service";
import { ConfirmBlockedError, ConflictError, confirmInvoice, saveReview } from "@/server/services/invoice-review.service";
import { RelationshipError, type CounterpartyType } from "@/server/services/relationship";
import { SHARE_STATUS_TEXT, afterShare } from "@/server/sync/sync.service";
import type { Issue } from "@/server/extraction/types";
import { parseDevicePages } from "@/lib/ocr/device-pages";

async function ctx() {
  const s = await getCurrentActor();
  const orgId = s?.actor.membership?.orgId;
  if (!s || !orgId) throw new ForbiddenError("session");
  return { actor: s.actor, orgId };
}
const fail = (e: unknown): { ok: false; message: string; issues?: Issue[] } => {
  if (e instanceof ForbiddenError) return { ok: false, message: "You do not have permission to do that." };
  if (e instanceof UploadError || e instanceof ConflictError || e instanceof RelationshipError) return { ok: false, message: e.message };
  if (e instanceof ConfirmBlockedError) return { ok: false, message: e.message, issues: e.issues };
  console.error("document action failed", (e as Error).name); // no payloads in logs
  return { ok: false, message: "Something went wrong. Please try again." };
};

export async function uploadAction(_: unknown, fd: FormData) {
  try {
    const { actor, orgId } = await ctx();
    const f = fd.get("file");
    if (!(f instanceof File) || f.size === 0) return { ok: false as const, message: "Choose a file first." };
    const r = await uploadDocument(actor, orgId, { bytes: Buffer.from(await f.arrayBuffer()), name: f.name, declaredMime: f.type });
    // Text the browser already read (free hosting). Malformed or missing → null, and the server reads the bill instead.
    const device = parseDevicePages(fd.get("devicePages"));
    if (!r.duplicate) after(() => runOcrJob(r.jobId, orgId, actor.userId, undefined, device).then(() => undefined, (e) => console.error("ocr job crashed", (e as Error).name)));
    revalidatePath("/ocr-upload");
    return { ok: true as const, documentId: r.documentId, message: r.duplicate ? "This exact file was uploaded before; showing the existing one." : "Uploaded. Processing started." };
  } catch (e) { return fail(e); }
}
export async function retryAction(jobId: string) {
  try {
    const { actor, orgId } = await ctx();
    after(() => retryJob(actor, orgId, jobId).then(() => undefined, () => undefined));
    revalidatePath("/ocr-upload");
    return { ok: true as const };
  } catch (e) { return fail(e); }
}
export async function saveReviewAction(resultId: string, version: number, reviewed: unknown) {
  try {
    const { actor, orgId } = await ctx();
    const r = await saveReview(actor, orgId, resultId, reviewed, version);
    return { ok: true as const, ...r };
  } catch (e) { return fail(e); }
}
export async function confirmAction(resultId: string, input: { kind: "SALES" | "PURCHASE"; counterpartyType: CounterpartyType; acknowledgeWarnings: boolean; expectedVersion: number }) {
  try {
    const { actor, orgId } = await ctx();
    const r = await confirmInvoice(actor, orgId, resultId, input);
    if (r.sync) { const sync = r.sync; after(() => afterShare(sync)); }
    revalidatePath("/ocr-upload");
    // Recipient addresses never go to the browser.
    return {
      ok: true as const, invoiceId: r.invoiceId, transactionId: r.transactionId, txnNumber: r.txnNumber, idempotent: r.idempotent,
      syncStatus: r.sync?.status ?? null, syncMessage: r.sync ? SHARE_STATUS_TEXT[r.sync.status] : null,
      taxReviewRequired: r.tax?.reviewRequired ?? false, taxRuleVersion: r.tax?.ruleVersion ?? null,
    };
  } catch (e) { return fail(e); }
}
