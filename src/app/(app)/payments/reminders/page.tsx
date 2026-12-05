import Link from "next/link";
import { getCurrentActor } from "@/server/auth/session";
import { can } from "@/server/security/permissions";
import { getReminderSettings, listReminders, safeWhatsapp } from "@/server/reminders/reminder.service";
import { ReminderSettingsForm } from "@/components/forms/payment-forms";
import { humanize, shortDate } from "@/lib/format";

export default async function RemindersPage() {
  const s = await getCurrentActor();
  const orgId = s?.actor.membership?.orgId;
  if (!s || !orgId || !can(s.actor, "receivables:read", { orgId })) return <p className="text-[var(--ink-2)]">Your role does not include reminders.</p>;
  const [st, rows] = await Promise.all([getReminderSettings(s.actor, orgId), listReminders(s.actor, orgId)]);
  return (
    <div className="max-w-4xl space-y-6">
      <div className="flex items-baseline justify-between"><h1 className="text-[1.625rem] font-semibold leading-8 tracking-[-0.015em]">Payment reminders</h1><Link className="text-[0.875rem] font-medium text-[var(--brand)] underline-offset-2 hover:underline" href="/payments">Payments</Link></div>
      <p className="text-sm text-[var(--muted)]">
        Reminders go only to people authorised to receive them: Owners and Accountants of an AccuLedger buyer, a linked consumer, or a reminder email you set for an off-platform customer. Opt-outs are respected and disputed invoices are not chased.
        Each reminder is sent at most once; the daily job runs at a fixed time in India time.
      </p>
      {st.enabled && st.approvedAt && <p className="text-sm">Switched on {shortDate(st.approvedAt)} (standing approval by the Owner).</p>}
      {can(s.actor, "receivables:write", { orgId })
        ? <ReminderSettingsForm initial={{ enabled: st.enabled, daysBefore: st.daysBefore, onDueDate: st.onDueDate, overdueEveryDays: st.overdueEveryDays, overdueMaxCount: st.overdueMaxCount, emailEnabled: st.emailEnabled, inAppEnabled: st.inAppEnabled, whatsappEnabled: st.whatsappEnabled }} canEnable={can(s.actor, "receivables:manage", { orgId })} whatsappAvailable={!!safeWhatsapp()} />
        : <p className="text-sm">Reminders are {st.enabled ? "on" : "off"}.</p>}
      <section className="rounded-xl border border-[var(--line)] bg-[var(--surface-0)] p-4 text-sm">
        <h2 className="mb-2 font-semibold">Recent reminders</h2>
        {rows.length === 0 ? <p className="text-[var(--muted)]">None yet.</p> : (
          <table className="w-full text-left text-xs">
            <thead className="text-[var(--muted)]"><tr>{["Created", "Invoice", "Rule", "Due", "Status", "Deliveries"].map((h) => <th key={h} className="font-medium">{h}</th>)}</tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.id} className="border-t border-[var(--line)] align-top">
                <td className="py-1">{shortDate(r.createdAt)}</td><td>{r.invoice.number} · {r.invoice.buyerName}</td><td>{r.kind?.replace("_", " ").toLowerCase()}</td><td>{shortDate(r.dueDate)}</td>
                <td>{humanize(r.status)}{r.skippedReason ? ` · ${humanize(r.skippedReason)}` : ""}</td>
                <td>{r.deliveries.length === 0 ? "—" : r.deliveries.map((d, i) => <div key={i}>{d.channel === "IN_APP" ? "in-app" : "email"} · {humanize(d.recipientKind)} · {humanize(d.status)}{d.attempts > 1 ? ` (${d.attempts} tries)` : ""}{d.lastError ? ` · ${d.lastError}` : ""}</div>)}</td>
              </tr>))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
