import { Suspense } from "react";
import { redirect } from "next/navigation";
import { AppShell } from "@/components/app-shell";
import { Logo } from "@/components/brand-mark";
import { PageSkeleton } from "@/components/skeleton";
import { getCurrentActor } from "@/server/auth/session";
import { logoutAction } from "@/server/auth/actions";
import { unreadCount } from "@/server/notifications/notification.service";
import { isPhoneEmail } from "@/lib/phone";
import { I18nProvider } from "@/i18n/client";
import { getLocale, MESSAGES } from "@/i18n/server";

/** Signed-in gate. Real authorization happens in the service layer; this only decides what to render. */
async function Gate({ children }: { children: React.ReactNode }) {
  const s = await getCurrentActor();
  if (!s) redirect("/login");
  const business = ["INDUSTRY", "SUPPLIER", "RETAILER"].includes(s.actor.persona);
  // Phone sign-ups start as least-privilege accounts and choose what their business does during onboarding.
  if (!s.actor.membership && (business || isPhoneEmail(s.user.email))) redirect("/onboarding");
  const [unread, locale] = await Promise.all([unreadCount(s.actor), getLocale()]);
  const detail = [s.actor.persona.toLowerCase(), s.actor.membership?.role.toLowerCase()].filter(Boolean).join(" · ");
  return (
    <I18nProvider locale={locale} messages={{ shell: MESSAGES[locale].shell }} fallback={{ shell: MESSAGES.en.shell }}>
    <AppShell account={{ email: isPhoneEmail(s.user.email) ? `+91 ${String((s.user as { phoneNumber?: string | null }).phoneNumber ?? "").slice(3)}` : s.user.email, detail }} unread={unread} signOut={logoutAction}>
      {children}
    </AppShell>
    </I18nProvider>
  );
}

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <a href="#content" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded-lg focus:bg-[var(--surface-0)] focus:p-3">
        Skip to content
      </a>
      <Suspense
        fallback={
          <div className="min-h-screen">
            <header className="flex h-16 items-center border-b border-[var(--line)] px-4 lg:px-8"><Logo size={30} /></header>
            <main className="mx-auto w-full max-w-[1200px] px-4 py-6 lg:px-8 lg:py-8"><PageSkeleton /></main>
          </div>
        }
      >
        <Gate>{children}</Gate>
      </Suspense>
    </>
  );
}
