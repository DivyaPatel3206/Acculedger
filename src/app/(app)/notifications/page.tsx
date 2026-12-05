import Link from "next/link";
import { getCurrentActor } from "@/server/auth/session";
import { getPreferences, listNotifications } from "@/server/notifications/notification.service";
import { MarkReadButton } from "@/components/forms/sync-forms";
import { ReminderEmailToggle } from "@/components/forms/payment-forms";

export default async function NotificationsPage() {
  const s = await getCurrentActor();
  if (!s) return null;
  const [ns, prefs] = await Promise.all([listNotifications(s.actor, 50), getPreferences(s.actor)]);
  return (
    <div className="max-w-3xl space-y-4">
      <div className="flex items-center justify-between"><h1 className="text-[1.625rem] font-semibold leading-8 tracking-[-0.015em]">Notifications</h1>{ns.some((n) => !n.readAt) && <MarkReadButton />}</div>
      <ReminderEmailToggle on={prefs.reminderEmails} />
      <ul className="divide-y divide-[var(--line)] rounded-xl border border-[var(--line)] bg-[var(--surface-0)] text-sm">
        {ns.length === 0 && <li className="p-4 text-[var(--muted)]">Nothing yet.</li>}
        {ns.map((n) => {
          // Notifications point at a shared transaction or a case; both are shown on the shared transaction page.
          const href = linkFor(n);
          return (
            <li key={n.id} className={`flex flex-wrap items-start justify-between gap-2 p-3 ${n.readAt ? "" : "bg-[var(--surface)]"}`}>
              <div>
                <p className="font-medium">{n.title}</p>
                <p>{n.body}</p>
                <p className="text-xs text-[var(--muted)]">{new Date(n.createdAt).toLocaleString("en-IN")}</p>
              </div>
              <div className="flex items-center gap-2">{href && <Link className="font-medium text-[var(--brand)] underline-offset-2 hover:underline" href={href}>Open</Link>}{!n.readAt && <MarkReadButton id={n.id} />}</div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Where each kind of notification leads. */
function linkFor(n: { kind: string; entityType: string | null; entityId: string | null }): string | null {
  if (n.entityType === "shared_transaction" && n.entityId) return `/shared/${n.entityId}`;
  if (n.entityType === "discrepancy_case" && n.entityId) return `/disputes/${n.entityId}`;
  if (n.entityType === "payment") return "/payments/reconciliation";
  if (n.entityType === "ocr_result" && n.entityId) return `/ocr-upload/${n.entityId}`;
  if (n.entityType === "ocr_job") return "/ocr-upload";
  if (n.kind === "invoice.late_risk") return "/insights#late-payment";
  if (n.kind === "invoice.overdue") return "/payments";
  if (n.kind === "audit.new_signals") return "/audit-intelligence";
  if (n.kind === "gst.due_soon") return "/gst-reports/returns";
  if (n.kind === "ocr.auto_confirmed") return "/transactions";
  if (n.kind === "email.no_bill") return "/ocr-upload";
  if (n.kind === "bank.synced") return "/payments/bank-statement";
  if (n.kind === "shared.auto_accepted") return "/purchases";
  if (n.kind === "summary.monthly") return "/";
  if (n.kind === "gstin.inactive") return "/parties";
  if (n.kind === "team.auditor_access") return "/auditor";
  if (n.kind.startsWith("team.")) return "/admin";
  return null;
}
