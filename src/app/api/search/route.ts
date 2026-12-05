import { getCurrentActor } from "@/server/auth/session";
import { searchEverything } from "@/server/search/search.service";

/** GET /api/search?q=asha → bills, parties, products, payments, HSN codes and places the person may open. Read-only. */
export async function GET(req: Request) {
  const s = await getCurrentActor();
  const orgId = s?.actor.membership?.orgId;
  if (!s || !orgId) return new Response("Forbidden", { status: 403 });
  const q = new URL(req.url).searchParams.get("q") ?? "";
  const r = await searchEverything(s.actor, orgId, q);
  return Response.json(r, { headers: { "cache-control": "private, no-store" } });
}
