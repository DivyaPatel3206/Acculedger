import { Suspense } from "react";
import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { Check, ShieldCheck } from "lucide-react";
import { getCurrentActor } from "@/server/auth/session";
import { can } from "@/server/security/permissions";
import { listConnections } from "@/server/automation/bank-connection.service";
import { reconciliationSummary } from "@/server/automation/bank-statement.service";
import { accountAggregatorProvider } from "@/server/automation/account-aggregator";
import { skipBankAction } from "@/server/onboarding/actions";
import { BusinessStep } from "@/components/onboarding/business-step";
import { FirstBill } from "@/components/onboarding/first-bill";
import { BankConnections } from "@/components/forms/automation-forms";
import { LanguageSwitch } from "@/components/language-switch";
import { Logo } from "@/components/brand-mark";
import { Bar } from "@/components/skeleton";
import { I18nProvider } from "@/i18n/client";
import { getLocale, getT, MESSAGES } from "@/i18n/server";
import { isPhoneEmail } from "@/lib/phone";
import { cn } from "@/lib/utils";

/**
 * The first minute (design spec, Phase 3):
 *   1 phone and code (sign-in) → 2 GSTIN fills the business → 3 snap a bill, read in front of you → 4 connect the bank
 *   (skippable) → 5 Home with real numbers and a short checklist.
 */
type Step = "business" | "bill" | "bank";
const ORDER: Step[] = ["business", "bill", "bank"];
const BUSINESS = ["INDUSTRY", "SUPPLIER", "RETAILER"];

function Steps({ now, label }: { now: Step; label: (k: string) => string }) {
  const all = ["phone", ...ORDER] as const, at = all.indexOf(now);
  return (
    <ol className="mb-6 flex items-center gap-2" aria-label={label("onboarding.progress")}>
      {all.map((k, i) => (
        <li key={k} className="flex flex-1 items-center gap-2" aria-current={i === at ? "step" : undefined}>
          <span className={cn("grid h-7 w-7 shrink-0 place-items-center rounded-full text-[0.75rem] font-semibold", i < at ? "bg-[var(--brand)] text-[var(--on-brand)]" : i === at ? "border-2 border-[var(--brand)] text-[var(--brand)]" : "border border-[var(--line-strong)] text-[var(--muted)]")}>
            {i < at ? <Check size={14} aria-hidden /> : i + 1}
          </span>
          <span className={cn("hidden text-[0.8125rem] sm:inline", i === at ? "font-medium" : "text-[var(--muted)]")}>{label(`onboarding.steps.${k}`)}</span>
          {i < all.length - 1 && <span className={cn("h-0.5 flex-1", i < at ? "bg-[var(--brand)]" : "bg-[var(--line)]")} aria-hidden />}
        </li>
      ))}
    </ol>
  );
}

async function Wizard({ searchParams }: { searchParams: Promise<{ step?: string }> }) {
  const s = await getCurrentActor();
  if (!s) redirect("/login");
  const [sp, locale, t, jar] = await Promise.all([searchParams, getLocale(), getT(), cookies()]);
  const phoneUser = isPhoneEmail(s.user.email);
  const m = s.actor.membership;
  let step: Step;
  if (!m) {
    if (!BUSINESS.includes(s.actor.persona) && !phoneUser) redirect("/");
    step = "business";
  } else {
    step = sp.step === "bill" ? "bill" : sp.step === "bank" ? "bank" : (redirect("/") as never);
  }
  if (step === "bank" && (!m || !can(s.actor, "payments:read", { orgId: m.orgId }))) redirect("/?welcome=1");

  const msgs = { onboarding: MESSAGES[locale].onboarding }, fb = { onboarding: MESSAGES.en.onboarding };
  let body: React.ReactNode;
  if (step === "business") {
    body = (
      <>
        <h1 className="text-[1.625rem] font-semibold leading-8 tracking-[-0.015em]">{t("onboarding.businessTitle")}</h1>
        <p className="mb-5 text-[0.9375rem] text-[var(--ink-2)]">{t("onboarding.businessSub")}</p>
        <BusinessStep askPersona={s.actor.persona === "CUSTOMER"} askEmail={phoneUser} askPhone={!phoneUser} initialGstin={jar.get("al-join-gstin")?.value?.slice(0, 15) ?? ""} />
      </>
    );
  } else if (step === "bill") {
    body = (
      <>
        <h1 className="text-[1.625rem] font-semibold leading-8 tracking-[-0.015em]">{t("onboarding.billTitle")}</h1>
        <p className="mb-5 text-[0.9375rem] text-[var(--ink-2)]">{t("onboarding.billSub")}</p>
        <FirstBill skipHref={can(s.actor, "payments:read", { orgId: m!.orgId }) ? "/onboarding?step=bank" : "/?welcome=1"} />
      </>
    );
  } else {
    const orgId = m!.orgId;
    const [conns, summary] = await Promise.all([listConnections(s.actor, orgId), reconciliationSummary(s.actor, orgId)]);
    const aa = accountAggregatorProvider();
    const skipped = jar.get("al-onb-bank")?.value === "skip";
    body = (
      <>
        <h1 className="text-[1.625rem] font-semibold leading-8 tracking-[-0.015em]">{t("onboarding.bankTitle")}</h1>
        <p className="mb-4 text-[0.9375rem] text-[var(--ink-2)]">{t("onboarding.bankSub")}</p>
        <ul className="mb-5 space-y-1.5 text-[0.875rem] text-[var(--ink-2)]">
          {(["readOnly", "consent", "revoke"] as const).map((k) => <li key={k} className="flex items-start gap-2"><ShieldCheck size={16} className="mt-0.5 shrink-0 text-[var(--ok)]" aria-hidden />{t(`onboarding.bankTrust.${k}`)}</li>)}
        </ul>
        {summary && (
          <p role="status" className="al-rise mb-4 rounded-lg bg-[var(--ok-bg)] p-3 text-[0.9375rem]">
            {t("onboarding.bankResult", { matched: summary.reconciled.count + summary.matchedByPerson, open: summary.bankOnly.count })}
          </p>
        )}
        <div className="rounded-xl border border-[var(--line)] bg-[var(--surface-0)] p-4">
          <BankConnections connections={conns.map((c) => ({ ...c, lastSyncAt: c.lastSyncAt?.toISOString() ?? null, waiting: !!c.pendingSessionId }))}
            canConnect={can(s.actor, "business_profile:write", { orgId })} canSync={can(s.actor, "payments:write", { orgId })} available={!!aa} isMock={!!aa?.isMock} />
        </div>
        <div className="mt-5 flex flex-wrap gap-3">
          <Link href="/?welcome=1" className="inline-flex min-h-12 items-center rounded-lg bg-[var(--brand)] px-5 font-medium text-[var(--on-brand)] hover:bg-[var(--brand-hover)]">{conns.length ? t("onboarding.toHome") : t("onboarding.toHomeAnyway")}</Link>
          {!conns.length && !skipped && <form action={skipBankAction}><button className="inline-flex min-h-12 items-center rounded-lg border border-[var(--line-strong)] px-5 font-medium hover:border-[var(--brand)]">{t("onboarding.skipBank")}</button></form>}
        </div>
      </>
    );
  }
  return (
    <I18nProvider locale={locale} messages={msgs} fallback={fb}>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <Logo size={34} />
        <LanguageSwitch current={locale} label={t("lang.label")} />
      </div>
      <Steps now={step} label={t} />
      <div className="rounded-[20px] border border-[var(--line)] bg-[var(--surface-0)] p-5 shadow-[var(--shadow-float)] sm:p-8">{body}</div>
    </I18nProvider>
  );
}

export default function Page(props: { searchParams: Promise<{ step?: string }> }) {
  return (
    <main className="mx-auto w-full max-w-2xl px-4 py-8 sm:py-12">
      <Suspense fallback={<div className="space-y-4" aria-hidden><Bar className="h-8 w-48" /><Bar className="h-64 w-full" /></div>}>
        <Wizard {...props} />
      </Suspense>
    </main>
  );
}
