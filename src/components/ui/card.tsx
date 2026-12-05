import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { cn } from "@/lib/utils";

/** Card: the one surface for grouped content. Padding 16 on phones, 24 from md. */
export function Card({ className, as: As = "section", ...p }: React.HTMLAttributes<HTMLElement> & { as?: "section" | "div" | "li" | "article" }) {
  return <As className={cn("border border-[var(--line)] bg-[var(--surface-0)] p-4 md:p-gr-4", className)} {...p} />;
}
export function CardHeader({ title, action, sub, id }: { title: React.ReactNode; action?: React.ReactNode; sub?: React.ReactNode; id?: string }) {
  return (
    <div className="mb-4 flex flex-wrap items-start justify-between gap-2">
      <div>
        <h2 id={id} className="text-[1rem] font-semibold leading-6">{title}</h2>
        {sub && <p className="text-[0.8125rem] leading-[1.125rem] text-[var(--muted)]">{sub}</p>}
      </div>
      {action}
    </div>
  );
}

/** Summary figure: a label, one big number in tabular figures, one line of context, one optional link. Figures sit in a
 *  ruled strip (see Numbers): a hairline between them, never a box around each. */
const cell = "block border-b border-[var(--line)] p-4 last:border-b-0 md:border-b-0 md:border-l md:p-gr-4 md:first:border-l-0";
export function SummaryCard({ label, value, context, href, linkLabel }: { label: string; value: string; context?: React.ReactNode; href?: string; linkLabel?: string }) {
  const body = (
    <>
      <p className="kicker">{label}</p>
      <p className="figure mt-gr-2 text-[1.75rem] font-medium leading-[2.25rem] sm:text-[2rem] sm:leading-[2.5rem]">{value}</p>
      {context && <p className="mt-1 text-[0.8125rem] leading-[1.125rem] text-[var(--muted)]">{context}</p>}
      {href && <p className="mt-2 inline-flex min-h-8 items-center gap-1 text-[0.8125rem] font-medium text-[var(--brand)]">{linkLabel ?? "See entries"} <ArrowRight size={14} aria-hidden /></p>}
    </>
  );
  return href ? (
    <Link href={href} className={cell + " transition-colors hover:bg-[var(--surface-1)]"}>{body}</Link>
  ) : (
    <div className={cell}>{body}</div>
  );
}

/** Attention card: coloured left rule, the problem in one sentence, one action (design spec). */
export function AttentionItem({ tone, title, line, href, action }: { tone: "warn" | "danger"; title: string; line: string; href: string; action: string }) {
  return (
    <li className={cn("flex flex-wrap items-center justify-between gap-3 border-b border-[var(--line)] border-l-2 bg-[var(--surface-0)] py-gr-3 pl-gr-3 pr-gr-3", tone === "danger" ? "border-l-[var(--danger)]" : "border-l-[var(--warn-line)]")}>
      <div className="min-w-0">
        <p className="font-semibold">{title}</p>
        <p className="text-[0.8125rem] text-[var(--ink-2)]">{line}</p>
      </div>
      <Link href={href} className="inline-flex min-h-10 items-center border border-[var(--line-strong)] px-3 text-[0.8125rem] font-medium hover:border-[var(--ink)] hover:text-[var(--ink)]">{action}</Link>
    </li>
  );
}
