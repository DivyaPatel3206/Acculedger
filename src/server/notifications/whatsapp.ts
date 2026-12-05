/**
 * WhatsApp adapter (Day 9). "none" (default) | "log" (development: records the attempt, sends nothing) |
 * "meta_cloud" (WhatsApp Business Cloud API, template messages). Live delivery has NOT been tested here: it needs a
 * Meta business account, a registered number and an approved utility template. Business-initiated messages must use
 * an approved template, and the customer must have opted in.
 */
export type WhatsappTemplateMessage = { to: string; template: string; language: string; params: string[] };
export type WhatsappResult = { ok: true; messageId: string | null } | { ok: false; error: string };
export interface WhatsappAdapter { readonly name: string; readonly live: boolean; send(m: WhatsappTemplateMessage): Promise<WhatsappResult> }

/** Indian numbers to E.164 digits without "+": 98765 43210 / +91-98765-43210 / 098765 43210 → 919876543210. */
export function toE164India(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let d = raw.replace(/\D/g, "");
  if (d.length === 11 && d.startsWith("0")) d = d.slice(1);
  if (d.length === 10) d = `91${d}`;
  return /^91[6-9]\d{9}$/.test(d) ? d : null;
}

/** Meta Cloud API request body for a template message with body parameters. */
export function metaTemplateBody(m: WhatsappTemplateMessage) {
  return {
    messaging_product: "whatsapp", recipient_type: "individual", to: m.to, type: "template",
    template: { name: m.template, language: { code: m.language }, components: [{ type: "body", parameters: m.params.map((text) => ({ type: "text", text: text.slice(0, 200) })) }] },
  };
}

export const logWhatsapp: WhatsappAdapter = {
  name: "log", live: false,
  async send(m) { console.info(`[whatsapp:log] template=${m.template} to=…${m.to.slice(-4)} params=${m.params.length}`); return { ok: true, messageId: null }; },
};

export function metaCloudWhatsapp(cfg: { apiVersion: string; phoneNumberId: string; accessToken: string; timeoutMs: number; fetchImpl?: typeof fetch }): WhatsappAdapter {
  const f = cfg.fetchImpl ?? fetch;
  return {
    name: "meta_cloud", live: true,
    async send(m) {
      const ac = new AbortController(); const t = setTimeout(() => ac.abort(), cfg.timeoutMs);
      try {
        const res = await f(`https://graph.facebook.com/${encodeURIComponent(cfg.apiVersion)}/${encodeURIComponent(cfg.phoneNumberId)}/messages`, {
          method: "POST", signal: ac.signal, headers: { authorization: `Bearer ${cfg.accessToken}`, "content-type": "application/json" }, body: JSON.stringify(metaTemplateBody(m)),
        });
        const j = (await res.json().catch(() => ({}))) as { messages?: { id?: string }[]; error?: { code?: number; message?: string } };
        if (!res.ok) return { ok: false, error: `HTTP_${res.status}${j.error?.code ? `_${j.error.code}` : ""}` }; // provider text not stored (may echo the number)
        return { ok: true, messageId: j.messages?.[0]?.id ?? null };
      } catch (e) {
        return { ok: false, error: (e as Error).name === "AbortError" ? "TIMEOUT" : "NETWORK" };
      } finally { clearTimeout(t); }
    },
  };
}
