"use client";
import { useActionState, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { sendCodeAction, verifyCodeAction, type FormState } from "@/server/auth/actions";
import { useT } from "@/i18n/client";

/**
 * Sign in or sign up with a mobile number (design spec, the first minute, step 1). Two short steps on one card:
 * the number, then the 6-digit code. No password, no long form. A first sign-in creates the account.
 */
type S = FormState & { phone?: string };
const input = "block h-12 w-full rounded-lg border border-[var(--line-strong)] bg-[var(--surface-0)] px-3 text-[1.0625rem] tracking-wide";

export function PhoneSignIn() {
  const t = useT();
  const [sent, send, sending] = useActionState<S, FormData>(sendCodeAction, {});
  const [checked, verify, verifying] = useActionState<S, FormData>(verifyCodeAction, {});
  const [phone, setPhone] = useState("");
  const [stage, setStage] = useState<"phone" | "code">("phone");
  const code = useRef<HTMLInputElement>(null);
  useEffect(() => { if (sent.ok && sent.phone) { setStage("code"); setTimeout(() => code.current?.focus(), 0); } }, [sent]);
  const err = stage === "phone" ? sent.error : checked.error;

  if (stage === "phone")
    return (
      <form action={send} className="space-y-4" noValidate>
        <label className="block text-[0.875rem] font-medium" htmlFor="ph">{t("signin.phoneLabel")}</label>
        <div className="flex items-stretch gap-2">
          <span className="grid h-12 place-items-center rounded-lg border border-[var(--line)] bg-[var(--surface-1)] px-3 text-[1.0625rem] text-[var(--ink-2)]" aria-hidden>+91</span>
          <input id="ph" name="phone" className={input} inputMode="numeric" autoComplete="tel-national" maxLength={14} value={phone} onChange={(e) => setPhone(e.target.value)}
            placeholder="98765 43210" aria-invalid={!!sent.fieldErrors?.phone} aria-describedby={err ? "ph-err" : "ph-hint"} />
        </div>
        <p id="ph-hint" className="text-[0.8125rem] text-[var(--muted)]">{t("signin.phoneHint")}</p>
        {err && <p id="ph-err" role="alert" className="text-[0.875rem] text-[var(--danger)]">{t(err)}</p>}
        <Button type="submit" size="lg" block disabled={sending}>{sending ? t("signin.sending") : t("signin.sendCode")}</Button>
      </form>
    );
  return (
    <form action={verify} className="space-y-4" noValidate>
      <input type="hidden" name="phone" value={sent.phone ?? ""} />
      <p className="text-[0.9375rem]">{t("signin.codeSent", { last: (sent.phone ?? "").slice(-5) })}</p>
      <label className="block text-[0.875rem] font-medium" htmlFor="code">{t("signin.codeLabel")}</label>
      <input ref={code} id="code" name="code" autoFocus className={`${input} text-center text-[1.5rem] tracking-[0.5em]`} inputMode="numeric" autoComplete="one-time-code" maxLength={6} pattern="[0-9]*"
        aria-invalid={!!checked.fieldErrors?.code} aria-describedby={err ? "code-err" : undefined} />
      {err && <p id="code-err" role="alert" className="text-[0.875rem] text-[var(--danger)]">{t(err)}</p>}
      <Button type="submit" size="lg" block disabled={verifying}>{verifying ? t("signin.checking") : t("signin.verify")}</Button>
      <div className="flex flex-wrap justify-between gap-2 text-[0.875rem]">
        <button type="button" className="inline-flex min-h-11 items-center font-medium text-[var(--brand)]" onClick={() => setStage("phone")}>{t("signin.changeNumber")}</button>
        <button type="submit" formAction={send} formNoValidate className="inline-flex min-h-11 items-center font-medium text-[var(--brand)]" disabled={sending}>{t("signin.resend")}</button>
      </div>
    </form>
  );
}
