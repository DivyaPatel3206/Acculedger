import { cn } from "@/lib/utils";
import { CATEGORIES, CATEGORY_LABEL, STATE_LABEL, type Category, type EventState } from "@/lib/calendar";

/**
 * Restrained event markers (Swiss editorial calendar): the category is a small shape, not a colour block, so it reads
 * in print, in both themes and for colour-blind people. The state changes only the ink: overdue is editorial crimson,
 * predicted is an outline, done is muted. Every marker sits next to words; it never carries meaning alone.
 */
const SHAPE: Record<Category, (filled: boolean) => React.ReactNode> = {
  INVOICE: (f) => <rect x="1.5" y="1.5" width="7" height="7" fill={f ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.2" />,
  PAYMENT: (f) => <circle cx="5" cy="5" r="3.6" fill={f ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.2" />,
  COMPLIANCE: (f) => <path d="M5 0.9 9.1 5 5 9.1 0.9 5Z" fill={f ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.2" />,
  RECONCILIATION: () => <><circle cx="3.6" cy="5" r="2.7" fill="none" stroke="currentColor" strokeWidth="1.2" /><circle cx="6.4" cy="5" r="2.7" fill="none" stroke="currentColor" strokeWidth="1.2" /></>,
  ACTIVITY: (f) => <path d="M1 5h8" stroke="currentColor" strokeWidth={f ? 2.4 : 1.2} />,
};
export const stateInk = (s: EventState) => (s === "OVERDUE" ? "text-[var(--danger)]" : s === "DONE" ? "text-[var(--muted)]" : s === "PREDICTED" ? "text-[var(--ink-2)]" : "text-[var(--ink)]");

export function EventMark({ category, state, className }: { category: Category; state: EventState; className?: string }) {
  return (
    <svg viewBox="0 0 10 10" width="10" height="10" aria-hidden focusable="false" className={cn("inline-block shrink-0", stateInk(state), className)}>
      {SHAPE[category](state !== "PREDICTED" && state !== "DONE")}
    </svg>
  );
}

export function Legend() {
  const states: EventState[] = ["SCHEDULED", "OVERDUE", "PREDICTED", "CONFIRMED", "DONE"];
  return (
    <div className="space-y-gr-2 text-[0.8125rem]">
      <ul className="grid grid-cols-1 gap-y-1 sm:grid-cols-2">
        {CATEGORIES.map((c) => <li key={c} className="flex items-center gap-2"><EventMark category={c} state="CONFIRMED" />{CATEGORY_LABEL[c]}</li>)}
      </ul>
      <ul className="grid grid-cols-1 gap-y-1 border-t border-[var(--line)] pt-gr-2 sm:grid-cols-2">
        {states.map((s) => (
          <li key={s} className="flex items-center gap-2">
            <EventMark category="INVOICE" state={s} />
            <span className={cn(s === "OVERDUE" && "text-[var(--danger)]", s === "DONE" && "text-[var(--muted)] line-through", s === "PREDICTED" && "italic")}>{STATE_LABEL[s]}</span>
            {s === "SCHEDULED" && <span className="hl text-[0.75rem]">next 7 days</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}
