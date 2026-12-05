import { getCurrentActor } from "@/server/auth/session";
import { orgOf } from "@/server/auth/scope";
import { exportAlertReport } from "@/server/audit/audit.service";
import { ForbiddenError } from "@/server/security/permissions";

/** CSV audit report of alerts in the caller's scope (filters as query params). The export is audited. */
export async function GET(req: Request) {
  const s = await getCurrentActor();
  const orgId = s ? orgOf(s.actor) : null;
  if (!s || !orgId) return new Response("Unauthorized", { status: 401 });
  const q = Object.fromEntries([...new URL(req.url).searchParams].filter(([k, v]) => ["severity", "status", "ruleId", "detection", "from", "to"].includes(k) && v.length <= 40));
  try {
    const csv = await exportAlertReport(s.actor, orgId, q);
    return new Response(csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="acculedger-audit-alerts-${new Date().toISOString().slice(0, 10)}.csv"`, "cache-control": "no-store" } });
  } catch (e) {
    return new Response(e instanceof ForbiddenError ? "Forbidden" : "Export failed", { status: e instanceof ForbiddenError ? 403 : 500 });
  }
}
