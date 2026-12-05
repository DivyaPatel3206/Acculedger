import Link from "next/link";
import { Circle, CircleCheck, Mail, Send } from "lucide-react";

/**
 * Moments worth remembering (design spec, Phase 3). Celebrate quietly: a single tick that draws itself once beside the
 * month (400 ms; not at all with reduced motion), no confetti, no exclamation marks.
 */
export function AllClearMoment({ title, line, share, shareLabel }: { title: string; line: string; share: string; shareLabel: string }) {
  return (
    <section className="flex items-start gap-4 rounded-xl border border-[var(--ok-line)] bg-[var(--ok-bg)] p-4 md:p-6" aria-label={title}>
      <svg viewBox="0 0 40 40" width="40" height="40" className="shrink-0 text-[var(--ok)]" aria-hidden>
        <circle cx="20" cy="20" r="18" fill="none" stroke="currentColor" strokeWidth="2.5" opacity="0.35" />
        <path d="M12 20.5l5.5 5.5L28.5 14" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" className="al-tick" />
      </svg>
      <div className="min-w-0">
        <h2 className="text-[1.125rem] font-semibold">{title}</h2>
        <p className="text-[0.875rem] text-[var(--ink-2)]">{line}</p>
        <p className="mt-2 flex flex-wrap gap-x-4 text-[0.875rem]">
          <span className="sr-only">{shareLabel}:</span>
          <a className="inline-flex min-h-11 items-center gap-1.5 font-medium text-[var(--brand)] sm:min-h-8" href={`https://wa.me/?text=${encodeURIComponent(share)}`} target="_blank" rel="noopener noreferrer"><Send size={15} aria-hidden />{shareLabel} · WhatsApp</a>
          <a className="inline-flex min-h-11 items-center gap-1.5 font-medium text-[var(--brand)] sm:min-h-8" href={`mailto:?subject=${encodeURIComponent(title)}&body=${encodeURIComponent(share)}`}><Mail size={15} aria-hidden />Email</a>
        </p>
      </div>
    </section>
  );
}

export function StartChecklist({ title, items, doneLabel }: { title: string; items: { key: string; done: boolean; href: string; label: string }[]; doneLabel: string }) {
  const left = items.filter((i) => !i.done).length;
  return (
    <section aria-labelledby="start-h" className="rounded-xl border border-[var(--line)] bg-[var(--surface-0)] p-4 md:p-6">
      <div className="mb-2 flex items-baseline justify-between gap-2">
        <h2 id="start-h" className="text-[1.125rem] font-semibold">{title}</h2>
        <span className="text-[0.8125rem] text-[var(--muted)]">{items.length - left}/{items.length}</span>
      </div>
      <ul className="space-y-1">
        {items.map((i) => (
          <li key={i.key}>
            {i.done ? (
              <span className="flex min-h-11 items-center gap-3 text-[var(--muted)]"><CircleCheck size={20} className="shrink-0 text-[var(--ok)]" aria-hidden /><span className="line-through">{i.label}</span><span className="sr-only">({doneLabel})</span></span>
            ) : (
              <Link href={i.href} className="flex min-h-11 items-center gap-3 rounded-lg font-medium hover:text-[var(--brand)]"><Circle size={20} className="shrink-0 text-[var(--line-strong)]" aria-hidden />{i.label}<span aria-hidden className="ml-auto text-[var(--brand)]">→</span></Link>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
