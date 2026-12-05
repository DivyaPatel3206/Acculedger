import Link from "next/link";
import { Sparkles } from "lucide-react";
import { shortDate } from "@/lib/format";
import type { DoneLine } from "@/lib/done-for-you";
import { BillChip } from "@/components/entity/chips";
import { UnlinkButton } from "@/components/forms/automation-forms";

/** "Done for you" (design spec): what the automation did this week, each line a chip, with Undo where it applies. */
export function DoneForYou({ lines, automationHref }: { lines: DoneLine[]; automationHref: string | null }) {
  return (
    <section aria-labelledby="done-h" className="rule">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 id="done-h" className="flex items-center gap-2 text-[1rem] font-semibold leading-6"><Sparkles size={16} className="text-[var(--brand)]" aria-hidden />Done for you</h2>
          <p className="text-[0.8125rem] text-[var(--muted)]">What AccuLedger did on its own in the last 7 days, under the rules you set.</p>
        </div>
        {automationHref && <Link href={automationHref} className="inline-flex min-h-11 items-center text-[0.8125rem] font-medium text-[var(--brand)] sm:min-h-9">Change the rules</Link>}
      </div>
      {lines.length === 0 ? (
        <p className="rounded-lg bg-[var(--surface-1)] px-3 py-3 text-[0.875rem] text-[var(--ink-2)]">Nothing was done automatically this week.{automationHref ? " Turn on auto-confirm, bank matching or reminders in Settings to save time." : ""}</p>
      ) : (
        <ul className="space-y-3">
          {lines.map((l) => (
            <li key={l.key} className="space-y-1.5">
              <p className="flex flex-wrap items-baseline justify-between gap-x-3 text-[0.875rem]">
                <Link href={l.href} className="font-medium text-[var(--ink)] underline-offset-2 hover:underline">{l.text}</Link>
                <span className="text-[0.75rem] text-[var(--muted)]">{shortDate(l.at)}</span>
              </p>
              {(l.bill || l.undoLineId) && (
                <div className="flex flex-wrap items-center gap-2">
                  {l.bill && <BillChip id={l.bill.id} kind={l.bill.kind} number={l.bill.number} party={l.bill.party} amountPaise={l.bill.totalPaise} status={l.bill.status} className="min-w-0 flex-1 sm:max-w-md" />}
                  {l.undoLineId && <UnlinkButton lineId={l.undoLineId} />}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
