import { getCurrentActor } from "@/server/auth/session";
import { can } from "@/server/security/permissions";
import { listJournals } from "@/server/accounting/ledger.service";
import { humanize, inr, shortDate } from "@/lib/format";

export default async function LedgerPage() {
  const s = await getCurrentActor();
  const orgId = s?.actor.membership?.orgId;
  if (!s || !orgId || !can(s.actor, "ledger:read", { orgId })) return <p className="text-[var(--ink-2)]">Your role does not include the ledger.</p>;
  const js = await listJournals(s.actor, orgId, { take: 100 });
  return (
    <div className="space-y-4">
      <h1 className="text-[1.625rem] font-semibold leading-8 tracking-[-0.015em]">Ledger</h1>
      <p className="max-w-3xl text-sm text-[var(--muted)]">Double-entry journals, newest first. Each journal balances (checked by the database at commit), is posted once per business event and is never edited; corrections appear as reversal journals.</p>
      {js.length === 0 && <p className="rounded border border-[var(--line)] bg-[var(--card)] p-4 text-sm text-[var(--muted)]">No journals yet.</p>}
      {js.map((j) => (
        <section key={j.id} className="rounded-xl border border-[var(--line)] bg-[var(--surface-0)] p-3 text-sm">
          <p className="mb-1 font-medium">{shortDate(j.entryDate)} · {humanize(j.eventType)}{j.invoice ? ` · ${j.invoice.number}` : ""}{j.memo ? ` · ${j.memo}` : ""}</p>
          <table className="w-full text-left">
            <thead className="text-xs text-[var(--muted)]"><tr><th className="font-medium">Account</th><th className="text-right font-medium">Debit</th><th className="text-right font-medium">Credit</th></tr></thead>
            <tbody>
              {j.lines.map((l, i) => (
                <tr key={i} className="border-t border-[var(--line)]">
                  <td className="py-0.5">{l.code} · {l.account}</td>
                  <td className="text-right tabular-nums">{l.debitPaise > 0n ? inr(l.debitPaise) : ""}</td>
                  <td className="text-right tabular-nums">{l.creditPaise > 0n ? inr(l.creditPaise) : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-1 text-xs text-[var(--muted)]">{j.ruleVersion}{j.reversesJournalId ? " · reverses an earlier journal" : ""}</p>
        </section>
      ))}
    </div>
  );
}
