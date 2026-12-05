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

/**
 * Better Auth rateLimit.customStorage (1.7+): one atomic call that counts the request and answers whether it is
 * allowed (migration 0019). `retryAfter` is in seconds, null when allowed. Errors propagate: Better Auth then fails
 * the request rather than letting it through uncounted.
 */
export const authRateStorage = {
  async consume(key: string, rule: { window: number; max: number }): Promise<{ allowed: boolean; retryAfter: number | null }> {
    const windowS = Math.min(86_400, Math.max(1, Math.ceil(rule.window)));
    const max = Math.min(100_000, Math.max(1, Math.floor(rule.max)));
    const rows = await db.$queryRaw<{ allowed: boolean; retryAfter: number | null }[]>`SELECT * FROM auth_rate_consume(${authKey(key)}, ${max}::int, ${windowS}::int)`;
    const r = rows[0];
    return { allowed: r?.allowed === true, retryAfter: r?.allowed ? null : Number(r?.retryAfter ?? windowS) };
  },
};

/** Removes stale counters; called by the daily job. */
export async function sweepRateLimits(): Promise<number> {
  const rows = await db.$queryRaw<{ n: number }[]>`SELECT rate_limits_sweep() AS n`;
  return Number(rows[0]?.n ?? 0);
}
