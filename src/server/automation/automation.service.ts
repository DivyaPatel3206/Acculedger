import "server-only";
import { isDeviceEngine } from "@/lib/ocr/device-pages";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { withTenant } from "@/server/db/tenant";
import { assertCan, can, type Actor } from "@/server/security/permissions";
import { ctxFor } from "@/server/services/business-profile.service";
import { recordAudit } from "@/server/services/audit.service";
import { resolveActor } from "@/server/auth/actor";
import { confirmInvoice } from "@/server/services/invoice-review.service";
import { duplicateIssues } from "@/server/services/ocr-pipeline.service";
import { identityIssues, type OrgType, type Rel } from "@/server/services/relationship";
import { reviewedSchema, toReviewed, validateInvoice, type Reviewed } from "@/server/extraction/reviewed";
import type { InvoiceFields } from "@/server/extraction/types";
import { notifySafely } from "@/server/notifications/notify";
import { getEnv } from "@/lib/env";
import { decide, kindFor, type AutoConfirmSettings } from "./auto-confirm";

// ───────────── settings ─────────────
const DEFAULTS = { autoConfirmEnabled: false, autoConfirmMaxPaise: 10_000_000n, autoConfirmMinConfidence: 0.85, inboxEnabled: false, inboxToken: null as string | null, inboxUserId: null as string | null, autoAcceptShared: false, autoAcceptMaxPaise: 5_000_000n, autoAcceptMinHistory: 3, autoAcceptUserId: null as string | null };

export async function getAutomationSettings(actor: Actor, orgId: string) {
  assertCan(actor, "documents:read", { orgId });
  const row = await withTenant(ctxFor(actor, orgId), (tx) => tx.automationSetting.findUnique({ where: { orgId } }));
  const s = row ? { ...row, autoConfirmMinConfidence: Number(row.autoConfirmMinConfidence) } : { ...DEFAULTS, updatedAt: null as Date | null };
  const { inboxToken, inboxUserId: _u, autoAcceptUserId: _a, ...rest } = s;
  // The inbox address works like a password for sending bills in: only the Owner sees it.
  return { ...rest, inboxAddress: inboxToken && can(actor, "business_profile:write", { orgId }) ? inboxAddress(inboxToken) : null };
}

/** bills+<token>@<INBOUND_EMAIL_DOMAIN>, or null when no inbound domain is configured. */
export function inboxAddress(token: string) {
  const domain = getEnv().INBOUND_EMAIL_DOMAIN;
  return domain ? `bills+${token}@${domain}` : null;
}

const settingsSchema = z.object({
  autoConfirmEnabled: z.boolean(),
  autoConfirmMaxRupees: z.number().int().min(0).max(1_000_000_000),
  autoConfirmMinConfidencePct: z.number().int().min(50).max(100),
  inboxEnabled: z.boolean(),
  autoAcceptShared: z.boolean().default(false),
  autoAcceptMaxRupees: z.number().int().min(0).max(1_000_000_000).default(50_000),
  autoAcceptMinHistory: z.number().int().min(1).max(100).default(3),
  regenerateInbox: z.boolean().optional(),
});

/** Owner-only (business_profile:write). Turning the inbox on creates its secret address and ties it to this owner. */
export async function updateAutomationSettings(actor: Actor, orgId: string, input: unknown) {
  assertCan(actor, "business_profile:write", { orgId });
  const v = settingsSchema.parse(input);
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const before = await tx.automationSetting.findUnique({ where: { orgId } });
    const token = v.regenerateInbox || (v.inboxEnabled && !before?.inboxToken) ? randomBytes(15).toString("hex") : (before?.inboxToken ?? null);
    const data = {
      autoConfirmEnabled: v.autoConfirmEnabled, autoConfirmMaxPaise: BigInt(v.autoConfirmMaxRupees) * 100n, autoConfirmMinConfidence: v.autoConfirmMinConfidencePct / 100,
      inboxEnabled: v.inboxEnabled, inboxToken: token, inboxUserId: v.inboxEnabled ? (before?.inboxUserId ?? actor.userId) : (before?.inboxUserId ?? null),
      autoAcceptShared: v.autoAcceptShared, autoAcceptMaxPaise: BigInt(v.autoAcceptMaxRupees) * 100n, autoAcceptMinHistory: v.autoAcceptMinHistory,
      autoAcceptUserId: v.autoAcceptShared ? actor.userId : (before?.autoAcceptUserId ?? null), // the Owner who switches it on stands behind each acceptance
      updatedBy: actor.userId, updatedAt: new Date(),
    };
    await tx.automationSetting.upsert({ where: { orgId }, create: { orgId, ...data }, update: data });
    await recordAudit(tx, {
      orgId, actor, action: "automation.settings_changed", entityType: "organization", entityId: orgId,
      before: before ? { autoConfirmEnabled: before.autoConfirmEnabled, maxPaise: before.autoConfirmMaxPaise.toString(), minConfidence: Number(before.autoConfirmMinConfidence), inboxEnabled: before.inboxEnabled } : null,
      after: { autoConfirmEnabled: data.autoConfirmEnabled, maxPaise: data.autoConfirmMaxPaise.toString(), minConfidence: data.autoConfirmMinConfidence, inboxEnabled: data.inboxEnabled, inboxRegenerated: !!v.regenerateInbox, autoAcceptShared: data.autoAcceptShared, autoAcceptMaxPaise: data.autoAcceptMaxPaise.toString(), autoAcceptMinHistory: data.autoAcceptMinHistory }, // the token itself is not logged
    });
    return { ok: true };
  });
}

// ───────────── auto-confirm ─────────────
export type AutoConfirmOutcome = { confirmed: boolean; reasons: string[]; invoiceId?: string };

/**
 * Called after a bill has been read. Applies the business's rules (auto-confirm.ts) with the uploader's own
 * permissions; if any rule fails, nothing happens and the reasons are returned for the "ready to check" alert.
 * Never throws: an automation problem must not hide the bill from the review queue.
 */
export async function tryAutoConfirm(orgId: string, userId: string, resultId: string): Promise<AutoConfirmOutcome> {
  try {
    const actor = await resolveActor(userId, orgId);
    if (!actor?.membership || actor.membership.orgId !== orgId) return { confirmed: false, reasons: [] };
    const ctx = ctxFor(actor, orgId);
    const prep = await withTenant(ctx, async (tx) => {
      const s = await tx.automationSetting.findUnique({ where: { orgId } });
      if (!s?.autoConfirmEnabled) return null;
      const r = await tx.ocrResult.findFirst({ where: { id: resultId, orgId }, select: { id: true, version: true, state: true, fields: true, reviewed: true, confidence: true, engine: true } });
      if (!r || r.state === "CONFIRMED" || r.state === "REJECTED") return null;
      const reviewed = reviewedSchema.parse((r.reviewed as Reviewed | null) ?? toReviewed(r.fields as unknown as InvoiceFields));
      const profile = await tx.businessProfile.findUnique({ where: { orgId }, select: { gstin: true } });
      const kind = kindFor(profile?.gstin, reviewed);
      const issues = [...validateInvoice(reviewed), ...(kind ? identityIssues(kind, profile?.gstin, reviewed) : []), ...(await duplicateIssues(tx, orgId, reviewed, r.id))];
      const other = kind === "SALES" ? reviewed.buyerGstin : kind === "PURCHASE" ? reviewed.sellerGstin : null;
      const prior = other && kind
        ? await tx.transaction.findFirst({
            where: { orgId, relationship: { not: null }, invoice: { kind, status: { in: ["ISSUED", "PARTIALLY_PAID", "PAID"] }, ...(kind === "SALES" ? { buyerGstin: other } : { sellerGstin: other }) } },
            orderBy: { createdAt: "desc" }, select: { relationship: true },
          })
        : null;
      const settings: AutoConfirmSettings = { enabled: s.autoConfirmEnabled, maxTotalPaise: s.autoConfirmMaxPaise, minConfidence: Number(s.autoConfirmMinConfidence) };
      return { settings, reviewed, issues, version: r.version, confidence: r.confidence == null ? null : Number(r.confidence), ownGstin: profile?.gstin ?? null, prior: prior?.relationship ? { relationship: prior.relationship as Rel } : null, readOnDevice: isDeviceEngine(r.engine) };
    });
    if (!prep) return { confirmed: false, reasons: [] };
    const d = decide({ settings: prep.settings, ownGstin: prep.ownGstin, orgType: actor.membership.orgType as OrgType, reviewed: prep.reviewed, issues: prep.issues, confidence: prep.confidence, prior: prep.prior, readOnDevice: prep.readOnDevice });
    if (!d.confirm) return { confirmed: false, reasons: d.reasons };
    // acknowledgeWarnings: false → confirmInvoice refuses on any warning or error found at confirmation time too.
    const c = await confirmInvoice(actor, orgId, resultId, { kind: d.kind, counterpartyType: d.counterpartyType, acknowledgeWarnings: false, expectedVersion: prep.version });
    await withTenant(ctx, async (tx) => {
      await recordAudit(tx, { orgId, actor, action: "invoice.auto_confirmed", entityType: "invoice", entityId: c.invoiceId, after: { resultId, kind: d.kind, counterpartyType: d.counterpartyType, rules: { maxPaise: prep.settings.maxTotalPaise.toString(), minConfidence: prep.settings.minConfidence }, confidence: prep.confidence } });
    });
    return { confirmed: true, reasons: d.reasons, invoiceId: c.invoiceId };
  } catch (e) {
    return { confirmed: false, reasons: [`Automatic confirmation stopped: ${(e as Error).message.slice(0, 160)}`] };
  }
}

/** The alert after reading: "confirmed automatically" or "ready to check" with the reasons it was not. */
export async function notifyAfterReading(orgId: string, userId: string, resultId: string, jobId: string, info: { invoiceNumber: string | null; blocking: number }, auto: AutoConfirmOutcome) {
  const actor = await resolveActor(userId, orgId);
  if (!actor?.membership) return;
  await withTenant(ctxFor(actor, orgId), (tx) =>
    auto.confirmed
      ? notifySafely(tx, {
          orgId, userId, kind: "ocr.auto_confirmed", entityType: "invoice", entityId: auto.invoiceId ?? null, dedupKey: `ocr:${jobId}:auto`,
          title: info.invoiceNumber ? `Bill ${info.invoiceNumber} was confirmed automatically` : "An uploaded bill was confirmed automatically",
          body: "It matched your auto-confirm rules (known party, no problems, within your limits). Open it to check; you can still dispute or cancel it the usual way.",
        })
      : notifySafely(tx, {
          orgId, userId, kind: "ocr.ready", entityType: "ocr_result", entityId: resultId, dedupKey: `ocr:${jobId}:ready`,
          title: info.invoiceNumber ? `Bill ${info.invoiceNumber} is ready to check` : "An uploaded bill is ready to check",
          body: [info.blocking ? `Read successfully, but ${info.blocking} problem${info.blocking === 1 ? "" : "s"} need fixing before it can be confirmed.` : "Read successfully. Review the details and confirm it.", auto.reasons.length && auto.reasons[0] !== "Auto-confirm is off for this business." ? `Not confirmed automatically: ${auto.reasons.join(" ")}` : ""].filter(Boolean).join(" "),
        }),
  );
}
