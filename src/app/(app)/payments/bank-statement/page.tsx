import { getCurrentActor } from "@/server/auth/session";
import { can } from "@/server/security/permissions";
import { listStatementLines, reconciliationSummary } from "@/server/automation/bank-statement.service";
import { accountAggregatorProvider } from "@/server/automation/account-aggregator";
import { listConnections } from "@/server/automation/bank-connection.service";
import { BankConnections, StatementLineRow, StatementUpload, UnlinkButton } from "@/components/forms/automation-forms";
import { SummaryCard } from "@/components/ui/card";
import { AllClear } from "@/components/states";
import { Even, Layer, MoreDetails, Numbers, PageHeader } from "@/components/page-layout";
import { inr, shortDate } from "@/lib/format";

/**
 * Passbook check (design spec, the heart of Payments): matches · only in the bank · only in your books → entries to
 * match, each with its suggested bill → connected account, file imports and automatic matches (with Undo).
 * Nothing is marked paid until a person accepts a match.
 */
const card = "border-t-2 border-[var(--ink)] bg-[var(--surface-0)] p-4 md:p-gr-4";

export default async function BankStatementPage() {
  const s = await getCurrentActor();
  const orgId = s?.actor.membership?.orgId;
  if (!s || !orgId || !can(s.actor, "payments:read", { orgId })) return <PageHeader title="Passbook check" sub="Your role does not include payments." />;
  const canWrite = can(s.actor, "payments:write", { orgId });
  const [{ imports, lines }, summary, connections] = await Promise.all([listStatementLines(s.actor, orgId), reconciliationSummary(s.actor, orgId), listConnections(s.actor, orgId)]);
  const aa = accountAggregatorProvider();
  const suggested = lines.filter((l) => l.status === "SUGGESTED").length;
  const connect = <BankConnections connections={connections.map((c) => ({ ...c, lastSyncAt: c.lastSyncAt?.toISOString() ?? null, waiting: !!c.pendingSessionId }))} canConnect={can(s.actor, "business_profile:write", { orgId })} canSync={canWrite} available={!!aa} isMock={!!aa?.isMock} />;

  return (
    <div className="space-y-gr-5">
      <PageHeader kicker="Reconciliation / Bank and books" title="Passbook check" crumbs={[{ label: "Payments", href: "/payments" }]}
        sub="Every bank entry compared with the payments in your books. Same amount, same direction and close dates match on their own; anything else waits for you. Nothing is marked paid until you accept." />

      <Layer id="Where you stand">
        {summary ? (
          <>
            <p className="text-[0.8125rem] text-[var(--muted)]">Bank entries from {shortDate(summary.period.from)} to {shortDate(summary.period.to)}.</p>
            <Numbers>
              <SummaryCard label="Matches your books" value={String(summary.reconciled.count + summary.matchedByPerson)} context={`${summary.reconciled.count} automatically · ${summary.matchedByPerson} by a person`} />
              <SummaryCard label="Only in the bank" value={String(summary.bankOnly.count)} context={`${inr(summary.bankOnly.paise)} · match them below`} />
              <SummaryCard label="Only in your books" value={String(summary.booksOnly.count)} context={`${inr(summary.booksOnly.paise)} · not in the bank after 3 days`} />
            </Numbers>
          </>
        ) : (
          <div className={card}>
            <h2 className="text-[1rem] font-semibold">Start the passbook check</h2>
            <p className="mb-4 text-[0.875rem] text-[var(--ink-2)]">Connect your bank so entries arrive every day, or import the statement file from net banking.</p>
            {connect}
          </div>
        )}
      </Layer>

      {/* Verification workspace: two equal halves, because the task is comparing them line by line.
          Left: the bank statement (with the suggested bill as the match indicator); right: your books. */}
      <p className="kicker">Bank statement <span aria-hidden>↔</span> AccuLedger books</p>
      <Even
        left={<>
          <Layer id="to-match" title="Entries to match" sub={`${lines.length} open · ${suggested} with a suggested bill. Accepting a match records the payment and puts it through the usual checks.`}>
            {lines.length === 0 ? <AllClear title="Nothing to match" line={summary ? "Every bank entry is matched, ignored or already in your books." : "Import a statement or connect your bank to start."} /> : (
              <div className="overflow-x-auto border-t-2 border-[var(--ink)]">
                <table className="w-full min-w-[560px] text-left text-[0.875rem] [&_td:first-child]:font-[family-name:var(--font-mono)] [&_td]:py-2 [&_td]:pr-3">
                  <thead className="text-[0.8125rem] text-[var(--muted)]"><tr>{["Date", "Narration", "Amount", "Suggested bill", ""].map((h, i) => <th key={i} className="h-10 pr-3 font-medium">{h}</th>)}</tr></thead>
                  <tbody>{lines.map((l) => <StatementLineRow key={l.id} line={l} canWrite={canWrite} />)}</tbody>
                </table>
              </div>
            )}
          </Layer>
        </>}
        right={<div className="space-y-gr-5">
          {summary && summary.booksOnly.items.length > 0 && (
            <Layer id="books-only" title="In your books, not in the bank yet" sub="Usually a cheque not cleared yet, or a payment recorded with the wrong amount or date. Check it against the bank.">
              <ul className="divide-y divide-[var(--line)] border-y-2 border-t-[var(--ink)] border-b-[var(--line)] text-[0.875rem]">
                {summary.booksOnly.items.map((p) => <li key={p.id} className="py-3"><span className="figure text-[var(--ink-2)]">{shortDate(p.date)}</span> · {p.direction === "IN" ? "received" : "paid"} <b className="figure font-medium">{inr(p.amountPaise)}</b> · {p.method.replaceAll("_", " ").toLowerCase()}{p.invoiceNumber ? ` · ${p.invoiceNumber}` : ""}{p.reference ? ` · ref ${p.reference}` : ""}</li>)}
              </ul>
            </Layer>
          )}
          {summary && summary.booksOnly.items.length === 0 && (
            <Layer id="books-only" title="In your books, not in the bank yet"><AllClear title="Your books and the bank agree" line="Every payment recorded more than 3 days ago is in the bank." /></Layer>
          )}
        </div>}
      />

      {summary && <Layer id="conn-h" title="Connected bank account"><div className={card}>{connect}</div></Layer>}

      {summary && summary.reconciled.recent.length > 0 && (
        <MoreDetails title="Matched automatically" sub="Latest 20. Undo any that are wrong.">
          <ul className="divide-y divide-[var(--line)] text-[0.875rem]">{summary.reconciled.recent.map((l) => (
            <li key={l.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
              <span>{shortDate(l.txnDate)} · <b>{l.amountPaise > 0 ? "+" : "−"}{inr(Math.abs(l.amountPaise))}</b> · {l.description} <span className="text-[var(--muted)]">({l.reason})</span></span>
              {canWrite && <UnlinkButton lineId={l.id} />}
            </li>))}
          </ul>
        </MoreDetails>
      )}

      {canWrite && <Layer id="imp-h" title="Import a statement file" sub="The CSV or Excel export from net banking."><div className={card}><StatementUpload /></div></Layer>}

      {imports.length > 0 && (
        <MoreDetails title="Recent imports" sub={`${imports.length} files or bank fetches`}>
          <ul className="space-y-1.5 text-[0.875rem]">{imports.map((i) => <li key={i.id}>{shortDate(i.importedAt)} · {i.fileName}{i.accountLabel ? ` · ${i.accountLabel}` : ""} · {i.lineCount} rows{i.source === "ACCOUNT_AGGREGATOR_MOCK" ? " · sample bank feed (test data, not your bank)" : i.source === "ACCOUNT_AGGREGATOR" ? " · from your connected bank" : ""}</li>)}</ul>
        </MoreDetails>
      )}
    </div>
  );
}
