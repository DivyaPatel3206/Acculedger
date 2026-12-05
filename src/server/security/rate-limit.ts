import "server-only";
import { db } from "@/server/db/client";
import { appKey, authKey } from "./rate-limit-key";

/**
 * Rate limits shared by every copy of the app (migration 0018). On serverless hosting (Vercel) each copy has its own
 * memory, so in-memory counters were only best-effort; these are counted in Postgres in one atomic statement.
 */

/**
 * Counts one request for (scope, who) and answers whether it is within `max` per `windowS` seconds.
 * Fails CLOSED: if the database cannot be reached, the request is refused (the callers treat that as "busy" or
 * "not checked", which is always safe).
 */
export async function allowRequest(scope: string, who: string, max: number, windowS: number): Promise<boolean> {
  try {
    const rows = await db.$queryRaw<{ ok: boolean }[]>`SELECT rate_limit_hit(${appKey(scope, who)}, ${max}::int, ${windowS}::int) AS ok`;
    return rows[0]?.ok === true;
  } catch (e) {
    console.warn(`[rate-limit] ${scope} check failed (${(e as Error).name}); refusing`);
    return false;
  }
}

/** Better Auth rateLimit.customStorage: its counters for sign-in, sign-up, codes and password resets. */
export const authRateStorage = {
  async get(key: string): Promise<{ key: string; count: number; lastRequest: number } | undefined> {
    const rows = await db.$queryRaw<{ count: number; lastRequest: bigint }[]>`SELECT * FROM auth_rate_get(${authKey(key)})`;
    const r = rows[0];
    return r ? { key, count: Number(r.count), lastRequest: Number(r.lastRequest) } : undefined;
  },
  async set(key: string, value: { count: number; lastRequest: number }): Promise<void> {
    await db.$executeRaw`SELECT auth_rate_set(${authKey(key)}, ${Math.max(0, Math.trunc(value.count))}::int, ${Math.max(0, Math.trunc(value.lastRequest))}::bigint)`;
  },
};

/** Removes stale counters; called by the daily job. */
export async function sweepRateLimits(): Promise<number> {
  const rows = await db.$queryRaw<{ n: number }[]>`SELECT rate_limits_sweep() AS n`;
  return Number(rows[0]?.n ?? 0);
}
