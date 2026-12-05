"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { parseMoneyToPaise } from "@/server/extraction/parse-utils";
import {
  acknowledgeAlertAction, recheckPaymentAction, recordCashAction, recordChequeAction, recordTransferAction, resolvePaymentAction,
  retryEventAction, saveReminderSettingsAction, setReminderEmailsAction, updateChequeAction,
} from "@/server/payments/actions";
import { checkGstinAction, updateCustomerRemindersAction } from "@/server/hsn/actions";

const input = "w-full rounded border border-[var(--line)] bg-[var(--card)] px-2 py-1 text-sm";
type Res = { ok: boolean; message?: string };
function useAct() {
  const r = useRouter();
  const [busy, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const run = (f: () => Promise<Res>) => start(async () => { const x = await f(); setMsg({ ok: x.ok, text: x.message ?? (x.ok ? "Done." : "Failed.") }); if (x.ok) r.refresh(); });
  return { busy, msg, run, setMsg };
}
const Status = ({ m }: { m: { ok: boolean; text: string } | null }) => (m ? <p role="status" className={`text-sm ${m.ok ? "text-[var(--ok-ink)]" : "text-[var(--danger-ink)]"}`}>{m.text}</p> : null);
const today = () => new Date().toISOString().slice(0, 10);

/** Cash, bank transfer and cheque entry for authorized roles (Owner/Accountant). */
export function OfflinePaymentForm({ invoices }: { invoices: { id: string; label: string }[] }) {
  const a = useAct();
  const [kind, setKind] = useState<"CASH" | "TRANSFER" | "CHEQUE">("CASH");
  const [f, setF] = useState({ invoiceId: invoices[0]?.id ?? "", amount: "", on: today(), evidence: "", method: "BANK_TRANSFER", reference: "", chequeNumber: "", bankName: "", chequeDate: today(), drawerName: "" });
  if (invoices.length === 0) return <p className="text-sm text-[var(--muted)]">No bills with money still open.</p>;
  const submit = () => a.run(async () => {
    const amountPaise = parseMoneyToPaise(f.amount);
    if (!amountPaise) return { ok: false, message: "Enter an amount." };
    if (kind === "CASH") return recordCashAction({ invoiceId: f.invoiceId, amountPaise, receivedOn: f.on, evidence: f.evidence });
    if (kind === "TRANSFER") return recordTransferAction({ invoiceId: f.invoiceId, amountPaise, receivedOn: f.on, method: f.method, reference: f.reference });
    return recordChequeAction({ invoiceId: f.invoiceId, amountPaise, receivedOn: f.on, chequeNumber: f.chequeNumber, bankName: f.bankName, chequeDate: f.chequeDate, drawerName: f.drawerName || undefined, reference: f.reference || undefined });
  });
  return (
    <div className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-2">
      <fieldset className="flex gap-3 sm:col-span-2"><legend className="sr-only">Type</legend>
        {(["CASH", "TRANSFER", "CHEQUE"] as const).map((k) => <label key={k} className="flex items-center gap-1"><input type="radio" name="kind" checked={kind === k} onChange={() => setKind(k)} />{k === "CASH" ? "Cash" : k === "TRANSFER" ? "Bank transfer / UPI to your account" : "Cheque"}</label>)}
      </fieldset>
      <label className="sm:col-span-2">Bill<select className={input} value={f.invoiceId} onChange={(e) => setF({ ...f, invoiceId: e.target.value })}>{invoices.map((i) => <option key={i.id} value={i.id}>{i.label}</option>)}</select></label>
      <label>Amount (₹)<input className={input} inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></label>
      <label>{kind === "CHEQUE" ? "Received on" : "Date"}<input type="date" className={input} value={f.on} onChange={(e) => setF({ ...f, on: e.target.value })} /></label>
      {kind === "CASH" && <label className="sm:col-span-2">Receipt / voucher number (evidence)<input className={input} value={f.evidence} onChange={(e) => setF({ ...f, evidence: e.target.value })} /></label>}
      {kind === "TRANSFER" && <>
        <label>Method<select className={input} value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })}><option value="BANK_TRANSFER">NEFT / RTGS / IMPS</option><option value="UPI">UPI to your VPA</option><option value="OTHER">Other</option></select></label>
        <label>UTR / bank reference<input className={input} value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} /></label>
      </>}
      {kind === "CHEQUE" && <>
        <label>Cheque number (6 digits)<input className={input} inputMode="numeric" value={f.chequeNumber} onChange={(e) => setF({ ...f, chequeNumber: e.target.value })} /></label>
        <label>Cheque date<input type="date" className={input} value={f.chequeDate} onChange={(e) => setF({ ...f, chequeDate: e.target.value })} /></label>
        <label>Bank<input className={input} value={f.bankName} onChange={(e) => setF({ ...f, bankName: e.target.value })} /></label>
        <label>Drawer name<input className={input} value={f.drawerName} onChange={(e) => setF({ ...f, drawerName: e.target.value })} /></label>
        <p className="text-xs text-[var(--muted)] sm:col-span-2">A cheque is recorded as pending and reserves the balance. It counts as paid only when you mark it cleared.</p>
      </>}
      <div className="sm:col-span-2"><Button disabled={a.busy} onClick={submit}>Record</Button></div>
      <Status m={a.msg} />
    </div>
  );
}

/** Manual cheque status update with evidence; bounces raise an alert. */
export function ChequeActions({ chequeId, status }: { chequeId: string; status: string }) {
  const a = useAct();
  const [to, setTo] = useState<"DEPOSITED" | "CLEARED" | "BOUNCED" | "CANCELLED" | "">("");
  const [on, setOn] = useState(today());
  const [text, setText] = useState("");
  const next = status === "RECEIVED" ? ["DEPOSITED", "BOUNCED", "CANCELLED"] : status === "DEPOSITED" ? ["CLEARED", "BOUNCED"] : status === "CLEARED" ? ["BOUNCED"] : [];
  if (next.length === 0) return null;
  return (
    <div className="flex flex-wrap items-end gap-1 text-xs">
      <select aria-label="New status" className="rounded border border-[var(--line)] px-1 py-0.5" value={to} onChange={(e) => setTo(e.target.value as typeof to)}>
        <option value="">Update…</option>{next.map((n) => <option key={n} value={n}>{n.toLowerCase()}</option>)}
      </select>
      {to && <>
        <input type="date" aria-label="Date" className="rounded border border-[var(--line)] px-1 py-0.5" value={on} onChange={(e) => setOn(e.target.value)} />
        <input aria-label={to === "BOUNCED" ? "Bank return reason" : to === "CLEARED" ? "Bank statement reference" : "Note"} placeholder={to === "BOUNCED" ? "Return reason (e.g. funds insufficient)" : to === "CLEARED" ? "Statement / credit reference" : "Note"} className="rounded border border-[var(--line)] px-1 py-0.5" value={text} onChange={(e) => setText(e.target.value)} />
        <Button variant="ghost" disabled={a.busy} onClick={() => a.run(() => updateChequeAction(chequeId, { to, on, ...(to === "BOUNCED" ? { bounceReason: text } : to === "CLEARED" ? { evidence: text } : { note: text || undefined }) }))}>Save</Button>
      </>}
      <Status m={a.msg} />
    </div>
  );
}

export function ReviewActions({ paymentId, canRecheck }: { paymentId: string; canRecheck: boolean }) {
  const a = useAct();
  const [note, setNote] = useState("");
  return (
    <div className="flex flex-wrap items-center gap-1 text-xs">
      {canRecheck && <Button variant="ghost" disabled={a.busy} onClick={() => a.run(() => recheckPaymentAction(paymentId))}>Re-check with provider</Button>}
      <input aria-label="Resolution note" placeholder="How was this resolved?" className="rounded border border-[var(--line)] px-1 py-0.5" value={note} onChange={(e) => setNote(e.target.value)} />
      <Button variant="ghost" disabled={a.busy || note.trim().length < 5} onClick={() => a.run(() => resolvePaymentAction(paymentId, note))}>Mark resolved</Button>
      <Status m={a.msg} />
    </div>
  );
}
export function RetryEventButton({ eventId }: { eventId: string }) {
  const a = useAct();
  return <span><Button variant="ghost" disabled={a.busy} onClick={() => a.run(() => retryEventAction(eventId))}>Retry</Button><Status m={a.msg} /></span>;
}
export function AckAlertButton({ alertId }: { alertId: string }) {
  const a = useAct();
  return <span><Button variant="ghost" disabled={a.busy} onClick={() => a.run(() => acknowledgeAlertAction(alertId))}>Acknowledge</Button><Status m={a.msg} /></span>;
}

export function ReminderSettingsForm({ initial, canEnable, whatsappAvailable = false }: { initial: { enabled: boolean; daysBefore: number[]; onDueDate: boolean; overdueEveryDays: number; overdueMaxCount: number; emailEnabled: boolean; inAppEnabled: boolean; whatsappEnabled: boolean }; canEnable: boolean; whatsappAvailable?: boolean }) {
  const a = useAct();
  const [s, setS] = useState({ ...initial, daysText: initial.daysBefore.join(", ") });
  const save = () => a.run(async () => {
    const days = s.daysText.split(/[,\s]+/).filter(Boolean).map(Number);
    if (days.some((d) => !Number.isInteger(d) || d < 1 || d > 30)) return { ok: false, message: "Days before must be whole numbers from 1 to 30." };
    return saveReminderSettingsAction({ enabled: s.enabled, daysBefore: days, onDueDate: s.onDueDate, overdueEveryDays: s.overdueEveryDays, overdueMaxCount: s.overdueMaxCount, emailEnabled: s.emailEnabled, inAppEnabled: s.inAppEnabled, whatsappEnabled: s.whatsappEnabled });
  });
  return (
    <div className="grid max-w-xl gap-2 text-sm">
      <label className="flex items-center gap-2"><input type="checkbox" checked={s.enabled} disabled={!canEnable && !initial.enabled} onChange={(e) => setS({ ...s, enabled: e.target.checked })} />Send automatic payment reminders for my sales invoices</label>
      {!canEnable && !initial.enabled && <p className="text-xs text-[var(--muted)]">Only the Owner can switch automatic reminders on (it is a standing approval to contact your customers).</p>}
      <label>Days before the due date<input className={input} value={s.daysText} onChange={(e) => setS({ ...s, daysText: e.target.value })} /></label>
      <label className="flex items-center gap-2"><input type="checkbox" checked={s.onDueDate} onChange={(e) => setS({ ...s, onDueDate: e.target.checked })} />On the due date</label>
      <div className="grid grid-cols-2 gap-2">
        <label>Overdue: every (days)<input type="number" min={1} max={60} className={input} value={s.overdueEveryDays} onChange={(e) => setS({ ...s, overdueEveryDays: Number(e.target.value) })} /></label>
        <label>Overdue: at most<input type="number" min={0} max={12} className={input} value={s.overdueMaxCount} onChange={(e) => setS({ ...s, overdueMaxCount: Number(e.target.value) })} /></label>
      </div>
      <label className="flex items-center gap-2"><input type="checkbox" checked={s.emailEnabled} onChange={(e) => setS({ ...s, emailEnabled: e.target.checked })} />Email</label>
      <label className="flex items-center gap-2"><input type="checkbox" checked={s.inAppEnabled} onChange={(e) => setS({ ...s, inAppEnabled: e.target.checked })} />In-app notification (AccuLedger buyers)</label>
      <label className="flex items-center gap-2"><input type="checkbox" checked={s.whatsappEnabled} disabled={!whatsappAvailable || (!canEnable && !initial.whatsappEnabled)} onChange={(e) => setS({ ...s, whatsappEnabled: e.target.checked })} />WhatsApp (only customers whose opt-in you recorded)</label>
      {!whatsappAvailable && <p className="text-xs text-[var(--muted)]">WhatsApp is not set up on this server (WHATSAPP_PROVIDER).</p>}
      <div><Button disabled={a.busy} onClick={save}>Save</Button></div>
      <Status m={a.msg} />
    </div>
  );
}
export function ReminderEmailToggle({ on }: { on: boolean }) {
  const a = useAct();
  return (
    <label className="flex items-center gap-2 text-sm">
      <input type="checkbox" checked={on} disabled={a.busy} onChange={(e) => a.run(() => setReminderEmailsAction(e.target.checked))} />
      Email me payment reminders from suppliers (in-app reminders always show)
      <Status m={a.msg} />
    </label>
  );
}
export function GstinCheckButton({ gstin, subject }: { gstin: string; subject: "OWN_PROFILE" | "CUSTOMER" | "SUPPLIER" }) {
  const a = useAct();
  return (
    <span className="inline-flex flex-wrap items-center gap-1 text-xs">
      <Button variant="ghost" disabled={a.busy} onClick={() => a.run(async () => { const x = await checkGstinAction(gstin, subject); return x.ok ? { ok: true, message: `${x.label}${x.cached ? " (cached)" : ""}` } : x; })}>Check GSTIN</Button>
      <Button variant="ghost" disabled={a.busy} onClick={() => a.run(async () => { const x = await checkGstinAction(gstin, subject, true); return x.ok ? { ok: true, message: x.label } : x; })}>Re-check now</Button>
      <Status m={a.msg} />
    </span>
  );
}
export function CustomerReminderForm({ customerId, email, optOut, whatsappOptIn = false }: { customerId: string; email: string | null; optOut: boolean; whatsappOptIn?: boolean }) {
  const a = useAct();
  const [f, setF] = useState({ email: email ?? "", optOut, wa: whatsappOptIn, source: "" });
  return (
    <span className="inline-flex flex-wrap items-center gap-1 text-xs">
      <input aria-label="Reminder email" placeholder="reminder email (off-platform only)" className="rounded border border-[var(--line)] px-1 py-0.5" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
      <label className="flex items-center gap-1"><input type="checkbox" checked={f.optOut} onChange={(e) => setF({ ...f, optOut: e.target.checked })} />opted out</label>
      <label className="flex items-center gap-1"><input type="checkbox" checked={f.wa} onChange={(e) => setF({ ...f, wa: e.target.checked })} />agreed to WhatsApp</label>
      {f.wa && !whatsappOptIn && <input aria-label="How they agreed" placeholder="how they agreed (e.g. order form 12 Nov)" className="rounded border border-[var(--line)] px-1 py-0.5" value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })} />}
      <Button variant="ghost" disabled={a.busy} onClick={() => a.run(() => updateCustomerRemindersAction({ customerId, reminderEmail: f.email, remindersOptOut: f.optOut, whatsappOptIn: f.wa, ...(f.source ? { whatsappOptInSource: f.source } : {}) }))}>Save</Button>
      <Status m={a.msg} />
    </span>
  );
}
