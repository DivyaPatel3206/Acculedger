import { handleWebhook } from "@/server/payments/webhook.service";

/**
 * Provider webhooks. The body is read as raw text and the signature is verified over exactly those bytes before
 * anything is parsed or stored. Responds 2xx once the event is stored (processing failures are retried by the
 * reconciliation job), 401 for a bad signature, 404 for an unconfigured provider.
 */
export async function POST(req: Request, ctx: { params: Promise<{ provider: string }> }) {
  const { provider } = await ctx.params;
  const raw = await req.text();
  const r = await handleWebhook(provider, raw, req.headers);
  return Response.json(r.body, { status: r.status, headers: { "cache-control": "no-store" } });
}
