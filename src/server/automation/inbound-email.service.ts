import "server-only";
import { withTenant } from "@/server/db/tenant";
import { systemCtx } from "@/server/auth/system";
import { resolveActor } from "@/server/auth/actor";
import { can } from "@/server/security/permissions";
import { ctxFor } from "@/server/services/business-profile.service";
import { recordAudit } from "@/server/services/audit.service";
import { uploadDocument } from "@/server/services/ocr-pipeline.service";
import { UploadError } from "@/server/files/validate";
import { notifySafely } from "@/server/notifications/notify";
import { getEnv } from "@/lib/env";
import { filterAttachments, MAX_ATTACHMENTS, tokenFrom, type InboundMail } from "./inbound-email";

export type Delivery = { orgId: string; userId: string; jobIds: string[]; duplicates: number; dropped: { name: string; reason: string }[] };

/**
 * Route an authenticated inbound email to the business whose private address it was sent to, and upload its bill
 * attachments with the intake user's own permissions (they must still be a member who can upload documents).
 * Unknown or disabled addresses are ignored silently, so the endpoint does not reveal which addresses exist.
 * Returns the OCR jobs to run; the caller runs them after responding.
 */
export async function deliverInboundEmail(mail: InboundMail): Promise<Delivery[]> {
  const env = getEnv();
  if (!env.INBOUND_EMAIL_DOMAIN) return [];
  const tokens = [...new Set(mail.recipients.map((r) => tokenFrom(r, env.INBOUND_EMAIL_DOMAIN!)).filter((t): t is string => !!t))].slice(0, 3);
  const out: Delivery[] = [];
  for (const token of tokens) {
    const [hit] = await withTenant(systemCtx(), (tx) => tx.$queryRaw<{ orgId: string; userId: string }[]>`SELECT "orgId", "userId" FROM inbox_lookup(${token})`);
    if (!hit) continue;
    const actor = await resolveActor(hit.userId, hit.orgId);
    if (!actor?.membership || actor.membership.orgId !== hit.orgId || !can(actor, "documents:write", { orgId: hit.orgId })) continue;
    const { kept, dropped } = filterAttachments(mail.attachments, env.INBOUND_EMAIL_MAX_ATTACHMENT_MB * 1024 * 1024);
    const jobIds: string[] = []; let duplicates = 0;
    for (const a of kept) {
      try {
        const r = await uploadDocument(actor, hit.orgId, { bytes: a.bytes, name: a.name, declaredMime: a.mime });
        if (r.duplicate) duplicates++; else jobIds.push(r.jobId);
      } catch (e) {
        dropped.push({ name: a.name, reason: e instanceof UploadError ? e.message : "could not be stored" });
      }
    }
    const senderDomain = mail.from?.split("@")[1] ?? null; // the sender's full address is not kept
    await withTenant(ctxFor(actor, hit.orgId), async (tx) => {
      await recordAudit(tx, { orgId: hit.orgId, actor, action: "document.received_by_email", entityType: "organization", entityId: hit.orgId, after: { senderDomain, attachments: mail.attachments.length, uploaded: jobIds.length, duplicates, dropped: dropped.length } });
      if (!jobIds.length) {
        await notifySafely(tx, {
          orgId: hit.orgId, userId: hit.userId, kind: "email.no_bill", entityType: "organization", entityId: hit.orgId, dedupKey: null,
          title: duplicates ? "An emailed bill was already uploaded" : "An email to your bills address had no usable bill",
          body: duplicates ? "The attached file matches one you already have, so nothing new was added."
            : `Send bills as PDF, JPEG or PNG attachments (up to ${env.INBOUND_EMAIL_MAX_ATTACHMENT_MB} MB each, ${MAX_ATTACHMENTS} per email).${dropped.length ? ` Skipped: ${dropped.slice(0, 3).map((d) => `${d.name} (${d.reason})`).join(", ")}.` : ""}`.slice(0, 480),
        });
      }
    });
    out.push({ orgId: hit.orgId, userId: hit.userId, jobIds, duplicates, dropped });
  }
  return out;
}
