import Link from "next/link";
import { CircleCheck, CircleDashed, CircleDot, CircleMinus, TriangleAlert } from "lucide-react";
import { cn } from "@/lib/utils";
import { shortDate } from "@/lib/format";
import type { StoryStep } from "@/lib/money-story";
import { ShareButton } from "@/components/forms/sync-forms";

/**
 * Money story (design spec, the signature component). Horizontal on desktop, a vertical list on phones.
 * Done steps are solid with a date, the current step is teal, a problem is red, future steps are outlined.
 * A step that needs the person shows its one action inline.
 */
const ICON = { done: CircleCheck, current: CircleDot, todo: CircleDashed, skipped: CircleMinus, problem: TriangleAlert } as const;
const TONE = {
  done: "bg-[var(--brand)] text-[var(--on-brand)] border-[var(--brand)]",
  current: "bg-[var(--brand-soft)] text-[var(--brand)] border-[var(--brand)]",
  problem: "bg-[var(--danger-bg)] text-[var(--danger)] border-[var(--danger)]",
  todo: "bg-[var(--surface-0)] text-[var(--muted)] border-[var(--line-strong)]",
  skipped: "bg-[var(--surface-1)] text-[var(--muted)] border-[var(--line)]",
} as const;
const WORD = { done: "Done", current: "Now", problem: "Needs you", todo: "Later", skipped: "Not needed" } as const;

export function MoneyStory({ steps, invoiceId, canLink, vertical = false, headingId = "story-h", recordHref = "#record-payment" }: { steps: StoryStep[]; invoiceId: string; canLink: boolean; vertical?: boolean; headingId?: string; recordHref?: string }) {
  // vertical: always a list (used in the 38.2% detail drawer, where six columns would not fit).
  const h = (cls: string) => (vertical ? "" : cls);
  return (
    <section aria-labelledby={headingId} className={vertical ? "rule" : "border border-[var(--line)] bg-[var(--surface-0)] p-4 md:p-5"}>
      <h2 id={headingId} className="text-[1rem] font-semibold leading-6">Money story</h2>
      <p className="text-[0.8125rem] text-[var(--muted)]">Where this bill is, from paper to tax return.</p>
      <ol className={cn("mt-4 grid grid-cols-1 gap-0", h("lg:grid-cols-6 lg:gap-2"))}>
        {steps.map((s, i) => {
          const I = ICON[s.state];
          const last = i === steps.length - 1;
          return (
            <li key={s.id} className={cn("relative flex gap-3 pb-5", h("lg:flex-col lg:gap-2 lg:pb-0"))} aria-current={s.state === "current" || s.state === "problem" ? "step" : undefined}>
              {/* connector: down on phones, across on desktop */}
              {!last && <span aria-hidden className={cn("absolute left-[15px] top-8 h-[calc(100%-2rem)] w-0.5", h("lg:left-8 lg:top-[15px] lg:h-0.5 lg:w-[calc(100%-1.5rem)]"), s.state === "done" ? "bg-[var(--brand)]" : "bg-[var(--line-strong)]")} />}
              <span className={cn("relative z-[1] grid h-8 w-8 shrink-0 place-items-center rounded-full border-2", TONE[s.state])}>
                <I size={16} strokeWidth={2} aria-hidden />
              </span>
              <div className="min-w-0 flex-1">
                <p className="font-medium leading-5">{s.title} <span className="sr-only">({WORD[s.state]})</span></p>
                {s.date && <p className="text-[0.8125rem] text-[var(--ink-2)]">{shortDate(s.date)}</p>}
                <p className={cn("text-[0.8125rem] leading-[1.125rem]", s.state === "problem" ? "text-[var(--danger)]" : "text-[var(--muted)]")}>{s.detail}</p>
                {s.action && (
                  <div className="mt-2">
                    {s.action.kind === "share" ? <ShareButton invoiceId={invoiceId} canLink={canLink} />
                      : s.action.kind === "record_payment" ? <a href={recordHref} className="inline-flex min-h-11 items-center bg-[var(--brand)] px-3 text-[0.8125rem] font-medium text-[var(--on-brand)] hover:bg-[var(--brand-hover)] sm:min-h-9">{s.action.label}</a>
                      : <Link href={s.action.href ?? "#"} className="inline-flex min-h-11 items-center text-[0.8125rem] font-medium text-[var(--brand)] underline-offset-2 hover:underline sm:min-h-9">{s.action.label} →</Link>}
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
