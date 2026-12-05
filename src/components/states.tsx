import Link from "next/link";
import { CircleCheck, Inbox, TriangleAlert } from "lucide-react";
import { cn } from "@/lib/utils";
import { GoldenSpiral } from "./golden-spiral";

/** Empty: what goes here, one way to add the first one (design spec: never a blank table). */
export function EmptyState({ title, line, action, href, icon: Icon = Inbox, className }: { title: string; line?: string; action?: string; href?: string; icon?: typeof Inbox; className?: string }) {
  return (
    <div className={cn("flex flex-col items-center gap-2 border-y border-[var(--line)] px-6 py-gr-5 text-center", className)}>
      {Icon === Inbox ? <GoldenSpiral size={55} className="text-[var(--line-strong)]" /> : <Icon size={28} strokeWidth={1.75} className="text-[var(--muted)]" aria-hidden />}
      <p className="font-semibold">{title}</p>
      {line && <p className="max-w-md text-[0.8125rem] text-[var(--ink-2)]">{line}</p>}
      {action && href && <Link href={href} className="mt-2 inline-flex min-h-10 items-center bg-[var(--brand)] px-4 text-[0.875rem] font-medium text-[var(--on-brand)] hover:bg-[var(--brand-hover)]">{action}</Link>}
    </div>
  );
}

/** Error: what happened, what was kept, what to do (design spec: never a stack trace or a code). */
export function ErrorState({ what, kept = "Nothing was changed.", retryHref, className }: { what: string; kept?: string; retryHref?: string; className?: string }) {
  return (
    <div role="alert" className={cn("flex items-start gap-3 border border-[var(--danger-line)] bg-[var(--danger-bg)] p-4", className)}>
      <TriangleAlert size={20} className="mt-0.5 shrink-0 text-[var(--danger)]" aria-hidden />
      <div>
        <p className="font-semibold">{what}</p>
        <p className="text-[0.8125rem] text-[var(--ink-2)]">{kept}</p>
        {retryHref && <Link href={retryHref} className="mt-2 inline-block text-[0.8125rem] font-medium text-[var(--brand)] underline">Try again</Link>}
      </div>
    </div>
  );
}

/** The calm state people should come to love: nothing needs them. */
export function AllClear({ title = "Nothing needs you today", line }: { title?: string; line?: string }) {
  return (
    <div className="flex items-center gap-3 border-l-2 border-[var(--ok)] bg-[var(--ok-bg)] p-4">
      <CircleCheck size={22} className="shrink-0 text-[var(--ok)]" aria-hidden />
      <div>
        <p className="font-semibold">{title}</p>
        {line && <p className="text-[0.8125rem] text-[var(--ink-2)]">{line}</p>}
      </div>
    </div>
  );
}
