import { getCurrentActor } from "@/server/auth/session";
import { ask } from "@/server/rag/assistant.service";

/**
 * Streaming assistant endpoint. Session cookie auth + same-origin check (the request carries cookies, so a
 * cross-site form must not be able to drive it). Response: NDJSON events (meta, delta…, final | error).
 * The handler never performs business writes; see src/server/rag/assistant.service.ts.
 */
export async function POST(req: Request) {
  const origin = req.headers.get("origin"), host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  if (!origin || !host || new URL(origin).host !== host) return Response.json({ error: "Cross-origin request refused" }, { status: 403 });
  if (!req.headers.get("content-type")?.includes("application/json")) return Response.json({ error: "Expected JSON" }, { status: 415 });
  const s = await getCurrentActor();
  const orgId = s?.actor.membership?.orgId;
  if (!s || !orgId) return Response.json({ error: "Sign in to a business first" }, { status: 401 });
  const body = await req.json().catch(() => null);
  const enc = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(ctl) {
      try {
        for await (const ev of ask(s.actor, orgId, body, req.signal)) ctl.enqueue(enc.encode(JSON.stringify(ev) + "\n"));
      } catch {
        ctl.enqueue(enc.encode(JSON.stringify({ type: "error", code: "INTERNAL", message: "Something went wrong. Please try again." }) + "\n"));
      } finally {
        ctl.close();
      }
    },
  });
  return new Response(stream, { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
}
