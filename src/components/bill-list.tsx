import Link from "next/link";
import { BillChip } from "@/components/entity/chips";
import { EmptyState } from "@/components/states";
import { FilterRow } from "@/components/page-layout";
import { BILL_FILTERS, FILTER_LABEL, type BillFilter } from "@/lib/bill-filter";
import type { BillRow } from "@/server/services/bills.service";

/**
 * The register: bill rows separated by hairlines, filters in one row. A row opens the bill in the detail drawer beside
 * the register (?bill=…), so the list and its position stay put; the drawer links on to the full record.
 */
export function BillList({ kind, path, rows, counts, show, page, hasMore, selected }: {
  kind: "SALES" | "PURCHASE"; path: string; rows: BillRow[]; counts: Record<BillFilter, number>; show: BillFilter; page: number; hasMore: boolean; selected?: string | null;
}) {
  const href = (f: BillFilter, p = 1) => `${path}?show=${f}${p > 1 ? `&page=${p}` : ""}#bills`;
  const open = (id: string) => `${path}?show=${show}${page > 1 ? `&page=${page}` : ""}&bill=${id}#bills`;
  return (
    <div className="space-y-3">
      <FilterRow label="Show bills" options={BILL_FILTERS.map((f) => ({ label: FILTER_LABEL[f], href: href(f), count: counts[f], active: f === show }))} />
      {rows.length === 0 ? (
        <EmptyState title={show === "all" ? (kind === "SALES" ? "No bills sent yet" : "No bills received yet") : `No ${FILTER_LABEL[show].toLowerCase()} bills`}
          line={show === "all" ? "Snap or upload a bill and it will show up here." : "Try another filter."} action={show === "all" ? "Add a bill" : undefined} href={show === "all" ? "/ocr-upload" : undefined} />
      ) : (
        <ul className="border-t-2 border-[var(--ink)]">
          {rows.map((r) => (
            <li key={r.id}>
              <BillChip id={r.id} kind={kind} number={r.number} party={r.party} amountPaise={r.openPaise > 0n && r.openPaise < r.totalPaise ? r.openPaise : r.totalPaise}
                status={r.disputed ? "DISPUTED" : r.status} dueDate={r.openPaise > 0n ? r.dueDate : null} overdue={r.overdue && !r.disputed}
                href={open(r.id)} selected={selected === r.id} className="border-x-0 border-t-0" />
            </li>
          ))}
        </ul>
      )}
      {(page > 1 || hasMore) && (
        <nav aria-label="Pages" className="flex items-center justify-between gap-2 text-[0.875rem]">
          {page > 1 ? <Link className="inline-flex min-h-11 items-center font-medium text-[var(--brand)]" href={href(show, page - 1)}>← Newer</Link> : <span />}
          <span className="text-[var(--muted)]">Page {page}</span>
          {hasMore ? <Link className="inline-flex min-h-11 items-center font-medium text-[var(--brand)]" href={href(show, page + 1)}>Older →</Link> : <span />}
        </nav>
      )}
      <p className="text-[0.75rem] text-[var(--muted)]">Part-paid bills show what is still open; the rest show the bill total.</p>
    </div>
  );
}
