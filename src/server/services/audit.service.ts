import "server-only";
import type { Prisma } from "@prisma/client";
import type { Tx } from "@/server/db/tenant";
import type { Persona } from "@/server/security/permissions";
import { redact } from "@/server/security/redact";

export type AuditInput = {
  orgId: string | null;
  actor: { userId: string; persona?: Persona | null }; // persona null = system (scheduled job / verified webhook)
  action: string; // e.g. "membership.role_changed"
  entityType: string;
  entityId?: string;
  before?: unknown;
  after?: unknown;
};
const json = (v: unknown) => (v === undefined ? undefined : (redact(v) as Prisma.InputJsonValue));

/** Must run inside the same transaction as the change it describes. Values are redacted before storage. */
export async function recordAudit(tx: Tx, e: AuditInput) {
  await tx.auditLog.create({
    data: {
      orgId: e.orgId,
      actorUserId: e.actor.userId,
      actorPersona: e.actor.persona ?? null,
      action: e.action,
      entityType: e.entityType,
      entityId: e.entityId,
      before: json(e.before),
      after: json(e.after),
    },
  });
}
