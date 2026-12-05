import "server-only";
import { z } from "zod";
import { withTenant } from "@/server/db/tenant";
import { ConflictError } from "@/server/services/organization.service";
import { NotFoundDbError } from "@/server/db/pg-errors";
import { assertCan, AUDITABLE, type Actor } from "@/server/security/permissions";
import { ctxFor } from "./business-profile.service";
import { recordAudit } from "./audit.service";
import { notifySafely } from "@/server/notifications/notify";

/**
 * Owners grant auditors time-boxed, scoped, read-only engagements (Day 8). The auditor account itself must already
 * have the AUDITOR persona (set by the platform operator — see docs/deployment.md); personas are never client-settable.
 * Every grant/revoke is audited by the service and by the lifecycle trigger.
 */
const grantSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(200),
  periodStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  periodEnd: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  scopes: z.array(z.enum(AUDITABLE as [string, ...string[]])).min(1).max(AUDITABLE.length),
}).refine((v) => v.periodStart <= v.periodEnd, { message: "Period end must be on or after the start." });

export async function listEngagements(actor: Actor, orgId: string) {
  assertCan(actor, "audit_engagements:read", { orgId });
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const rows = await tx.auditEngagement.findMany({ where: { orgId }, orderBy: { createdAt: "desc" }, take: 100, select: { id: true, auditorUserId: true, periodStart: true, periodEnd: true, scopes: true, status: true, createdAt: true, revokedAt: true } });
    const users = rows.length ? await tx.user.findMany({ where: { id: { in: rows.map((r) => r.auditorUserId) } }, select: { id: true, email: true, name: true } }) : [];
    return rows.map((r) => ({ ...r, auditor: users.find((u) => u.id === r.auditorUserId) ?? null }));
  });
}
export async function grantEngagement(actor: Actor, orgId: string, input: unknown) {
  assertCan(actor, "audit_engagements:manage", { orgId });
  const v = grantSchema.parse(input);
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const target = await tx.user.findUnique({ where: { email: v.email }, select: { id: true, persona: true } });
    if (!target || target.persona !== "AUDITOR") throw new ConflictError("That person cannot be granted an engagement. They need an auditor account first.");
    const active = await tx.auditEngagement.findFirst({ where: { orgId, auditorUserId: target.id, status: "ACTIVE" }, select: { id: true } });
    if (active) throw new ConflictError("This auditor already has an active engagement. Revoke it first.");
    const e = await tx.auditEngagement.create({ data: { orgId, auditorUserId: target.id, periodStart: new Date(`${v.periodStart}T00:00:00Z`), periodEnd: new Date(`${v.periodEnd}T00:00:00Z`), scopes: [...new Set(v.scopes)], status: "ACTIVE", grantedBy: actor.userId }, select: { id: true } });
    await recordAudit(tx, { orgId, actor, action: "audit_engagement.granted", entityType: "audit_engagement", entityId: e.id, after: { auditorUserId: target.id, scopes: v.scopes, periodStart: v.periodStart, periodEnd: v.periodEnd } });
    const period = `${v.periodStart} to ${v.periodEnd}`;
    await notifySafely(tx, { orgId, roles: ["OWNER"], kind: "team.auditor_access", title: "Auditor access granted", body: `${v.email} can now review the books (read-only) for ${period}.`, entityType: "audit_engagement", entityId: e.id });
    await notifySafely(tx, { orgId, userId: target.id, kind: "team.auditor_access", title: "You were given audit access", body: `Read-only access for ${period}: ${v.scopes.length} area${v.scopes.length === 1 ? "" : "s"}.`, entityType: "audit_engagement", entityId: e.id });
    return e;
  });
}
export async function revokeEngagement(actor: Actor, orgId: string, id: string) {
  assertCan(actor, "audit_engagements:manage", { orgId });
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const n = await tx.auditEngagement.updateMany({ where: { id, orgId, status: { in: ["ACTIVE", "PENDING"] } }, data: { status: "REVOKED", revokedAt: new Date() } });
    if (!n.count) throw new NotFoundDbError();
    await recordAudit(tx, { orgId, actor, action: "audit_engagement.revoked", entityType: "audit_engagement", entityId: id });
    const eng = await tx.auditEngagement.findUnique({ where: { id }, select: { auditorUserId: true } });
    await notifySafely(tx, { orgId, roles: ["OWNER"], kind: "team.auditor_access", title: "Auditor access removed", body: "An auditor's read-only access to the books was revoked.", entityType: "audit_engagement", entityId: id });
    if (eng) await notifySafely(tx, { orgId, userId: eng.auditorUserId, kind: "team.auditor_access", title: "Audit access ended", body: "Your read-only access to this business's books was revoked.", entityType: "audit_engagement", entityId: id });
    return { ok: true };
  });
}
