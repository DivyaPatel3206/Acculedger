import { getCurrentActor } from "@/server/auth/session";
import { hsnLabels } from "@/server/hsn/hsn.service";
import { ForbiddenError } from "@/server/security/permissions";
import { csvCell } from "@/lib/csv";

/**
 * CSV of this organization's confirmed HSN decisions (description, suggested code, confirmed code, source, date):
 * the labelled data for measuring or improving HSN suggestions. Organization members with products:read only.
 */
export async function GET() {
  const s = await getCurrentActor();
  const orgId = s?.actor.membership?.orgId;
  if (!s || !orgId) return new Response("Unauthorized", { status: 401 });
  try {
    const rows = await hsnLabels(s.actor, orgId);
    const head = ["description", "suggested_code", "confirmed_code", "outcome", "suggestion_source", "decided_at"];
    const body = rows.map((r) => [r.description, r.suggested, r.confirmed, r.status.toLowerCase(), r.source, r.decidedAt?.toISOString() ?? ""].map(csvCell).join(","));
    return new Response([head.join(","), ...body].join("\n") + "\n", {
      headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="acculedger-hsn-labels-${new Date().toISOString().slice(0, 10)}.csv"`, "cache-control": "no-store" },
    });
  } catch (e) {
    return new Response(e instanceof ForbiddenError ? "Forbidden" : "Export failed", { status: e instanceof ForbiddenError ? 403 : 500 });
  }
}
