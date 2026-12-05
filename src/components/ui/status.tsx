import { CircleCheck, CircleDot, CircleX, Clock, TriangleAlert } from "lucide-react";
import { cn } from "@/lib/utils";

export type Tone = "ok" | "warn" | "danger" | "brand" | "neutral" | "pending";
const STYLE: Record<Tone, string> = {
  ok: "border-[var(--ok-line)] bg-[var(--ok-bg)] text-[var(--ok)]",
  warn: "border-[var(--warn-line)] bg-[var(--warn-bg)] text-[var(--warn)]",
  danger: "border-[var(--danger-line)] bg-[var(--danger-bg)] text-[var(--danger)]",
  brand: "border-[var(--brand)] bg-[var(--brand-soft)] text-[var(--brand)]",
  neutral: "border-[var(--line-strong)] bg-[var(--surface-0)] text-[var(--ink-2)]",
  pending: "border-[var(--line-strong)] bg-[var(--surface-1)] text-[var(--ink-2)]",
};
const ICON = { ok: CircleCheck, warn: TriangleAlert, danger: CircleX, brand: CircleDot, neutral: CircleDot, pending: Clock } as const;

/** Status always carries an icon and a word, never colour alone (design spec). */
export function StatusPill({ tone = "neutral", children, className, icon = true, ...p }: React.HTMLAttributes<HTMLSpanElement> & { tone?: Tone; icon?: boolean }) {
  const I = ICON[tone];
  return (
    <span className={cn("inline-flex items-center gap-1 whitespace-nowrap border px-1.5 py-px text-[0.75rem] font-medium leading-[1.125rem]", STYLE[tone], className)} {...p}>
      {icon && <I size={13} strokeWidth={2} aria-hidden />}
      {children}
    </span>
  );
}

/** Invoice / payment / match states in plain words, with their tone. */
export function statusOf(status: string, opts: { overdue?: boolean } = {}): { tone: Tone; label: string } {
  if (opts.overdue) return { tone: "danger", label: "Overdue" };
  switch (status) {
    case "PAID": return { tone: "ok", label: "Paid" };
    case "PARTIALLY_PAID": return { tone: "warn", label: "Part paid" };
    case "ISSUED": return { tone: "pending", label: "Unpaid" };
    case "DRAFT": return { tone: "neutral", label: "Draft" };
    case "CANCELLED": case "VOID": return { tone: "neutral", label: "Cancelled" };
    case "DISPUTED": return { tone: "danger", label: "Disputed" };
    case "MATCHED": case "RECONCILED": return { tone: "ok", label: "Matched" };
    case "SUGGESTED": return { tone: "brand", label: "Match found" };
    case "UNMATCHED": return { tone: "warn", label: "To match" };
    case "IGNORED": return { tone: "neutral", label: "Not a bill" };
    default: return { tone: "neutral", label: status.toLowerCase().replaceAll("_", " ") };
  }
}
