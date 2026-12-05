import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { humanize, inr, shortDate } from "@/lib/format";

export const STATUS_TEXT: Record<string, string> = {
  PENDING_BUYER: "Awaiting buyer acceptance",
  ACCEPTED: "Accepted by buyer",
  DISPUTED: "Disputed",
  CANCELLED: "Cancelled",
};
export function SharedTable({ rows, counterpartyLabel, empty }: {
  rows: { id: string; status: string; invoiceNumber: string; counterparty: string | null; totalPaise: bigint; createdAt: Date }[];
  counterpartyLabel: string; empty: string;
}) {
  if (rows.length === 0) return <p className="rounded border border-[var(--line)] bg-[var(--card)] p-4 text-sm text-[var(--muted)]">{empty}</p>;
  return (
    <div className="overflow-x-auto rounded-xl border border-[var(--line)] bg-[var(--surface-0)]">
      <table className="w-full text-left text-sm">
        <thead className="border-b border-[var(--line)] text-[var(--muted)]">
          <tr>{["Invoice", counterpartyLabel, "Total (incl. GST)", "Shared", "Status"].map((h) => <th key={h} scope="col" className="px-3 py-2 font-medium">{h}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className="border-b border-[var(--line)] last:border-0">
              <td className="px-3 py-2"><Link className="inline-flex min-h-11 items-center font-medium text-[var(--brand)] underline-offset-2 hover:underline sm:min-h-0" href={`/shared/${r.id}`}>{r.invoiceNumber}</Link></td>
              <td className="px-3 py-2">{r.counterparty ?? "—"}</td>
              <td className="px-3 py-2 tabular-nums">{inr(r.totalPaise)}</td>
              <td className="px-3 py-2">{shortDate(r.createdAt)}</td>
              <td className="px-3 py-2"><Badge tone={r.status === "DISPUTED" ? "demo" : "neutral"}>{STATUS_TEXT[r.status] ?? humanize(r.status)}</Badge></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function PaymentsTable({ rows, party }: { rows: { id: string; amountPaise: bigint; method: string; status: string; receivedAt: Date | null; reversedAt: Date | null; invoice: { number: string; buyerName: string | null; sellerName: string | null } | null }[]; party: "buyer" | "seller" }) {
  if (rows.length === 0) return <p className="text-sm text-[var(--muted)]">No payments recorded.</p>;
  return (
    <table className="w-full text-left text-sm">
      <thead className="text-[var(--muted)]"><tr>{["Date", "Invoice", party === "buyer" ? "Customer" : "Supplier", "Method", "Amount", "Status"].map((h) => <th key={h} className="py-1 font-medium">{h}</th>)}</tr></thead>
      <tbody>
        {rows.map((p) => (
          <tr key={p.id} className="border-t border-[var(--line)]">
            <td className="py-1">{shortDate(p.receivedAt)}</td>
            <td className="py-1">{p.invoice?.number ?? "—"}</td>
            <td className="py-1">{(party === "buyer" ? p.invoice?.buyerName : p.invoice?.sellerName) ?? "—"}</td>
            <td className="py-1">{humanize(p.method)}</td>
            <td className={`py-1 tabular-nums ${p.reversedAt ? "line-through" : ""}`}>{inr(p.amountPaise)}</td>
            <td className="py-1">{p.reversedAt ? `Reversed ${shortDate(p.reversedAt)}` : "Recorded manually"}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
