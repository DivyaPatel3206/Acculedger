"use client";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { cn } from "@/lib/utils";
import { LOCALE_COOKIE, LOCALE_NAME, LOCALES, type Locale } from "@/i18n/config";

/** Language switch (design spec): on the sign-in screen and in settings. Stored in a cookie for a year. */
export function LanguageSwitch({ current, label, className }: { current: Locale; label: string; className?: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const pick = (l: Locale) => {
    document.cookie = `${LOCALE_COOKIE}=${l}; path=/; max-age=31536000; samesite=lax`;
    document.documentElement.lang = l === "en" ? "en-IN" : l;
    start(() => router.refresh());
  };
  return (
    <div role="group" aria-label={label} className={cn("inline-flex rounded-full border border-[var(--line)] bg-[var(--surface-0)] p-1", pending && "opacity-70", className)}>
      {LOCALES.map((l) => (
        <button key={l} type="button" lang={l} aria-pressed={l === current} onClick={() => pick(l)}
          className={cn("min-h-11 rounded-full px-4 text-[0.875rem] font-medium sm:min-h-9", l === current ? "bg-[var(--brand)] text-[var(--on-brand)]" : "text-[var(--ink-2)] hover:text-[var(--ink)]")}>
          {LOCALE_NAME[l]}
        </button>
      ))}
    </div>
  );
}
