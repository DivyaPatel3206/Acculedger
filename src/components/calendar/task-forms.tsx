"use client";
import { useActionState, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { cn } from "@/lib/utils";
import { cancelTaskAction, completeTaskAction, createTaskAction, reopenTaskAction, rescheduleTaskAction, saveDeadlineAction, setDeadlineActiveAction } from "@/server/calendar/actions";

type R = { ok: boolean; message: string } | null;
const field = "mt-1 block w-full border border-[var(--line-strong)] px-2 text-[0.875rem]";
const label = "block text-[0.8125rem] text-[var(--ink-2)]";
const primary = "inline-flex min-h-11 items-center bg-[var(--brand)] px-4 text-[0.875rem] font-medium text-[var(--on-brand)] hover:bg-[var(--brand-hover)] disabled:opacity-50 sm:min-h-10";
const secondary = "inline-flex min-h-11 items-center border border-[var(--ink)] px-3 text-[0.8125rem] font-medium hover:bg-[var(--surface-1)] disabled:opacity-50 sm:min-h-9";
const Note = ({ r }: { r: R }) => (r ? <p role="status" className={cn("text-[0.8125rem]", r.ok ? "text-[var(--ok)]" : "text-[var(--danger)]")}>{r.message}</p> : null);

/** Add an internal task, a follow-up or a recurring-expense reminder. A plan only: no money record is created. */
export function AddTaskForm({ date }: { date: string }) {
  const [r, act, pending] = useActionState(createTaskAction, null);
  const [kind, setKind] = useState("TASK");
  return (
    <form action={act} className="space-y-gr-2">
      <label className={label}>What<input name="title" required maxLength={140} placeholder="Call Mehta Retail about bill 1043" className={field} /></label>
      <div className="grid grid-cols-2 gap-gr-2">
        <label className={label}>Date<input type="date" name="dueDate" required defaultValue={date} className={field} /></label>
        <label className={label}>Kind
          <select name="kind" value={kind} onChange={(e) => setKind(e.target.value)} className={field}>
            <option value="TASK">Task</option><option value="FOLLOW_UP">Customer or supplier follow-up</option>
            <option value="RECURRING_EXPENSE">Recurring expense</option><option value="RECONCILIATION">Reconciliation</option>
          </select>
        </label>
      </div>
      <div className="grid grid-cols-2 gap-gr-2">
        <label className={label}>Repeats
          <select name="recurrence" defaultValue={kind === "RECURRING_EXPENSE" ? "MONTHLY" : "NONE"} key={kind} className={field}>
            <option value="NONE">Does not repeat</option><option value="WEEKLY">Every week</option><option value="MONTHLY">Every month</option><option value="QUARTERLY">Every quarter</option><option value="YEARLY">Every year</option>
          </select>
        </label>
        {kind === "RECURRING_EXPENSE" && <label className={label}>Expected amount (₹)<input name="amount" inputMode="decimal" placeholder="18,500" className={cn(field, "figure")} /></label>}
      </div>
      <label className={label}>Note (optional)<textarea name="notes" rows={2} maxLength={1000} className={cn(field, "py-1")} /></label>
      {kind === "RECURRING_EXPENSE" && <p className="text-[0.75rem] text-[var(--muted)]">A reminder of an expected expense. It does not record an expense or a payment; record the bill when it arrives.</p>}
      <div className="flex items-center gap-3"><button type="submit" disabled={pending} className={primary}>{pending ? "Adding…" : "Add to calendar"}</button><Note r={r} /></div>
    </form>
  );
}

/** Done / reopen / cancel, and moving to another date with confirmation (the keyboard path for drag and drop). */
export function TaskActions({ taskId, status, dueDate }: { taskId: string; status: string; dueDate: string }) {
  const router = useRouter();
  const [r, setR] = useState<R>(null);
  const [to, setTo] = useState(dueDate);
  const [confirming, setConfirming] = useState(false);
  const [pending, start] = useTransition();
  const run = (f: () => Promise<{ ok: boolean; message: string }>) => start(async () => { const x = await f(); setR(x); setConfirming(false); if (x.ok) router.refresh(); });
  if (status === "CANCELLED") return <p className="text-[0.8125rem] text-[var(--muted)]">Cancelled.</p>;
  return (
    <div className="space-y-gr-2">
      <div className="flex flex-wrap gap-2">
        {status === "OPEN" ? <button type="button" disabled={pending} className={secondary} onClick={() => run(() => completeTaskAction(taskId))}>Mark done</button>
          : <button type="button" disabled={pending} className={secondary} onClick={() => run(() => reopenTaskAction(taskId))}>Reopen</button>}
        {status === "OPEN" && <button type="button" disabled={pending} className={cn(secondary, "border-[var(--line-strong)] text-[var(--ink-2)]")} onClick={() => run(() => cancelTaskAction(taskId))}>Cancel task</button>}
      </div>
      {status === "OPEN" && (
        <div className="flex flex-wrap items-end gap-2">
          <label className={label}>Move to<input type="date" value={to} onChange={(e) => { setTo(e.target.value); setConfirming(false); }} className={cn(field, "w-auto")} /></label>
          {to && to !== dueDate && !confirming && <button type="button" className={secondary} onClick={() => setConfirming(true)}>Move…</button>}
          {confirming && <><button type="button" disabled={pending} className={primary} onClick={() => run(() => rescheduleTaskAction(taskId, to))}>Confirm move</button><button type="button" className={secondary} onClick={() => setConfirming(false)}>Keep</button></>}
        </div>
      )}
      <Note r={r} />
    </div>
  );
}

const PRESETS = {
  custom: { code: "", label: "", frequency: "MONTHLY", dayOfMonth: "", monthsAfterPeriod: "1" },
  gstr1: { code: "GSTR1", label: "GSTR-1", frequency: "MONTHLY", dayOfMonth: "11", monthsAfterPeriod: "1" },
  gstr3b: { code: "GSTR3B", label: "GSTR-3B", frequency: "MONTHLY", dayOfMonth: "20", monthsAfterPeriod: "1" },
} as const;

/**
 * Add a tax or statutory deadline. Nothing is built in: the person enters the date and says where they checked it.
 * The two presets only fill the form with the dates monthly GST filers commonly use; they still have to be checked
 * and saved, because dates differ by registration type and are sometimes extended.
 */
export function DeadlineForm() {
  const [r, act, pending] = useActionState(saveDeadlineAction, null);
  const [p, setP] = useState<keyof typeof PRESETS>("custom");
  const [freq, setFreq] = useState<string>("MONTHLY");
  const v = PRESETS[p];
  return (
    <form action={act} className="space-y-gr-2" key={p}>
      <label className={label}>Start from
        <select value={p} onChange={(e) => { const k = e.target.value as keyof typeof PRESETS; setP(k); setFreq(PRESETS[k].frequency); }} className={field}>
          <option value="custom">A blank deadline</option>
          <option value="gstr1">GSTR-1, monthly filers (commonly the 11th)</option>
          <option value="gstr3b">GSTR-3B, monthly filers (commonly the 20th)</option>
        </select>
      </label>
      {p !== "custom" && <p className="border-l-2 border-[var(--warn-line)] bg-[var(--warn-bg)] px-gr-2 py-1 text-[0.75rem]">Check this date on the GST portal or with your tax professional before saving. Quarterly (QRMP) filers have different dates, and dates are sometimes extended.</p>}
      <div className="grid grid-cols-2 gap-gr-2">
        <label className={label}>Code<input name="code" required defaultValue={v.code} placeholder="TDS" maxLength={20} className={cn(field, "ref uppercase")} /></label>
        <label className={label}>Name<input name="label" required defaultValue={v.label} placeholder="TDS payment" maxLength={80} className={field} /></label>
      </div>
      <div className="grid grid-cols-3 gap-gr-2">
        <label className={label}>How often
          <select name="frequency" value={freq} onChange={(e) => setFreq(e.target.value)} className={field}>
            <option value="MONTHLY">Monthly</option><option value="QUARTERLY">Quarterly</option><option value="YEARLY">Yearly</option>
          </select>
        </label>
        <label className={label}>Day<input name="dayOfMonth" type="number" min={1} max={31} required defaultValue={v.dayOfMonth} className={cn(field, "figure")} /></label>
        {freq === "YEARLY" ? (
          <label className={label}>Month<select name="yearMonth" defaultValue="12" className={field}>{["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"].map((m, i) => <option key={m} value={i + 1}>{m}</option>)}</select></label>
        ) : (
          <label className={label}>Of the
            <select name="monthsAfterPeriod" defaultValue={v.monthsAfterPeriod} className={field}>
              <option value="0">same {freq === "QUARTERLY" ? "quarter's last month" : "month"}</option><option value="1">next month</option><option value="2">month after next</option>
            </select>
          </label>
        )}
      </div>
      <input type="hidden" name="leadDays" value="3" />
      <label className={label}>Where you checked this date<input name="source" required minLength={3} maxLength={200} placeholder="GST portal notice, or our CA" className={field} /></label>
      <div className="flex items-center gap-3"><button type="submit" disabled={pending} className={primary}>{pending ? "Saving…" : "Confirm and save"}</button><Note r={r} /></div>
    </form>
  );
}

export function DeadlineToggle({ id, active }: { id: string; active: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [r, setR] = useState<R>(null);
  return (
    <span className="inline-flex items-center gap-2">
      <button type="button" disabled={pending} className="inline-flex min-h-11 items-center text-[0.8125rem] font-medium text-[var(--brand)] underline decoration-[var(--line-strong)] underline-offset-4 sm:min-h-8"
        onClick={() => start(async () => { const x = await setDeadlineActiveAction(id, !active); setR(x); if (x.ok) router.refresh(); })}>{active ? "Turn off" : "Turn on"}</button>
      {r && !r.ok && <Note r={r} />}
    </span>
  );
}
