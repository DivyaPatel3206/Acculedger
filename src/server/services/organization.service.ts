import "server-only";
import { Prisma } from "@prisma/client";
import { getEnv } from "@/lib/env";
import {
  addMemberSchema,
  changeRoleSchema,
  createOrganizationSchema,
  BUSINESS_PERSONAS,
} from "@/lib/validation/schemas";
import { applyContext, withTenant } from "@/server/db/tenant";
import { notifySafely } from "@/server/notifications/notify";
import {
  ForbiddenError,
  assertCan,
  type Actor,
  type BusinessPersona,
  type Persona,
} from "@/server/security/permissions";
import { encryptField, last4 } from "@/server/security/crypto";
import { recordAudit } from "./audit.service";
import { ctxFor, newInternalBusinessId } from "./business-profile.service";

export class ConflictError extends Error {
  constructor(m: string) {
    super(m);
    this.name = "ConflictError";
  }
}

/** Business-persona users create an organization and become its Owner. */
export async function createOrganization(
  user: { userId: string; persona: Persona },
  input: unknown,
) {
  if (!(BUSINESS_PERSONAS as readonly string[]).includes(user.persona))
    throw new ForbiddenError("organization:create");
  const { orgName, pan, ...profile } = createOrganizationSchema.parse(input);
  try {
    return await withTenant({ userId: user.userId, mode: "none" }, async (tx) => {
      const org = await tx.organization.create({
        data: {
          name: orgName ?? profile.legalName,
          orgType: user.persona as BusinessPersona,
          createdBy: user.userId,
        },
      });
      await applyContext(tx, { userId: user.userId, orgId: org.id, mode: "member" });
      await tx.membership.create({ data: { orgId: org.id, userId: user.userId, role: "OWNER" } });
      await tx.businessProfile.create({
        data: {
          ...profile,
          orgId: org.id,
          internalBusinessId: newInternalBusinessId(),
          ...(pan
            ? {
                panEncrypted: encryptField(pan, getEnv().FIELD_ENCRYPTION_KEY),
                panLast4: last4(pan),
              }
            : {}),
        },
      });
      await recordAudit(tx, {
        orgId: org.id,
        actor: user,
        action: "organization.created",
        entityType: "organization",
        entityId: org.id,
        after: { name: org.name, orgType: org.orgType },
      });
      return org.id;
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002")
      throw new ConflictError("A business with these details already exists");
    throw e;
  }
}

export async function listMembers(actor: Actor, orgId: string) {
  assertCan(actor, "members:read", { orgId });
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const ms = await tx.membership.findMany({
      where: { orgId },
      include: { user: { select: { id: true, name: true, email: true } } },
      orderBy: { createdAt: "asc" },
    });
    return ms.map((m) => ({
      userId: m.userId,
      name: m.user.name,
      email: m.user.email,
      role: m.role,
    }));
  });
}

/** Adds an existing business-persona user. Owners are never added here (ownership transfer is a separate flow). */
export async function addMember(actor: Actor, orgId: string, input: unknown) {
  assertCan(actor, "members:manage", { orgId });
  const v = addMemberSchema.parse(input);
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const target = await tx.user.findUnique({
      where: { email: v.email },
      select: { id: true, persona: true, email: true },
    });
    // Same answer for "no such user" and "wrong persona" to limit account enumeration.
    if (!target || !(BUSINESS_PERSONAS as readonly string[]).includes(target.persona))
      throw new ConflictError(
        "That person cannot be added. Ask them to register as a business user first.",
      );
    const existing = await tx.membership.findUnique({
      where: { orgId_userId: { orgId, userId: target.id } },
    });
    if (existing) throw new ConflictError("Already a member");
    await tx.membership.create({ data: { orgId, userId: target.id, role: v.role } });
    await recordAudit(tx, {
      orgId,
      actor,
      action: "membership.added",
      entityType: "membership",
      entityId: target.id,
      after: { userId: target.id, role: v.role },
    });
    const role = v.role.toLowerCase();
    await notifySafely(tx, { orgId, roles: ["OWNER"], kind: "team.member_added", title: "New team member", body: `${target.email} joined as ${role}.`, entityType: "membership", entityId: target.id });
    await notifySafely(tx, { orgId, userId: target.id, kind: "team.you_were_added", title: "You were added to a business", body: `You now have ${role} access to this business.`, entityType: "membership", entityId: target.id });
  });
}

export async function changeMemberRole(actor: Actor, orgId: string, input: unknown) {
  assertCan(actor, "members:manage", { orgId });
  const v = changeRoleSchema.parse(input);
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const m = await tx.membership.findUnique({
      where: { orgId_userId: { orgId, userId: v.userId } },
    });
    if (!m) throw new ConflictError("Member not found");
    if (
      m.role === "OWNER" &&
      v.role !== "OWNER" &&
      (await tx.membership.count({ where: { orgId, role: "OWNER" } })) <= 1
    )
      throw new ConflictError("An organization must keep at least one Owner");
    if (v.userId === actor.userId && v.role !== m.role)
      throw new ConflictError("You cannot change your own role");
    await tx.membership.update({ where: { id: m.id }, data: { role: v.role } });
    await recordAudit(tx, {
      orgId,
      actor,
      action: "membership.role_changed",
      entityType: "membership",
      entityId: v.userId,
      before: { role: m.role },
      after: { role: v.role },
    });
    const change = `${m.role.toLowerCase()} → ${v.role.toLowerCase()}`;
    await notifySafely(tx, { orgId, userId: v.userId, kind: "team.role_changed", title: "Your role changed", body: `Your access changed: ${change}.`, entityType: "membership", entityId: v.userId });
    await notifySafely(tx, { orgId, roles: ["OWNER"], kind: "team.role_changed", title: "A team member's role changed", body: `Role changed: ${change}.`, entityType: "membership", entityId: v.userId });
  });
}
