import { timingSafeEqual } from "node:crypto";
import { getEnv } from "@/lib/env";
import { reconcilePayments } from "@/server/payments/webhook.service";
import { runReminderJob } from "@/server/reminders/reminder.service";
import { runDailyAlerts } from "@/server/notifications/daily.service";
import { sweepRateLimits } from "@/server/security/rate-limit";
import { parseHours, withinHours } from "@/lib/job-window";

/**
 * Scheduled jobs, called by a cron (e.g. every 30 minutes for "payments" on free hosting, see docs/free-hosting.md; daily at 09:00 IST for "reminders", daily
 * at 07:30 IST for "daily": overdue / late-risk / audit / GST-due / monthly-summary alerts and GSTIN re-checks).
 * Requires Authorization: Bearer <CRON_SECRET>; disabled when CRON_SECRET is not set. Both jobs are idempotent.
 * GET is accepted for Vercel Cron (see vercel.json).
 */
export async function POST(req: Request, ctx: { params: Promise<{ job: string }> }) {
  const env = getEnv();
  const secret = env.CRON_SECRET;
  const given = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!secret || given.length !== secret.length || !timingSafeEqual(Buffer.from(given), Buffer.from(secret))) return new Response("Unauthorized", { status: 401 });
  const { job } = await ctx.params;
  const json = (v: unknown) => Response.json(JSON.parse(JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x))));
  if (job === "payments") {
    // Free hosting: outside JOBS_ACTIVE_HOURS this answers without touching the database, so the database can sleep.
    if (!withinHours(new Date(), env.APP_TIMEZONE, parseHours(env.JOBS_ACTIVE_HOURS))) return json({ skipped: "outside JOBS_ACTIVE_HOURS" });
    return json(await reconcilePayments());
  }
  if (job === "reminders") return json(await runReminderJob());
  if (job === "daily") {
    const r = await runDailyAlerts();
    const rateLimitsSwept = await sweepRateLimits().catch(() => null);
    return json({ ...r, rateLimitsSwept });
  }
  return new Response("Not found", { status: 404 });
}
/** Vercel Cron issues GET with "Authorization: Bearer $CRON_SECRET"; same checks and idempotent jobs. */
export const GET = POST;
