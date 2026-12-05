import "server-only";
import type { Prisma } from "@prisma/client";
import { db as defaultDb, type Db } from "./client";

export type Tx = Prisma.TransactionClient;
/** none = no org selected (own-membership lookups, customer self-access); member = read/write; auditor = read-only. */
export type AccessMode = "none" | "member" | "auditor";
export type TenantContext = { userId: string; orgId?: string; mode: AccessMode };

/** Sets the Postgres session variables that RLS policies read. Transaction-local, so they cannot leak across requests. */
export async function applyContext(tx: Tx, c: TenantContext) {
  await tx.$executeRaw`SELECT set_config('app.user_id', ${c.userId}, true), set_config('app.org_id', ${c.orgId ?? ""}, true), set_config('app.access_mode', ${c.mode}, true)`;
}
/** Run all queries for one request inside a context-bound transaction. Only call after assertCan() has passed. */
export function withTenant<T>(
  c: TenantContext,
  fn: (tx: Tx) => Promise<T>,
  client: Db = defaultDb,
): Promise<T> {
  return client.$transaction(
    async (tx) => {
      await applyContext(tx, c);
      return fn(tx);
    },
    { timeout: 15_000 },
  );
}
