import { Suspense } from "react";
import { LoginForm } from "@/components/forms/auth-forms";
import { PhoneSignIn } from "@/components/forms/phone-sign-in";
import { LanguageSwitch } from "@/components/language-switch";
import { I18nProvider } from "@/i18n/client";
import { getLocale, getT, MESSAGES } from "@/i18n/server";
import { getSms } from "@/server/notifications/sms";
import { Bar } from "@/components/skeleton";

export const metadata = { title: "Sign in · AccuLedger" };

/** Sign in or sign up (design spec): phone first, one field per step; email and password kept as the other way in. */
async function SignIn() {
  const [locale, t] = await Promise.all([getLocale(), getT()]);
  const phone = !!getSms();
  return (
    <I18nProvider locale={locale} messages={{ signin: MESSAGES[locale].signin }} fallback={{ signin: MESSAGES.en.signin }}>
      <div className="mb-6 flex justify-center"><LanguageSwitch current={locale} label={t("lang.label")} /></div>
      <h1 className="text-[1.625rem] font-semibold leading-8 tracking-[-0.015em]">{t("signin.title")}</h1>
      <p className="mb-5 text-[0.9375rem] text-[var(--ink-2)]">{phone ? t("signin.subPhone") : t("signin.subEmail")}</p>
      {phone ? (
        <>
          <PhoneSignIn />
          <details className="mt-5 border-t border-[var(--line)] pt-3">
            <summary className="inline-flex min-h-11 cursor-pointer items-center text-[0.875rem] font-medium text-[var(--brand)]">{t("signin.useEmail")}</summary>
            <div className="pt-3"><LoginForm /></div>
          </details>
        </>
      ) : <LoginForm />}
    </I18nProvider>
  );
}
export default function Page() {
  return <Suspense fallback={<div className="space-y-4" aria-hidden><Bar className="h-7 w-40" /><Bar className="h-12 w-full" /><Bar className="h-12 w-full" /></div>}><SignIn /></Suspense>;
}
