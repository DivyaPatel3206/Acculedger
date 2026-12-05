"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Bell, LogOut, Menu, X } from "lucide-react";
import { GROUPS, NAV, hrefFor } from "@/config/nav";
import { cn } from "@/lib/utils";

/** The six destinations shown in the bar; everything else lives in the "All sections" drawer. */
const PRIMARY = ["overview", "sales", "purchases", "payments", "insights", "audit-intelligence"];
const SHORT: Record<string, string> = {
  overview: "Dashboard",
  sales: "Sales",
  purchases: "Purchases",
  payments: "Payments",
  insights: "Insights",
  "audit-intelligence": "Audit",
};

const isActive = (path: string, href: string) => (href === "/" ? path === "/" : path.startsWith(href));

import { Logo } from "./brand-mark";
export { Logo };

export function TopNav({
  account,
  unread,
  signOut,
}: {
  account: { email: string; detail: string };
  unread: number;
  signOut: () => Promise<void>;
}) {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => setOpen(false), [path]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    panel.current?.querySelector<HTMLElement>("a,button")?.focus();
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
  const [user, domain] = account.email.split("@");
  const shortEmail = user && user.length > 10 ? `${user.slice(0, 6)}…${user.slice(-2)}@${domain}` : account.email;

  return (
    <header className="sticky top-0 z-40 border-b border-[var(--line)] bg-[rgba(11,14,16,0.82)] backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-[1440px] items-center gap-6 px-4 lg:px-8">
        <Link href="/" className="shrink-0 rounded-lg focus-visible:outline-2 focus-visible:outline-[var(--accent)]">
          <Logo />
        </Link>
        <nav aria-label="Primary" className="hidden h-full items-stretch gap-1 lg:flex">
          {PRIMARY.map((slug) => {
            const href = hrefFor(slug);
            const active = isActive(path, href);
            return (
              <Link
                key={slug}
                href={href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "relative flex items-center px-3 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-[var(--accent)]",
                  active ? "text-[var(--ink)]" : "text-[var(--muted)] hover:text-[var(--ink)]",
                )}
              >
                {SHORT[slug]}
                {active && (
                  <span aria-hidden className="absolute inset-x-3 bottom-0 h-0.5 rounded-full bg-[var(--accent)] shadow-[0_-4px_14px_var(--accent)]" />
                )}
              </Link>
            );
          })}
        </nav>
        <div className="ml-auto flex items-center gap-2">
          <Link
            href="/notifications"
            className="relative inline-flex h-10 w-10 items-center justify-center rounded-full border border-[var(--line-strong)] text-[var(--muted)] hover:text-[var(--ink)]"
            aria-label={unread > 0 ? `Notifications, ${unread} unread` : "Notifications"}
          >
            <Bell size={17} aria-hidden />
            {unread > 0 && (
              <span className="absolute -right-0.5 -top-0.5 min-w-4 rounded-full bg-[var(--accent)] px-1 text-center text-[10px] font-semibold leading-4 text-[var(--accent-ink)]">
                {unread > 99 ? "99+" : unread}
              </span>
            )}
          </Link>
          <span
            className="hidden h-10 items-center rounded-full border border-[var(--line-strong)] px-4 text-sm sm:inline-flex"
            title={`${account.email} · ${account.detail}`}
          >
            {shortEmail}
          </span>
          <button
            type="button"
            aria-expanded={open}
            aria-controls="all-sections"
            onClick={() => setOpen((o) => !o)}
            className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-[var(--line-strong)] hover:border-[var(--accent)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
          >
            {open ? <X size={18} aria-hidden /> : <Menu size={18} aria-hidden />}
            <span className="sr-only">{open ? "Close all sections" : "All sections"}</span>
          </button>
        </div>
      </div>

      {open && (
        <>
          <div className="fixed inset-0 top-16 z-40 bg-black/50" aria-hidden onClick={() => setOpen(false)} />
          <div
            id="all-sections"
            ref={panel}
            role="dialog"
            aria-label="All sections"
            className="panel fixed right-3 top-[4.5rem] z-50 max-h-[calc(100vh-6rem)] w-[min(92vw,640px)] overflow-y-auto p-5 shadow-2xl"
          >
            <div className="mb-4 flex items-center justify-between gap-3 border-b border-[var(--line)] pb-3 text-sm">
              <span className="min-w-0 truncate text-[var(--muted)]">
                {account.email} · {account.detail}
              </span>
              <form action={signOut}>
                <button type="submit" className="inline-flex items-center gap-1.5 rounded-full border border-[var(--line-strong)] px-3 py-1.5 hover:border-[var(--accent)]">
                  <LogOut size={14} aria-hidden /> Sign out
                </button>
              </form>
            </div>
            <div className="grid gap-5 sm:grid-cols-2">
              {GROUPS.map((g) => (
                <section key={g} aria-label={g}>
                  <p className="mb-1.5 text-[11px] font-medium uppercase tracking-[0.14em] text-[var(--muted)]">{g}</p>
                  <ul className="space-y-0.5">
                    {NAV.filter((n) => n.group === g).map((n) => {
                      const href = hrefFor(n.slug);
                      const active = isActive(path, href);
                      return (
                        <li key={n.slug}>
                          <Link
                            href={href}
                            aria-current={active ? "page" : undefined}
                            className={cn(
                              "block rounded-lg px-2.5 py-1.5 text-sm",
                              active ? "bg-[var(--accent-soft)] text-[var(--accent-strong)]" : "hover:bg-[var(--surface)]",
                            )}
                          >
                            {n.label}
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              ))}
            </div>
          </div>
        </>
      )}
    </header>
  );
}
