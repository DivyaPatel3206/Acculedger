"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  ArrowLeftRight, Bell, BookOpen, CalendarDays, Coins, FileText, Fingerprint, House, LogOut, Menu, MessageSquare, Monitor, Moon,
  Network, Package, PanelLeftClose, PanelLeftOpen, Percent, PiggyBank, ScanLine, Settings, ShieldCheck, ShoppingCart, Sun,
  TrendingUp, Users, Wallet, X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { BrandTile, Logo } from "./brand-mark";
import { applyTheme, currentTheme, SIDEBAR_KEY, SIDEBAR_W_KEY, type ThemeChoice } from "./theme";
import { SearchEverywhere } from "./search-everywhere";
import { useT } from "@/i18n/client";

/** Section names in the person's language; keys are the English names (messages: shell.nav). */
function useNav() { const t = useT(); return { t, nav: (l: string) => t(`shell.nav.${l}`) }; }

/**
 * App shell (Swiss editorial redesign): a permanent numbered index rail on desktops ("AccuLedger / Index", 01, 02 …,
 * collapsible to the numbers alone) and, on phones, a bottom bar with the four daily places (Home, Bills, Money, More).
 * The Financial Calendar is section 02. Every existing section keeps a place; nothing is removed.
 */
type Item = { href: string; label: string; icon: typeof House; tag?: string };
const MAIN: Item[] = [
  { href: "/", label: "Home", icon: House },
  { href: "/calendar", label: "Calendar", icon: CalendarDays, tag: "new" },
  { href: "/ocr-upload", label: "Bills", icon: ScanLine },
  { href: "/sales", label: "Sales", icon: FileText },
  { href: "/purchases", label: "Purchases", icon: ShoppingCart },
  { href: "/payments", label: "Payments", icon: Wallet },
  { href: "/gst-reports", label: "GST", icon: Percent },
  { href: "/parties", label: "Parties", icon: Users },
  { href: "/products", label: "Products", icon: Package },
  { href: "/insights", label: "Insights", icon: TrendingUp },
  { href: "/assistant", label: "Assistant", icon: MessageSquare },
];
const MORE: Item[] = [
  { href: "/ledger", label: "Ledger", icon: BookOpen },
  { href: "/transactions", label: "Transactions", icon: ArrowLeftRight },
  { href: "/audit-intelligence", label: "Audit", icon: ShieldCheck },
  { href: "/auditor", label: "Auditor view", icon: Network },
  { href: "/passport", label: "Passport", icon: Fingerprint },
  { href: "/funding", label: "Funding (simulation)", icon: Coins },
  { href: "/investments", label: "Investments (simulation)", icon: PiggyBank },
];
const SETTINGS: Item = { href: "/admin", label: "Settings", icon: Settings };
const BOTTOM: Item[] = [MAIN[0], MAIN[2], { href: "/payments", label: "Money", icon: Wallet }];
/** Index numbers of the rail, in order: 01 Home, 02 Calendar, 03 Bills … (settings stays unnumbered). */
const NUMBER = new Map([...MAIN, ...MORE].map((i, n) => [i.href, String(n + 1).padStart(2, "0")]));

const isActive = (path: string, href: string) => (href === "/" ? path === "/" : path === href || path.startsWith(`${href}/`));

type Account = { email: string; detail: string };

export function AppShell({ account, unread, signOut, children }: { account: Account; unread: number; signOut: () => Promise<void>; children: React.ReactNode }) {
  const path = usePathname();
  const { t } = useNav();
  const [more, setMore] = useState(false);
  useEffect(() => setMore(false), [path]);
  return (
    <div className="min-h-screen lg:grid lg:grid-cols-[var(--sidebar-w)_minmax(0,1fr)]">
      <Sidebar path={path} />
      <div className="flex min-h-screen min-w-0 flex-col">
        <TopBar account={account} unread={unread} signOut={signOut} />
        <main id="content" className="al-enter mx-auto w-full max-w-[1320px] flex-1 px-4 pb-28 pt-5 md:px-6 lg:px-8 lg:pb-12 lg:pt-8">
          {children}
        </main>
        <footer className="mx-auto hidden w-full max-w-[1320px] px-8 pb-8 text-[0.75rem] text-[var(--muted)] lg:block">
          {t("shell.logged")} <Link href="/audit-intelligence" className="font-medium text-[var(--brand)] underline-offset-2 hover:underline">{t("shell.seeTrail")}</Link>
        </footer>
      </div>
      <BottomBar path={path} onMore={() => setMore(true)} unread={unread} />
      {more && <MoreSheet path={path} account={account} signOut={signOut} onClose={() => setMore(false)} />}
    </div>
  );
}

function NavLink({ item, path, compact }: { item: Item; path: string; compact?: boolean }) {
  const active = isActive(path, item.href);
  const { t, nav } = useNav();
  const no = NUMBER.get(item.href);
  return (
    <Link
      href={item.href}
      aria-current={active ? "page" : undefined}
      title={compact ? nav(item.label) : undefined}
      aria-label={nav(item.label)}
      className={cn(
        "group relative flex min-h-10 items-baseline gap-3 border-l-2 py-2 pl-3 pr-2 text-[0.875rem] transition-colors",
        active ? "border-[var(--ink)] font-semibold text-[var(--ink)]" : "border-transparent text-[var(--ink-2)] hover:border-[var(--line-strong)] hover:text-[var(--ink)]",
      )}
    >
      <span className={cn("figure al-side-no w-6 shrink-0 text-[0.75rem]", active ? "text-[var(--ink)]" : "text-[var(--muted)]")} aria-hidden>{no ?? "··"}</span>
      <span className="al-side-label min-w-0 flex-1 truncate">{nav(item.label)}</span>
      {item.tag && <span className="al-side-label micro shrink-0 border border-[var(--line-strong)] px-1 py-px text-[var(--ink-2)]">{t(`shell.${item.tag}`)}</span>}
    </Link>
  );
}

/** Rail width: 72 px (numbers only) to 360 px. Below 140 px the rail shows numbers only. */
const RAIL_MIN = 72, RAIL_MAX = 360, RAIL_OPEN = 248, RAIL_COLLAPSE_AT = 140;
function setRail(w: number, save: boolean) {
  const d = document.documentElement;
  const width = Math.round(Math.min(RAIL_MAX, Math.max(RAIL_MIN, w)));
  const collapsed = width < RAIL_COLLAPSE_AT;
  d.style.setProperty("--sidebar-w", `${collapsed ? RAIL_MIN : width}px`);
  if (collapsed) d.setAttribute("data-sidebar", "collapsed"); else d.removeAttribute("data-sidebar");
  if (save) try {
    localStorage.setItem(SIDEBAR_KEY, collapsed ? "collapsed" : "open");
    if (!collapsed) localStorage.setItem(SIDEBAR_W_KEY, String(width));
  } catch { /* private mode */ }
  return collapsed ? RAIL_MIN : width;
}
const railWidth = () => parseInt(getComputedStyle(document.documentElement).getPropertyValue("--sidebar-w"), 10) || RAIL_OPEN;
const savedOpenWidth = () => { try { return Number(localStorage.getItem(SIDEBAR_W_KEY)) || RAIL_OPEN; } catch { return RAIL_OPEN; } };

function Sidebar({ path }: { path: string }) {
  const { t } = useNav();
  const [w, setW] = useState(RAIL_OPEN);
  useEffect(() => setW(railWidth()), []);
  const toggle = () => setW(setRail(document.documentElement.getAttribute("data-sidebar") === "collapsed" ? savedOpenWidth() : RAIL_MIN, true));
  // Drag the right edge to stretch or shrink the rail; double-click it to collapse or open; arrow keys move it by 16 px.
  const drag = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const handle = e.currentTarget, startX = e.clientX, startW = railWidth();
    handle.setPointerCapture(e.pointerId);
    document.documentElement.classList.add("al-resizing");
    const move = (ev: PointerEvent) => setW(setRail(startW + ev.clientX - startX, false));
    const up = (ev: PointerEvent) => {
      setW(setRail(startW + ev.clientX - startX, true));
      document.documentElement.classList.remove("al-resizing");
      handle.removeEventListener("pointermove", move); handle.removeEventListener("pointerup", up); handle.removeEventListener("pointercancel", up);
    };
    handle.addEventListener("pointermove", move); handle.addEventListener("pointerup", up); handle.addEventListener("pointercancel", up);
  };
  const keys = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 48 : 16;
    if (e.key === "ArrowRight") { e.preventDefault(); setW(setRail(railWidth() + step, true)); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); setW(setRail(railWidth() - step, true)); }
    else if (e.key === "Home") { e.preventDefault(); setW(setRail(RAIL_MIN, true)); }
    else if (e.key === "End") { e.preventDefault(); setW(setRail(RAIL_MAX, true)); }
    else if (e.key === "Enter") { e.preventDefault(); toggle(); }
  };
  return (
    <aside aria-label="Sections" className="al-sidebar sticky top-0 hidden h-screen flex-col border-r border-[var(--line)] bg-[var(--bg)] lg:flex">
      <div className="flex h-16 shrink-0 items-center justify-between gap-2 px-4">
        <Link href="/" className="al-side-label min-w-0"><Logo size={30} /></Link>
        <Link href="/" className="al-side-icon hidden" aria-label="AccuLedger home"><BrandTile size={30} /></Link>
        <button type="button" onClick={toggle} className="al-side-label grid h-9 w-9 shrink-0 place-items-center text-[var(--muted)] hover:bg-[var(--surface-1)] hover:text-[var(--ink)]" aria-label="Shrink the menu to numbers" title="Shrink the menu">
          <PanelLeftClose size={18} aria-hidden />
        </button>
      </div>
      {/* When shrunk, the open button sits at the top, so it is always on screen. */}
      <button type="button" onClick={toggle} className="al-side-icon mx-auto mb-1 hidden h-9 w-9 shrink-0 place-items-center border border-[var(--line-strong)] text-[var(--ink-2)] hover:bg-[var(--surface-1)] hover:text-[var(--ink)]" aria-label="Open the menu" title="Open the menu">
        <PanelLeftOpen size={18} aria-hidden />
      </button>
      <p className="al-side-label kicker mx-4 border-t-2 border-[var(--ink)] pt-2">{t("shell.index")}</p>
      <nav aria-label="Primary" className="flex-1 overflow-y-auto px-2 py-2">
        {MAIN.map((i) => <NavLink key={i.href} item={i} path={path} />)}
        <p className="al-side-label kicker mx-2 mt-5 border-t border-[var(--line)] pb-1 pt-2">{t("shell.more")}</p>
        <hr className="al-side-icon my-3 hidden border-[var(--line)]" />
        {MORE.map((i) => <NavLink key={i.href} item={i} path={path} />)}
      </nav>
      <div className="shrink-0 space-y-0.5 border-t border-[var(--line)] px-2 py-3">
        <NavLink item={SETTINGS} path={path} />
      </div>
      <div role="separator" aria-orientation="vertical" aria-label="Menu width: drag, or use the arrow keys" aria-valuemin={RAIL_MIN} aria-valuemax={RAIL_MAX} aria-valuenow={w} tabIndex={0}
        onPointerDown={drag} onKeyDown={keys} onDoubleClick={toggle} title="Drag to stretch or shrink the menu. Double-click to open or shrink it."
        className="al-rail-handle absolute inset-y-0 -right-1.5 z-10 w-3 cursor-col-resize touch-none focus-visible:outline-none" />
    </aside>
  );
}

function TopBar({ account, unread, signOut }: { account: Account; unread: number; signOut: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => { if (e instanceof KeyboardEvent ? e.key === "Escape" : !box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", close); document.addEventListener("keydown", close);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", close); };
  }, [open]);
  const initial = (account.email.match(/[A-Za-z0-9]/)?.[0] ?? "?").toUpperCase();
  return (
    <header className="sticky top-0 z-30 border-b border-[var(--line)] bg-[color-mix(in_srgb,var(--bg)_92%,transparent)] backdrop-blur-md">
      <div className="mx-auto flex h-14 max-w-[1320px] items-center gap-3 px-4 md:px-6 lg:h-16 lg:px-8">
        <Link href="/" className="inline-flex min-h-11 items-center rounded-lg lg:hidden"><Logo size={30} /></Link>
        <div className="ml-auto flex items-center gap-2">
          <SearchEverywhere />
          <Link href="/notifications" className="relative grid h-11 w-11 place-items-center text-[var(--ink-2)] hover:bg-[var(--surface-1)] hover:text-[var(--ink)] sm:h-10 sm:w-10" aria-label={unread > 0 ? `Alerts, ${unread} unread` : "Alerts"}>
            <Bell size={20} strokeWidth={1.75} aria-hidden />
            {unread > 0 && <span className="absolute right-1 top-1 min-w-[1.1rem] rounded-full bg-[var(--danger)] px-1 text-center text-[0.6875rem] font-semibold leading-[1.1rem] text-[var(--on-danger)]">{unread > 99 ? "99+" : unread}</span>}
          </Link>
          <div ref={box} className="relative">
            <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-haspopup="menu" className="flex h-11 items-center gap-2 border border-[var(--line)] bg-[var(--surface-0)] pl-1 pr-3 hover:border-[var(--line-strong)] sm:h-10" aria-label="Account and settings">
              <span className="grid h-8 w-8 place-items-center bg-[var(--deep)] text-[0.8125rem] font-semibold text-[var(--on-deep)]" aria-hidden>{initial}</span>
              <span className="hidden max-w-[12rem] truncate text-[0.8125rem] sm:inline">{account.email}</span>
            </button>
            {open && <AccountMenu account={account} signOut={signOut} />}
          </div>
        </div>
      </div>
    </header>
  );
}

function ThemeSwitch() {
  const { t: tr } = useNav();
  const [t, setT] = useState<ThemeChoice>("system");
  useEffect(() => setT(currentTheme()), []);
  const opts: { v: ThemeChoice; icon: typeof Sun }[] = [{ v: "system", icon: Monitor }, { v: "light", icon: Sun }, { v: "dark", icon: Moon }];
  return (
    <div role="radiogroup" aria-label={tr("shell.theme.label")} className="grid grid-cols-3 gap-1 rounded-lg bg-[var(--surface-1)] p-1">
      {opts.map(({ v, icon: I }) => (
        <button key={v} type="button" role="radio" aria-checked={t === v} onClick={() => { applyTheme(v); setT(v); }}
          className={cn("flex min-h-9 items-center justify-center gap-1.5 rounded-md text-[0.8125rem]", t === v ? "bg-[var(--surface-0)] font-medium shadow-sm" : "text-[var(--ink-2)] hover:text-[var(--ink)]")}>
          <I size={15} aria-hidden />{tr(`shell.theme.${v}`)}
        </button>
      ))}
    </div>
  );
}

function AccountMenu({ account, signOut }: { account: Account; signOut: () => Promise<void> }) {
  const { t } = useNav();
  return (
    <div role="menu" className="al-rise float absolute right-0 top-[calc(100%+8px)] z-50 w-72 rounded-xl border border-[var(--line)] bg-[var(--surface-0)] p-3">
      <p className="truncate font-medium">{account.email}</p>
      <p className="mb-3 truncate text-[0.8125rem] capitalize text-[var(--muted)]">{account.detail}</p>
      <ThemeSwitch />
      <div className="mt-3 space-y-0.5 border-t border-[var(--line)] pt-2">
        <Link role="menuitem" href="/admin" className="flex min-h-10 items-center gap-2 rounded-lg px-2 text-[0.875rem] hover:bg-[var(--surface-1)]"><Settings size={16} aria-hidden /> {t("shell.nav.Settings")}</Link>
        <form action={signOut}>
          <button role="menuitem" type="submit" className="flex min-h-10 w-full items-center gap-2 rounded-lg px-2 text-left text-[0.875rem] hover:bg-[var(--surface-1)]"><LogOut size={16} aria-hidden /> {t("shell.signOut")}</button>
        </form>
      </div>
    </div>
  );
}

function BottomBar({ path, onMore, unread }: { path: string; onMore: () => void; unread: number }) {
  const { t, nav } = useNav();
  return (
    <nav aria-label="Main" className="float fixed inset-x-0 bottom-0 z-40 border-t border-[var(--line)] bg-[var(--surface-0)] pb-[env(safe-area-inset-bottom)] lg:hidden">
      <ul className="mx-auto grid max-w-md grid-cols-4">
        {BOTTOM.map((i) => {
          const active = i.href === "/payments" ? path.startsWith("/payments") : isActive(path, i.href), I = i.icon;
          return (
            <li key={i.label}>
              <Link href={i.href} aria-current={active ? "page" : undefined} className={cn("flex min-h-16 flex-col items-center justify-center gap-1 text-[0.75rem]", active ? "font-semibold text-[var(--brand)]" : "text-[var(--ink-2)]")}>
                <I size={22} strokeWidth={active ? 2 : 1.75} aria-hidden />{nav(i.label)}
              </Link>
            </li>
          );
        })}
        <li>
          <button type="button" onClick={onMore} className="flex min-h-16 w-full flex-col items-center justify-center gap-1 text-[0.75rem] text-[var(--ink-2)]" aria-label={`More sections${unread ? `, ${unread} alerts` : ""}`}>
            <Menu size={22} strokeWidth={1.75} aria-hidden />{t("shell.more")}
          </button>
        </li>
      </ul>
    </nav>
  );
}

function MoreSheet({ path, account, signOut, onClose }: { path: string; account: Account; signOut: () => Promise<void>; onClose: () => void }) {
  const sheet = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", k);
    sheet.current?.querySelector<HTMLElement>("button,a")?.focus();
    return () => document.removeEventListener("keydown", k);
  }, [onClose]);
  const onBar = new Set(BOTTOM.map((b) => b.href));
  const items = [...MAIN.filter((i) => !onBar.has(i.href)), ...MORE, SETTINGS];
  const { t, nav } = useNav();
  return (
    <div className="fixed inset-0 z-50 lg:hidden" role="dialog" aria-modal="true" aria-label="All sections">
      <div className="absolute inset-0 bg-[var(--scrim)]" onClick={onClose} aria-hidden />
      <div ref={sheet} className="al-rise absolute inset-x-0 bottom-0 max-h-[85vh] overflow-y-auto border-t-2 border-[var(--ink)] bg-[var(--bg)] p-4 pb-[calc(1rem+env(safe-area-inset-bottom))]">
        <div className="mb-3 flex items-center justify-between">
          <p className="kicker">{t("shell.index")}</p>
          <button type="button" onClick={onClose} className="grid h-11 w-11 place-items-center hover:bg-[var(--surface-1)]" aria-label="Close"><X size={20} aria-hidden /></button>
        </div>
        <ul className="grid grid-cols-3 gap-2">
          {items.map((i) => {
            const I = i.icon, active = isActive(path, i.href);
            return (
              <li key={i.href}>
                <Link href={i.href} aria-current={active ? "page" : undefined} className={cn("flex min-h-20 flex-col justify-between gap-1.5 border-t p-2 text-[0.8125rem] leading-tight", active ? "border-t-2 border-[var(--ink)] font-semibold text-[var(--ink)]" : "border-[var(--line)] text-[var(--ink-2)]")}>
                  <span className="figure text-[0.75rem] text-[var(--muted)]" aria-hidden>{NUMBER.get(i.href) ?? "··"}</span><I size={18} strokeWidth={1.75} aria-hidden />{nav(i.label)}
                </Link>
              </li>
            );
          })}
        </ul>
        <div className="mt-4 rounded-xl bg-[var(--surface-1)] p-3">
          <p className="truncate text-[0.8125rem]">{account.email}</p>
          <div className="mt-2"><ThemeSwitch /></div>
          <form action={signOut} className="mt-2">
            <button type="submit" className="flex min-h-11 w-full items-center justify-center gap-2 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-0)] text-[0.875rem]"><LogOut size={16} aria-hidden /> {t("shell.signOut")}</button>
          </form>
        </div>
      </div>
    </div>
  );
}


