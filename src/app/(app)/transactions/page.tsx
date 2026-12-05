import Link from "next/link";
import { getCurrentActor } from "@/server/auth/session";
import { listTransactions } from "@/server/sync/sync.service";
import { STATUS_TEXT } from "@/components/shared-list";
import { PageHeader } from "@/components/page-layout";
import { EmptyState } from "@/components/states";
import { humanize, inr, shortDate } from "@/lib/format";

/**
 * Transactions as a financial index (Swiss editorial redesign): dates in a narrow fixed column, then descriptions
 * and references (about 61.8% of the rest), then amounts, status and sharing (about 38.2%). Amounts are right-aligned
 * in tabular figures. Same data and links as before.
 */
export default async function TransactionsPage() {
  const s = await getCurrentActor();
  const orgId = s?.actor.membership?.orgId;
  if (!s || !orgId) return <p>Sign in with a business account.</p>;
  const rows = await listTransactions(s.actor, orgId).catch(() => null);
  if (!rows) return <PageHeader kicker="Index / Transactions" title="Transactions" sub="Your role does not include transactions." />;
  return (
    <div className="space-y-gr-5">
      <PageHeader kicker="Index / Transactions" title="Transactions"
        sub="One engine for all four relationships. A shared transaction links your record and the counterparty's to the same canonical number; status changes on one side are reflected on the other." />
      {rows.length === 0 ? <EmptyState title="No transactions yet" line="Bills you confirm, send or accept appear here in date order." /> : (
        <div className="overflow-x-auto border-t-2 border-[var(--ink)]">
          <table className="w-full min-w-[760px] table-fixed text-left text-[0.875rem]">
            <colgroup>
              <col className="w-[7.5rem]" />
              <col className="w-[55%]" />
              <col className="w-[15%]" />
              <col className="w-[13%]" />
              <col className="w-[17%]" />
            </colgroup>
            <thead className="border-b border-[var(--line)] text-[var(--muted)]">
              <tr><th className="py-2 pr-3">Date</th><th className="px-3 py-2">Transaction</th><th className="num px-3 py-2">Amount</th><th className="px-3 py-2">Status</th><th className="px-3 py-2">Shared</th></tr>
            </thead>
            <tbody>
              {rows.map((t) => {
                const party = t.parties.find((p) => p.role === (t.type === "SALE" ? "BUYER" : "SELLER"))?.nameSnapshot ?? "—";
                return (
                  <tr key={t.id} className="border-b border-[var(--line)] align-top">
                    <td className="figure py-gr-3 pr-3 text-[0.8125rem] text-[var(--ink-2)]">{shortDate(t.occurredAt)}</td>
                    <td className="min-w-0 px-3 py-gr-3">
                      <p className="truncate font-medium">{party}</p>
                      <p className="truncate text-[0.8125rem] text-[var(--muted)]"><span className="ref text-[var(--ink-2)]">{t.txnNumber ?? "—"}</span> · {humanize(t.type)}{t.relationship ? ` · ${humanize(t.relationship)}` : ""}</p>
                    </td>
                    <td className="num px-3 py-gr-3">{inr(t.amountPaise)}</td>
                    <td className="px-3 py-gr-3">{humanize(t.status)}</td>
                    <td className="px-3 py-gr-3">{t.sharedTransactionId ? <Link className="font-medium text-[var(--brand)] underline decoration-[var(--line-strong)] underline-offset-4 hover:decoration-[var(--brand)]" href={`/shared/${t.sharedTransactionId}`}>{STATUS_TEXT[t.shared!.status]}</Link> : <span className="text-[var(--muted)]">Not shared</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
