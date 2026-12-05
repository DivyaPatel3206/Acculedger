import "server-only";
import type { TenantContext } from "@/server/db/tenant";

/**
 * System actor for scheduled jobs and signature-verified webhooks. Not a login, has no membership; database
 * functions recognise it via app_system_user(). Only server code paths that have already authenticated the
 * trigger (CRON_SECRET, provider signature) may use it.
 */
export const SYSTEM_USER_ID = "00000000-0000-0000-0000-000000000000";
export const SYSTEM = { userId: SYSTEM_USER_ID, persona: null } as const;
export const systemCtx = (orgId?: string): TenantContext => ({ userId: SYSTEM_USER_ID, orgId, mode: orgId ? "member" : "none" });
