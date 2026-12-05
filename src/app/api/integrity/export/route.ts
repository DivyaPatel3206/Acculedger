import { getCurrentActor } from "@/server/auth/session";
import { orgOf } from "@/server/auth/scope";
import { exportChain } from "@/server/integrity/integrity.service";
import { ForbiddenError } from "@/server/security/permissions";

/** JSON proof bundle of the org's audit hash chain (≤ 5,000 entries per request) for offline verification. */
export async function GET(req: Request) {
  const s = await getCurrentActor();
  const orgId = s ? orgOf(s.actor) : null;
  if (!s || !orgId) return new Response("Unauthorized", { status: 401 });
  const from = Math.max(1, Number(new URL(req.url).searchParams.get("from")) || 1);
  try {
    const b = await exportChain(s.actor, orgId, from);
    return new Response(JSON.stringify(b, null, 2), { headers: { "content-type": "application/json", "content-disposition": `attachment; filename="acculedger-audit-chain-${b.fromSeq}-${b.toSeq}.json"`, "cache-control": "no-store" } });
  } catch (e) {
    return new Response(e instanceof ForbiddenError ? "Forbidden" : "Export failed", { status: e instanceof ForbiddenError ? 403 : 500 });
  }
}
