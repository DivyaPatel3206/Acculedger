import "server-only";
import { withTenant } from "@/server/db/tenant";
import type { Actor } from "@/server/security/permissions";

/** Builds the authorization Actor from the database (never from client-supplied data). */
export async function resolveActor(userId: string, preferredOrgId?: string): Promise<Actor | null> {
  return withTenant({ userId, mode: "none" }, async (tx) => {
    const user = await tx.user.findUnique({
      where: { id: userId },
      select: { id: true, persona: true },
    });
    if (!user) return null;
    const actor: Actor = { userId: user.id, persona: user.persona };
    if (user.persona === "AUDITOR") {
      const e = await tx.auditEngagement.findFirst({
        where: {
          auditorUserId: userId,
          status: "ACTIVE",
          ...(preferredOrgId ? { orgId: preferredOrgId } : {}),
        },
        orderBy: { createdAt: "desc" },
      });
      if (e)
        actor.engagement = {
          orgId: e.orgId,
          scopes: e.scopes,
          periodStart: e.periodStart,
          periodEnd: e.periodEnd,
          status: e.status,
        };
    } else if (["INDUSTRY", "SUPPLIER", "RETAILER"].includes(user.persona)) {
      const ms = await tx.membership.findMany({
        where: { userId },
        include: { org: { select: { orgType: true, status: true } } },
        orderBy: { createdAt: "asc" },
      });
      const m =
        ms.find((x) => x.orgId === preferredOrgId && x.org.status === "ACTIVE") ??
        ms.find((x) => x.org.status === "ACTIVE");
      if (m) actor.membership = { orgId: m.orgId, role: m.role, orgType: m.org.orgType };
    }
    return actor;
  });
}
