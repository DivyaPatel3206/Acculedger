import "server-only";
import { getEnv } from "@/lib/env";

/**
 * SMS for sign-in codes (Phase 3). "none" (phone sign-in hidden) | "log" (development only: prints the code to the
 * server console and sends nothing) | "msg91" (MSG91 Flow API; India needs a DLT-registered template; live delivery
 * NOT tested here). Only the last four digits of a number are ever logged.
 */
export interface SmsAdapter { readonly name: string; readonly live: boolean; sendOtp(e164: string, code: string): Promise<{ ok: boolean; error?: string }> }

export const logSms: SmsAdapter = {
  name: "log", live: false,
  async sendOtp(e164, code) { console.info(`[sms:log] sign-in code for …${e164.slice(-4)}: ${code} (development only; nothing was sent)`); return { ok: true }; },
};

/** MSG91 Flow request (v5). `to` is digits with country code, no "+". */
export function msg91Body(templateId: string, to: string, code: string) {
  return { template_id: templateId, short_url: "0", recipients: [{ mobiles: to, otp: code }] };
}

export function msg91Sms(cfg: { authKey: string; templateId: string; timeoutMs?: number; fetchImpl?: typeof fetch }): SmsAdapter {
  const f = cfg.fetchImpl ?? fetch;
  return {
    name: "msg91", live: true,
    async sendOtp(e164, code) {
      const ac = new AbortController(); const t = setTimeout(() => ac.abort(), cfg.timeoutMs ?? 8000);
      try {
        const r = await f("https://control.msg91.com/api/v5/flow", { method: "POST", signal: ac.signal, headers: { authkey: cfg.authKey, "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(msg91Body(cfg.templateId, e164.replace(/^\+/, ""), code)) });
        return r.ok ? { ok: true } : { ok: false, error: `HTTP ${r.status}` };
      } catch (e) { return { ok: false, error: (e as Error).name === "AbortError" ? "timeout" : "network" }; }
      finally { clearTimeout(t); }
    },
  };
}

export function getSms(): SmsAdapter | null {
  const e = getEnv();
  if (e.SMS_PROVIDER === "log") return e.NODE_ENV === "production" ? null : logSms;
  if (e.SMS_PROVIDER === "msg91" && e.MSG91_AUTH_KEY && e.MSG91_OTP_TEMPLATE_ID) return msg91Sms({ authKey: e.MSG91_AUTH_KEY, templateId: e.MSG91_OTP_TEMPLATE_ID });
  return null;
}

export { indianMobile, phoneEmail, isPhoneEmail } from "@/lib/phone";
