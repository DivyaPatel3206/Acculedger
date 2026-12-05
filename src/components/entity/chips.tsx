import Link from "next/link";
import { ArrowDownLeft, ArrowUpRight, Box, Building2, Landmark, Receipt, ShieldCheck } from "lucide-react";
import { cn } from "@/lib/utils";
import { inr, shortDate } from "@/lib/format";
import { StatusPill, statusOf } from "@/components/ui/status";

/**
 * Entity chips (design spec): one look per thing, everywhere it appears. A chip is always a link and always opens the
 * same place. Shapes: icon tile · main line · second line · amount and state on the right.
 */
const shell = "group flex w-full min-w-0 min-h-14 items-center gap-3 rounded-xl border border-[var(--line)] bg-[var(--surface-0)] px-3 py-2.5 transition-colors hover:border-[var(--line-strong)] hover:bg-[var(--surface-1)]";
const tile = "grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-[var(--surface-1)] text-[var(--ink-2)] group-hover:bg-[var(--surface-0)]";
const main = "min-w-0 flex-1";
const line1 = "truncate font-medium";
const line2 = "truncate text-[0.8125rem] leading-[1.125rem] text-[var(--muted)]";
const right = "flex shrink-0 flex-col items-end gap-1 text-right";

export function BillChip({ id, kind, number, party, amountPaise, status, dueDate, overdue, className, href, selected }: {
  id: string; kind: "SALES" | "PURCHASE"; number: string; party: string | null; amountPaise: bigint | number; status: string; dueDate?: Date | string | null; overdue?: boolean; className?: string;
  /** Where the chip goes; defaults to the bill's own page. Registers pass a link that opens the detail drawer instead. */
  href?: string; selected?: boolean;
}) {
  const st = statusOf(status, { overdue });
  return (
    <Link href={href ?? `/passport/${id}`} aria-current={selected ? "true" : undefined} className={cn(shell, selected && "border-l-2 border-l-[var(--ink)] bg-[var(--surface-1)]", className)} aria-label={`${kind === "SALES" ? "Bill you sent" : "Bill you received"} ${number}, ${party ?? "unknown party"}, ${inr(amountPaise)}, ${st.label}`}>
      <span className={tile} aria-hidden><Receipt size={18} strokeWidth={1.75} /></span>
      <span className={main}>
        <span className={cn(line1, "block")}>{number}</span>
        <span className={cn(line2, "block")}>{party ?? "—"}{dueDate ? ` · due ${shortDate(dueDate)}` : ""}</span>
      </span>
      <span className={right}>
        <span className="figure font-medium">{inr(amountPaise)}</span>
        <StatusPill tone={st.tone}>{st.label}</StatusPill>
      </span>
    </Link>
  );
}

export function PaymentChip({ invoiceId, direction, amountPaise, method, date, matched, className }: {
  invoiceId: string | null; direction: "IN" | "OUT"; amountPaise: bigint | number; method: string; date: Date | string | null; matched?: boolean; className?: string;
}) {
  const I = direction === "IN" ? ArrowDownLeft : ArrowUpRight;
  const body = (
    <>
      <span className={tile} aria-hidden><I size={18} strokeWidth={1.75} /></span>
      <span className={main}>
        <span className={cn(line1, "block")}>{direction === "IN" ? "Received" : "Paid"} {inr(amountPaise)}</span>
        <span className={cn(line2, "block")}>{method.toLowerCase().replaceAll("_", " ")} · {shortDate(date)}</span>
      </span>
      {matched && <span className={right}><StatusPill tone="ok">Matched</StatusPill></span>}
    </>
  );
  return invoiceId ? <Link href={`/passport/${invoiceId}`} className={cn(shell, className)}>{body}</Link> : <div className={cn(shell, className)}>{body}</div>;
}

export function PartyChip({ name, gstin, verified, balancePaise, balanceLabel, className }: {
  name: string; gstin: string | null; verified?: boolean; balancePaise?: bigint | number | null; balanceLabel?: string; className?: string;
}) {
  return (
    <Link href={`/parties?${gstin ? `gstin=${encodeURIComponent(gstin)}` : `q=${encodeURIComponent(name)}`}`} className={cn(shell, className)}>
      <span className={tile} aria-hidden><Building2 size={18} strokeWidth={1.75} /></span>
      <span className={main}>
        <span className={cn(line1, "block")}>{name}</span>
        <span className={cn(line2, "inline-flex items-center gap-1")}>{gstin ?? "No GSTIN"}{verified && <ShieldCheck size={13} className="text-[var(--ok)]" aria-label="GSTIN checked" />}</span>
      </span>
      {balancePaise != null && <span className={right}><span className="font-semibold">{inr(balancePaise)}</span><span className="text-[0.75rem] text-[var(--muted)]">{balanceLabel ?? "balance"}</span></span>}
    </Link>
  );
}

export function BankEntryChip({ date, narration, amountPaise, status, className }: {
  date: Date | string; narration: string; amountPaise: bigint | number; status: string; className?: string;
}) {
  const st = statusOf(status), amt = Number(amountPaise);
  return (
    <Link href="/payments/bank-statement" className={cn(shell, className)}>
      <span className={tile} aria-hidden><Landmark size={18} strokeWidth={1.75} /></span>
      <span className={main}>
        <span className={cn(line1, "block")}>{narration}</span>
        <span className={cn(line2, "block")}>{shortDate(date)}</span>
      </span>
      <span className={right}>
        <span className={cn("font-semibold", amt > 0 && "text-[var(--ok)]")}>{amt > 0 ? "+" : "−"}{inr(Math.abs(amt))}</span>
        <StatusPill tone={st.tone}>{st.label}</StatusPill>
      </span>
    </Link>
  );
}

export function ProductChip({ name, hsn, gstRateBp, className }: { name: string; hsn: string | null; gstRateBp: number | null; className?: string }) {
  return (
    <Link href={`/products?q=${encodeURIComponent(name)}`} className={cn(shell, className)}>
      <span className={tile} aria-hidden><Box size={18} strokeWidth={1.75} /></span>
      <span className={main}>
        <span className={cn(line1, "block")}>{name}</span>
        <span className={cn(line2, "block")}>{hsn ? `HSN ${hsn}` : "No HSN code yet"}</span>
      </span>
      {gstRateBp != null && <span className={right}><span className="text-[0.8125rem] font-medium">GST {gstRateBp / 100}%</span></span>}
    </Link>
  );
}
