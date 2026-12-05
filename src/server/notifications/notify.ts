import "server-only";
import type { Tx } from "@/server/db/tenant";

/**
 * Create in-app notifications through the database function notify_members() (migration 0010). The function checks
 * that the transaction is acting inside `orgId` as one of its members (or as the scheduled-job system user), so this
 * helper can never reach people outside the organization. `dedupKey` makes an alert one-per-person-per-event: calling
 * again with the same key is a no-op, which lets daily jobs run any number of times.
 *
 * Recipients: members with one of `roles`, or exactly `userId` (a member, or an auditor engaged on the organization).
 * Returns how many notifications were created.
 */
export type NotifyInput = {
  orgId: string;
  roles?: ("OWNER" | "ACCOUNTANT" | "STAFF")[];
  userId?: string | null;
  kind: string; // dotted lowercase, e.g. "invoice.overdue"
  title: string;
  body: string;
  entityType?: string | null;
  entityId?: string | null;
  dedupKey?: string | null;
};
export const MANAGERS: NotifyInput["roles"] = ["OWNER", "ACCOUNTANT"];

export async function notifyMembers(tx: Tx, n: NotifyInput): Promise<number> {
  const roles = n.userId ? null : (n.roles ?? MANAGERS);
  const [r] = await tx.$queryRaw<{ n: number }[]>`
    SELECT notify_members(${n.orgId}::uuid, ${roles}::text[], ${n.userId ?? null}::uuid, ${n.kind}, ${n.title.slice(0, 200)},
                          ${n.body.slice(0, 2000)}, ${n.entityType ?? null}, ${n.entityId ?? null}::uuid, ${n.dedupKey ?? null}) AS n`;
  return Number(r?.n ?? 0);
}

/**
 * Same as notifyMembers, but an alert can never break the business operation that triggered it: the call runs inside
 * a savepoint, and on any error only the savepoint is rolled back (a failed statement would otherwise abort the whole
 * Postgres transaction, e.g. an invoice confirmation).
 */
export async function notifySafely(tx: Tx, n: NotifyInput): Promise<number> {
  await tx.$executeRawUnsafe("SAVEPOINT acculedger_notify");
  try {
    const created = await notifyMembers(tx, n);
    await tx.$executeRawUnsafe("RELEASE SAVEPOINT acculedger_notify");
    return created;
  } catch (e) {
    await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT acculedger_notify");
    console.warn(`[notify] ${n.kind} not sent: ${(e as Error).message}`);
    return 0;
  }
}
