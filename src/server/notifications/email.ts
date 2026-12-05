import "server-only";
import { getEnv } from "@/lib/env";

/**
 * Email adapters. Default outside production is "test": messages go to an in-memory outbox and never leave the
 * server. Real delivery needs EMAIL_PROVIDER=resend with RESEND_API_KEY and EMAIL_FROM set explicitly.
 */
export type EmailMessage = { to: string; subject: string; text: string };
export class EmailError extends Error { constructor(public code: "NOT_CONFIGURED" | "TIMEOUT" | "REJECTED" | "PROVIDER_ERROR", m: string) { super(m); this.name = "EmailError"; } }
export interface EmailAdapter { readonly id: "test" | "log" | "resend"; send(m: EmailMessage): Promise<{ messageId: string }> }

const g = globalThis as unknown as { __testOutbox?: (EmailMessage & { at: Date })[] };
export const testOutbox = () => (g.__testOutbox ??= []);
export const testAdapter = (opts: { fail?: boolean } = {}): EmailAdapter => ({
  id: "test",
  async send(m) {
    if (opts.fail) throw new EmailError("PROVIDER_ERROR", "simulated email failure");
    testOutbox().push({ ...m, at: new Date() });
    return { messageId: `test-${testOutbox().length}` };
  },
});
const logAdapter: EmailAdapter = { id: "log", send: async () => { console.info("[email:log] 1 message (content not logged)"); return { messageId: `log-${Date.now()}` }; } };

export function resendAdapter(apiKey: string, from: string, timeoutMs = 8000): EmailAdapter {
  return {
    id: "resend",
    async send(m) {
      // Phone-only accounts carry a reserved ".invalid" address (Phase 3): never hand it to a provider.
      if (/\.invalid$/i.test(m.to.trim())) throw new EmailError("REJECTED", "no deliverable email address");
      let res: Response;
      try {
        res = await fetch("https://api.resend.com/emails", {
          method: "POST", signal: AbortSignal.timeout(timeoutMs),
          headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
          body: JSON.stringify({ from, to: [m.to], subject: m.subject, text: m.text }),
        });
      } catch (e) {
        throw new EmailError((e as Error).name === "TimeoutError" ? "TIMEOUT" : "PROVIDER_ERROR", "email request failed");
      }
      if (res.status === 422 || res.status === 400 || res.status === 403) throw new EmailError("REJECTED", `email rejected (${res.status})`);
      if (!res.ok) throw new EmailError("PROVIDER_ERROR", `email provider returned ${res.status}`);
      const j = (await res.json().catch(() => ({}))) as { id?: string };
      return { messageId: j.id ?? "unknown" };
    },
  };
}

/** null = email disabled (in-app only). */
export function getEmailAdapter(): EmailAdapter | null {
  const e = getEnv();
  const p = e.EMAIL_PROVIDER ?? (e.NODE_ENV === "production" ? "none" : "test");
  if (p === "none") return null;
  if (p === "log") return logAdapter;
  if (p === "test") return testAdapter();
  if (!e.RESEND_API_KEY || !e.EMAIL_FROM) throw new EmailError("NOT_CONFIGURED", "EMAIL_PROVIDER=resend needs RESEND_API_KEY and EMAIL_FROM");
  return resendAdapter(e.RESEND_API_KEY, e.EMAIL_FROM, e.PROVIDER_TIMEOUT_MS);
}
