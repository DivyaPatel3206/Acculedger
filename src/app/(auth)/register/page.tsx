import { Suspense } from "react";
import Link from "next/link";
import { RegisterForm } from "@/components/forms/auth-forms";
import { PhoneSignIn } from "@/components/forms/phone-sign-in";
import { LanguageSwitch } from "@/components/language-switch";
import { I18nProvider } from "@/i18n/client";
import { getLocale, getT, MESSAGES } from "@/i18n/server";
import { getSms } from "@/server/notifications/sms";
import { Bar } from "@/components/skeleton";

export const metadata = { title: "Create account · AccuLedger" };

/** Sign up (design spec, the first minute, step 1): a mobile number and a code, nothing else. ?gstin= comes from a buyer's bill link. */
async function SignUp({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [locale, t, sp] = await Promise.all([getLocale(), getT(), searchParams]);
  const phone = !!getSms();
  const from = typeof sp.from === "string" && sp.from === "bill";
  return (
    <I18nProvider locale={locale} messages={{ signin: MESSAGES[locale].signin }} fallback={{ signin: MESSAGES.en.signin }}>
      <div className="mb-6 flex justify-center"><LanguageSwitch current={locale} label={t("lang.label")} /></div>
      <h1 className="text-[1.625rem] font-semibold leading-8 tracking-[-0.015em]">{t("signin.signupTitle")}</h1>
      <p className="mb-5 text-[0.9375rem] text-[var(--ink-2)]">{from ? t("signin.fromBill") : t("signin.signupSub")}</p>
      {phone ? (
        <>
          <PhoneSignIn />
          <details className="mt-5 border-t border-[var(--line)] pt-3">
            <summary className="inline-flex min-h-11 cursor-pointer items-center text-[0.875rem] font-medium text-[var(--brand)]">{t("signin.useEmailSignup")}</summary>
            <div className="pt-3"><RegisterForm /></div>
          </details>
        </>
      ) : <RegisterForm />}
      <p className="mt-4 text-[0.875rem] text-[var(--muted)]">{t("signin.haveAccount")} <Link className="font-medium text-[var(--brand)]" href="/login">{t("signin.title")}</Link></p>
    </I18nProvider>
  );
}
export default function Page(props: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  return <Suspense fallback={<div className="space-y-4" aria-hidden><Bar className="h-7 w-40" /><Bar className="h-12 w-full" /></div>}><SignUp {...props} /></Suspense>;
}
