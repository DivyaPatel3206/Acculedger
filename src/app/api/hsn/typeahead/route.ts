import { getCurrentActor } from "@/server/auth/session";
import { can } from "@/server/security/permissions";
import { hsnTypeahead } from "@/server/hsn/typeahead.service";

/** GET /api/hsn/typeahead?q=cotton%20yarn → top HSN/SAC matches (binary search over the in-memory master). */
export async function GET(req: Request) {
  const s = await getCurrentActor();
  const orgId = s?.actor.membership?.orgId;
  if (!s || !orgId || !can(s.actor, "products:read", { orgId })) return new Response("Forbidden", { status: 403 });
  const q = new URL(req.url).searchParams.get("q") ?? "";
  const r = await hsnTypeahead(s.actor, orgId, q);
  return Response.json({ size: r.size, hits: r.hits.map(({ id, code, description, kind, path, builtIn, matchedName }) => ({ id, code, description, kind, path, builtIn: !!builtIn, matchedName: matchedName ?? null })) }, { headers: { "cache-control": "private, max-age=60" } });
}
