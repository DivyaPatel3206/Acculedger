import { getCurrentActor } from "@/server/auth/session";
import { can } from "@/server/security/permissions";
import { gstReturnDraft } from "@/server/tax/gst-return.service";

/** Download a month's GST return draft as JSON (AccuLedger's own layout, marked DRAFT_NOT_FILED). */
export async function GET(_req: Request, ctx: { params: Promise<{ period: string }> }) {
  const s = await getCurrentActor();
  const orgId = s?.actor.membership?.orgId;
  if (!s || !orgId || !can(s.actor, "gst:read", { orgId })) return new Response("Forbidden", { status: 403 });
  const { period } = await ctx.params;
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) return new Response("Bad period", { status: 400 });
  const d = await gstReturnDraft(s.actor, orgId, period);
  const body = JSON.stringify(d, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2);
  return new Response(body, { headers: { "content-type": "application/json; charset=utf-8", "content-disposition": `attachment; filename="gst-draft-${period}.json"`, "cache-control": "no-store" } });
}
