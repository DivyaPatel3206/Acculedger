import { after } from "next/server";
import { getEnv } from "@/lib/env";
import { checkBasicAuth, checkMailgunSignature, parseMailgun, parsePostmark, parseSendgrid, type InboundMail, type Provider } from "@/server/automation/inbound-email";
import { deliverInboundEmail } from "@/server/automation/inbound-email.service";
import { runOcrJob } from "@/server/services/ocr-pipeline.service";

/**
 * Inbound email webhook (Day 9): bills sent to bills+<token>@INBOUND_EMAIL_DOMAIN. Only the provider configured in
 * INBOUND_EMAIL_PROVIDER is accepted; every post is authenticated before it is parsed. Replies 200 for any
 * authenticated post (also when the address is unknown) so providers do not retry and addresses cannot be probed.
 * Replays are harmless: a file already uploaded is recognised by its hash and not added twice.
 */
const MAX_BODY = 30 * 1024 * 1024;

export async function POST(req: Request, ctx: { params: Promise<{ provider: string }> }) {
  const env = getEnv();
  const { provider } = await ctx.params;
  if (env.INBOUND_EMAIL_PROVIDER === "none" || provider !== env.INBOUND_EMAIL_PROVIDER) return new Response("Not found", { status: 404 });
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY) return new Response("Too large", { status: 413 });
  const p = provider as Provider;
  let mail: InboundMail;
  try {
    if (p === "mailgun") {
      const form = await req.formData();
      const s = (k: string) => { const v = form.get(k); return typeof v === "string" ? v : null; };
      if (!checkMailgunSignature({ timestamp: s("timestamp"), token: s("token"), signature: s("signature") }, env.MAILGUN_WEBHOOK_SIGNING_KEY, Date.now())) return new Response("Unauthorized", { status: 401 });
      mail = await parseMailgun(form);
    } else {
      if (!checkBasicAuth(req.headers.get("authorization"), env.INBOUND_EMAIL_WEBHOOK_SECRET)) return new Response("Unauthorized", { status: 401, headers: { "WWW-Authenticate": 'Basic realm="inbound"' } });
      mail = p === "sendgrid" ? await parseSendgrid(await req.formData()) : parsePostmark(await req.json());
    }
  } catch {
    return new Response("Bad request", { status: 400 });
  }
  const deliveries = await deliverInboundEmail(mail);
  for (const d of deliveries) for (const jobId of d.jobIds) after(() => runOcrJob(jobId, d.orgId, d.userId).then(() => undefined, (e) => console.error("ocr job crashed", (e as Error).name)));
  return Response.json({ ok: true });
}
