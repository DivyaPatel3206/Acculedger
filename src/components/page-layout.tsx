import Link from "next/link";
import { cn } from "@/lib/utils";
import { AttentionItem } from "@/components/ui/card";
import { AllClear } from "@/components/states";

/**
 * The three layers every page follows (design spec): where do I stand → what needs me → details.
 * These pieces keep the shape identical from page to page.
 */
export function PageHeader({ title, sub, action, crumbs, kicker, editorial }: { title: string; sub?: React.ReactNode; action?: { label: string; href: string } | React.ReactNode; crumbs?: { label: string; href: string }[]; kicker?: string; editorial?: boolean }) {
  const a = action && typeof action === "object" && "href" in (action as object) ? (action as { label: string; href: string }) : null;
  return (
    <header className="space-y-1 border-b border-[var(--line)] pb-gr-4">
      {kicker && <p className="kicker">{kicker}</p>}
      {crumbs && crumbs.length > 0 && (
        <nav aria-label="Breadcrumb" className="text-[0.8125rem]">
          {crumbs.map((c) => <span key={c.href}><Link href={c.href} className="inline-flex min-h-11 items-center font-medium text-[var(--brand)] sm:min-h-8">{c.label}</Link><span className="px-1.5 text-[var(--muted)]" aria-hidden>›</span></span>)}
        </nav>
      )}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className={editorial ? "editorial text-[2.125rem] leading-[2.5rem] sm:text-[2.625rem] sm:leading-[2.875rem]" : "text-[1.625rem] font-semibold leading-8 tracking-[-0.015em]"}>{title}</h1>
          {sub && <p className="mt-1 max-w-[61.8ch] text-[0.9375rem] text-[var(--ink-2)]">{sub}</p>}
        </div>
        {a ? <Link href={a.href} className="inline-flex min-h-11 items-center bg-[var(--brand)] px-4 font-medium text-[var(--on-brand)] hover:bg-[var(--brand-hover)] sm:min-h-10">{a.label}</Link> : (action as React.ReactNode) ?? null}
      </div>
    </header>
  );
}

export function Layer({ title, id, children, className, sub }: { title?: string; id: string; children: React.ReactNode; className?: string; sub?: React.ReactNode }) {
  return (
    <section aria-labelledby={title ? id : undefined} aria-label={title ? undefined : id} className={cn("space-y-3", className)}>
      {title && <div className="rule"><h2 id={id} className="text-[1rem] font-semibold leading-6">{title}</h2>{sub && <p className="text-[0.8125rem] text-[var(--muted)]">{sub}</p>}</div>}
      {children}
    </section>
  );
}

export function Numbers({ children }: { children: React.ReactNode }) {
  return <div className="grid grid-cols-1 border-b border-t-2 border-b-[var(--line)] border-t-[var(--ink)] bg-[var(--surface-0)] md:grid-cols-3">{children}</div>;
}

export type Need = { tone: "warn" | "danger"; title: string; line: string; href: string; action: string };
/** At most three, most urgent first (caller orders them); the rest behind "See N more"; none → all clear. */
export function Needs({ needs, clearTitle, clearLine }: { needs: Need[]; clearTitle?: string; clearLine: string }) {
  if (!needs.length) return <AllClear title={clearTitle} line={clearLine} />;
  const [shown, rest] = [needs.slice(0, 3), needs.slice(3)];
  return (
    <div className="space-y-3">
      <ul className="space-y-3">{shown.map((n) => <AttentionItem key={n.title} {...n} />)}</ul>
      {rest.length > 0 && (
        <details>
          <summary className="inline-flex min-h-11 cursor-pointer items-center text-[0.875rem] font-medium">See {rest.length} more</summary>
          <ul className="mt-3 space-y-3">{rest.map((n) => <AttentionItem key={n.title} {...n} />)}</ul>
        </details>
      )}
    </div>
  );
}

/** Filters in one row (design spec). Plain links, so the choice is in the address and survives a reload. */
export function FilterRow({ label, options }: { label: string; options: { label: string; href: string; count?: number; active: boolean }[] }) {
  return (
    <nav aria-label={label} className="-mx-1 flex gap-gr-4 overflow-x-auto border-b border-[var(--line)] px-1">
      {options.map((o) => (
        <Link key={o.href} href={o.href} aria-current={o.active ? "page" : undefined}
          className={cn("inline-flex min-h-11 shrink-0 items-center gap-1.5 border-b-2 px-1 text-[0.875rem] font-medium sm:min-h-9",
            o.active ? "border-[var(--ink)] text-[var(--ink)]" : "border-transparent text-[var(--ink-2)] hover:border-[var(--line-strong)] hover:text-[var(--ink)]")}>
          {o.label}{o.count != null && <span className="figure text-[0.75rem] text-[var(--muted)]">{o.count}</span>}
        </Link>
      ))}
    </nav>
  );
}

/** Everything else the page had before, kept but folded away. */
export function MoreDetails({ title, sub, children, open }: { title: string; sub?: string; children: React.ReactNode; open?: boolean }) {
  return (
    <details open={open} className="group border-y border-[var(--line)]">
      <summary className="flex min-h-14 cursor-pointer flex-wrap items-center justify-between gap-x-3 px-1 font-medium">
        {title}{sub && <span className="text-[0.8125rem] font-normal text-[var(--muted)]">{sub}</span>}
      </summary>
      <div className="space-y-6 border-t border-[var(--line)] py-gr-4">{children}</div>
    </details>
  );
}

/**
 * Golden-ratio composition (docs/ui-theme.md): a main canvas (61.8%) and a context column (38.2%) with a hairline
 * margin rule. One column below 1024 px, main first. Use Even where a side-by-side comparison is the task.
 */
export function GoldenSplit({ main, side, flip, className, sideLabel }: { main: React.ReactNode; side: React.ReactNode; flip?: boolean; className?: string; sideLabel?: string }) {
  return (
    <div className={cn("gr-split", className)} data-flip={flip ? "" : undefined}>
      <div className="min-w-0 space-y-gr-5">{main}</div>
      <aside aria-label={sideLabel ?? "Context"} className="gr-margin min-w-0 space-y-gr-5">{side}</aside>
    </div>
  );
}
export function Even({ left, right, className }: { left: React.ReactNode; right: React.ReactNode; className?: string }) {
  return <div className={cn("gr-even", className)}><div className="min-w-0">{left}</div><div className="min-w-0">{right}</div></div>;
}
/** A kicker over a section: "02 / What needs you". */
export function Kicker({ no, children }: { no?: string; children: React.ReactNode }) {
  return <p className="kicker">{no && <span className="figure mr-2 text-[var(--ink)]">{no}</span>}{children}</p>;
}
