import { getCurrentActor } from "@/server/auth/session";
import { documentProgress } from "@/server/services/ocr-pipeline.service";

/** GET /api/documents/:id/progress → how far the bill has been read (onboarding's first bill). Read-only. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const s = await getCurrentActor();
  const orgId = s?.actor.membership?.orgId;
  const { id } = await params;
  if (!s || !orgId) return new Response("Forbidden", { status: 403 });
  if (!/^[0-9a-f-]{36}$/.test(id)) return new Response("Not found", { status: 404 });
  const p = await documentProgress(s.actor, orgId, id);
  if (!p) return new Response("Not found", { status: 404 });
  return Response.json(p, { headers: { "cache-control": "private, no-store" } });
}
