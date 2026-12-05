import "server-only";
import { randomUUID } from "node:crypto";
import { withTenant, type Tx } from "@/server/db/tenant";
import { assertCan, can, ForbiddenError, type Actor } from "@/server/security/permissions";
import { ctxFor } from "@/server/services/business-profile.service";
import { recordAudit } from "@/server/services/audit.service";
import { RuleError } from "@/server/db/pg-errors";
import { latePaymentRisk } from "@/server/analytics/analytics.service";
import { localDate } from "@/server/reminders/plan";
import { getEnv } from "@/lib/env";
import { inrCompact } from "@/lib/format";
import {
  addDays, deadlineOccurrences, isIsoDate, nextOccurrence, projectOccurrences, sortEvents, stateFor,
  type CalEvent, type Category, type Deadline, type Frequency, type Recurrence,
} from "@/lib/calendar";

/**
 * Financial calendar service. A time layer over records that already exist: bills (issue and due dates), payments,
 * cheques, reminders and bank lines are read here and never copied, so the calendar cannot drift from the books.
 * Each source is shown only to roles that may read it, and every query runs under row-level security.
 * Only two things are stored for the calendar itself: internal tasks (with an append-only history) and the
 * compliance deadlines a business configures. A deadline is a reminder; AccuLedger never files a return.
 */
const LIVE = ["ISSUED", "PARTIALLY_PAID", "PAID"] as const;
const OPEN = ["ISSUED", "PARTIALLY_PAID"] as const;
const SETTLED = ["CAPTURED", "MANUALLY_RECORDED"] as const;
const day = (iso: string) => new Date(`${iso}T00:00:00Z`);
const isoOf = (d: Date) => d.toISOString().slice(0, 10);
const tz = () => getEnv().APP_TIMEZONE;
const MAX_RANGE_DAYS = 62;
const TASK_CATEGORY: Record<string, Category> = { TASK: "ACTIVITY", FOLLOW_UP: "ACTIVITY", RECURRING_EXPENSE: "PAYMENT", RECONCILIATION: "RECONCILIATION" };
const TASK_WORD: Record<string, string> = { TASK: "Task", FOLLOW_UP: "Follow-up", RECURRING_EXPENSE: "Recurring expense", RECONCILIATION: "Reconciliation" };

/** Who may see the calendar at all: a member who can read at least one of its sources. */
export function canSeeCalendar(actor: Actor, orgId: string) {
  return !!actor.membership && actor.membership.orgId === orgId && (["sales:read", "purchases:read", "payments:read", "gst:read", "receivables:read"] as const).some((a) => can(actor, a, { orgId }));
}
/** Tasks may be added and moved by anyone who works on bills or payments. */
export function canWriteTasks(actor: Actor, orgId: string) {
  return (["sales:write", "purchases:write", "payments:write"] as const).some((a) => can(actor, a, { orgId }));
}
function assertTasks(actor: Actor, orgId: string) {
  if (!canWriteTasks(actor, orgId)) throw new ForbiddenError("sales:write");
}

export type CalendarData = Awaited<ReturnType<typeof calendarEvents>>;

/** Every event in [from, to] the person may see, plus open items that fell due before `from`. */
export async function calendarEvents(actor: Actor, orgId: string, from: string, to: string, today = localDate(new Date(), tz())) {
  if (!canSeeCalendar(actor, orgId)) throw new ForbiddenError("reports:read");
  if (!isIsoDate(from) || !isIsoDate(to) || from > to || (day(to).getTime() - day(from).getTime()) / 86_400_000 > MAX_RANGE_DAYS) throw new RuleError("Choose a period of at most two months.", "22023");
  const may = (a: Parameters<typeof can>[1]) => can(actor, a, { orgId });
  const sides = [
    ...(may("sales:read") ? [{ kind: "SALES" as const, dir: "IN" as const, path: "/sales" }] : []),
    ...(may("purchases:read") ? [{ kind: "PURCHASE" as const, dir: "OUT" as const, path: "/purchases" }] : []),
  ];
  const f = day(from), t = day(to), tEnd = day(addDays(to, 1));

  const base = await withTenant(ctxFor(actor, orgId), async (tx) => {
    const events: CalEvent[] = [];
    const overdue: CalEvent[] = [];
    for (const sd of sides) {
      const label = sd.kind === "SALES" ? { issued: "Bill sent", due: "To collect" } : { issued: "Bill received", due: "To pay" };
      const [issued, due, late] = await Promise.all([
        tx.invoice.findMany({ where: { orgId, kind: sd.kind, status: { in: [...LIVE] }, issueDate: { gte: f, lte: t } }, select: { id: true, number: true, buyerName: true, sellerName: true, totalPaise: true, issueDate: true }, take: 500 }),
        tx.invoice.findMany({ where: { orgId, kind: sd.kind, status: { in: [...LIVE] }, dueDate: { gte: f, lte: t } }, select: { id: true, number: true, buyerName: true, sellerName: true, totalPaise: true, paidPaise: true, creditedPaise: true, dueDate: true }, take: 500 }),
        tx.invoice.findMany({ where: { orgId, kind: sd.kind, status: { in: [...OPEN] }, dueDate: { lt: day(from < today ? from : today) } }, orderBy: { dueDate: "asc" }, select: { id: true, number: true, buyerName: true, sellerName: true, totalPaise: true, paidPaise: true, creditedPaise: true, dueDate: true }, take: 20 }),
      ]);
      const party = (i: { buyerName: string | null; sellerName: string | null }) => (sd.kind === "SALES" ? i.buyerName : i.sellerName) ?? "Unknown party";
      const href = (id: string) => `${sd.path}?show=all&bill=${id}#bills`;
      for (const i of issued) events.push({ id: `inv-issued:${i.id}`, date: isoOf(i.issueDate), category: "INVOICE", kind: "invoice_issued", title: `${label.issued} ${i.number}`, short: i.number, detail: party(i), amountPaise: String(i.totalPaise), direction: sd.dir, state: "CONFIRMED", href: href(i.id) });
      const dueEvent = (i: (typeof due)[number], outside = false): CalEvent => {
        const open = i.totalPaise - i.paidPaise - i.creditedPaise, date = isoOf(i.dueDate!);
        const state = stateFor(date, today, open > 0n, "scheduled");
        return { id: `inv-due:${i.id}`, date, category: "INVOICE", kind: "invoice_due", title: `${label.due}: ${i.number}`, short: `${sd.dir === "IN" ? "In" : "Out"} ${i.number}`, detail: `${party(i)}${state === "DONE" ? " · paid" : outside ? " · past its due date" : ""}`, amountPaise: String(open > 0n ? open : i.totalPaise), direction: sd.dir, state, href: href(i.id) };
      };
      for (const i of due) events.push(dueEvent(i));
      for (const i of late) if (i.totalPaise - i.paidPaise - i.creditedPaise > 0n) overdue.push(dueEvent(i, true));
    }

    if (may("payments:read")) {
      const [pays, cheques, lines] = await Promise.all([
        tx.payment.findMany({ where: { orgId, status: { in: [...SETTLED] }, reversedAt: null, receivedAt: { gte: day(addDays(from, -1)), lt: day(addDays(to, 2)) } }, select: { id: true, amountPaise: true, direction: true, method: true, receivedAt: true, invoiceId: true, invoice: { select: { number: true, buyerName: true, sellerName: true } } }, take: 500 }),
        tx.cheque.findMany({ where: { orgId, status: { in: ["RECEIVED", "DEPOSITED"] }, chequeDate: { gte: f, lte: t } }, select: { id: true, chequeNumber: true, drawerName: true, status: true, chequeDate: true, payment: { select: { amountPaise: true, direction: true, invoiceId: true } } }, take: 200 }),
        tx.bankStatementLine.groupBy({ by: ["txnDate"], where: { orgId, status: { in: ["UNMATCHED", "SUGGESTED"] }, txnDate: { gte: f, lte: t } }, _count: { _all: true }, _sum: { amountPaise: true } }),
      ]);
      for (const p of pays) {
        const date = localDate(p.receivedAt!, tz());
        if (date < from || date > to) continue;
        const who = p.invoice ? ` · ${(p.direction === "IN" ? p.invoice.buyerName : p.invoice.sellerName) ?? p.invoice.number}` : "";
        events.push({ id: `pay:${p.id}`, date, category: "PAYMENT", kind: p.direction === "IN" ? "payment_in" : "payment_out", title: p.direction === "IN" ? "Payment received" : "Payment made", short: `${p.direction === "IN" ? "+" : "−"}${inrCompact(p.amountPaise)}`, detail: `${p.method.toLowerCase().replaceAll("_", " ")}${who}`, amountPaise: String(p.amountPaise), direction: p.direction === "IN" ? "IN" : "OUT", state: "CONFIRMED", href: p.invoiceId ? `/passport/${p.invoiceId}` : "/payments" });
      }
      for (const c of cheques) {
        const date = isoOf(c.chequeDate);
        events.push({ id: `chq:${c.id}`, date, category: "PAYMENT", kind: "cheque", title: c.status === "RECEIVED" ? `Cheque ${c.chequeNumber} to deposit` : `Cheque ${c.chequeNumber} to clear`, short: `Cheque ${c.chequeNumber}`, detail: `${c.drawerName ?? "Cheque"} · counts as paid only once it clears`, amountPaise: String(c.payment.amountPaise), direction: c.payment.direction === "OUT" ? "OUT" : "IN", state: stateFor(date, today, true, "scheduled"), href: "/payments#cheques" });
      }
      for (const g of lines) {
        const date = isoOf(g.txnDate), n = g._count._all;
        events.push({ id: `bank:${date}`, date, category: "RECONCILIATION", kind: "bank_to_match", title: `${n} bank ${n === 1 ? "entry" : "entries"} to match`, short: `${n} to match`, detail: "In the bank, not yet matched with your books", amountPaise: null, state: "SCHEDULED", href: "/payments/bank-statement#to-match" });
      }
    }

    if (may("receivables:read")) {
      const rem = await tx.paymentReminder.findMany({ where: { orgId, status: { in: ["SCHEDULED", "APPROVED", "SENT"] }, scheduledFor: { gte: day(addDays(from, -1)), lt: day(addDays(to, 2)) } }, select: { id: true, status: true, channel: true, scheduledFor: true, sentAt: true, invoiceId: true, outstandingPaise: true, invoice: { select: { number: true, buyerName: true } } }, take: 300 });
      for (const r of rem) {
        const date = localDate(r.sentAt ?? r.scheduledFor!, tz());
        if (date < from || date > to) continue;
        events.push({ id: `rem:${r.id}`, date, category: "PAYMENT", kind: "reminder", title: r.status === "SENT" ? `Reminder sent: ${r.invoice.number}` : `Reminder planned: ${r.invoice.number}`, short: `Reminder ${r.invoice.number}`, detail: `${r.invoice.buyerName ?? "Customer"} · ${r.channel.toLowerCase()}`, amountPaise: r.outstandingPaise != null ? String(r.outstandingPaise) : null, direction: "IN", state: r.status === "SENT" ? "CONFIRMED" : "SCHEDULED", href: "/payments/reminders" });
      }
    }

    let deadlinesConfigured = false;
    if (may("gst:read")) {
      const rows = await tx.complianceDeadline.findMany({ where: { orgId, active: true } });
      deadlinesConfigured = rows.length > 0;
      for (const d of rows) {
        const def: Deadline = { id: d.id, code: d.code, label: d.label, frequency: d.frequency as Frequency, dayOfMonth: d.dayOfMonth, monthsAfterPeriod: d.monthsAfterPeriod, yearMonth: d.yearMonth };
        for (const o of deadlineOccurrences(def, from, to)) {
          const past = o.date < today;
          events.push({ id: `due:${d.id}:${o.date}`, date: o.date, category: "COMPLIANCE", kind: "compliance_deadline", title: `${d.label} due · ${o.period}`, short: d.label,
            detail: past ? "The date has passed. AccuLedger does not know whether it was filed." : `Reminder from the dates you configured${d.source ? ` (${d.source})` : ""}. AccuLedger prepares figures; filing is done by you.`,
            amountPaise: null, state: "SCHEDULED", href: d.frequency === "MONTHLY" ? `/gst-reports/returns?period=${o.periodFrom.slice(0, 7)}` : "/gst-reports" });
        }
      }
    }

    // Internal tasks the person may see (every member): in range, plus open ones already past.
    const [tasks, oldTasks, moved] = await Promise.all([
      tx.calendarTask.findMany({ where: { orgId, status: { in: ["OPEN", "DONE"] }, dueDate: { gte: f, lte: t } }, take: 500 }),
      tx.calendarTask.findMany({ where: { orgId, status: "OPEN", dueDate: { lt: day(from < today ? from : today) } }, orderBy: { dueDate: "asc" }, take: 20 }),
      tx.calendarTaskEvent.findMany({ where: { orgId, action: "RESCHEDULED", task: { dueDate: { gte: day(addDays(from, -400)), lte: t } } }, select: { taskId: true }, distinct: ["taskId"], take: 1000 }),
    ]);
    const wasMoved = new Set(moved.map((m) => m.taskId));
    const taskEvent = (k: (typeof tasks)[number]): CalEvent => {
      const date = isoOf(k.dueDate);
      return { id: `task:${k.id}`, date, category: TASK_CATEGORY[k.kind] ?? "ACTIVITY", kind: "task", title: k.title, detail: [TASK_WORD[k.kind] ?? "Task", k.recurrence !== "NONE" ? `repeats ${k.recurrence.toLowerCase()}` : null, k.kind === "RECURRING_EXPENSE" ? "expected, not recorded" : null].filter(Boolean).join(" · "),
        amountPaise: k.amountPaise != null ? String(k.amountPaise) : null, direction: k.kind === "RECURRING_EXPENSE" ? "OUT" : undefined, state: stateFor(date, today, k.status === "OPEN", "scheduled"), href: `/calendar?view=day&date=${date}&task=${k.id}`, taskId: k.id, rescheduled: wasMoved.has(k.id) };
    };
    for (const k of tasks) {
      events.push(taskEvent(k));
      if (k.status === "OPEN" && k.recurrence !== "NONE")
        for (const d of projectOccurrences(isoOf(k.dueDate), k.recurrence as Recurrence, from, to, 40))
          events.push({ id: `repeat:${k.id}:${d}`, date: d, category: TASK_CATEGORY[k.kind] ?? "ACTIVITY", kind: "task_repeat", title: k.title, detail: `Repeat of a ${TASK_WORD[k.kind]?.toLowerCase() ?? "task"}; it appears once the current one is done`, amountPaise: k.amountPaise != null ? String(k.amountPaise) : null, direction: k.kind === "RECURRING_EXPENSE" ? "OUT" : undefined, state: "PREDICTED", href: `/calendar?view=day&date=${isoOf(k.dueDate)}&task=${k.id}` });
    }
    // Open repeating tasks dated before the window still project into it.
    for (const k of oldTasks) {
      overdue.push(taskEvent(k));
      if (k.recurrence !== "NONE")
        for (const d of projectOccurrences(isoOf(k.dueDate), k.recurrence as Recurrence, from, to, 40))
          events.push({ id: `repeat:${k.id}:${d}`, date: d, category: TASK_CATEGORY[k.kind] ?? "ACTIVITY", kind: "task_repeat", title: k.title, detail: "Repeat; it appears once the earlier one is done", amountPaise: k.amountPaise != null ? String(k.amountPaise) : null, state: "PREDICTED", href: `/calendar?view=day&date=${isoOf(k.dueDate)}&task=${k.id}` });
    }
    return { events, overdue, deadlinesConfigured };
  });

  // Expected payments: open sales bills whose late-payment risk is high or medium, from this business's own history.
  if (may("receivables:read") && may("sales:read")) {
    const risk = await latePaymentRisk(actor, orgId).catch(() => null);
    for (const r of risk?.rows ?? []) {
      if (r.band === "LOW" || r.dueDate < from || r.dueDate > to) continue;
      base.events.push({ id: `risk:${r.id}`, date: r.dueDate, category: "PAYMENT", kind: "payment_expected", title: `Likely late: ${r.number}`, short: `Late? ${r.number}`, detail: `${r.party ?? "Customer"} · ${r.band === "HIGH" ? "high" : "medium"} late-payment risk, estimated from how they paid before. An estimate, not a fact.`, amountPaise: String(r.outstandingPaise), direction: "IN", state: "PREDICTED", href: r.href });
    }
  }
  return { ...base, events: sortEvents(base.events), overdue: sortEvents(base.overdue), today, from, to, may: { tasks: canWriteTasks(actor, orgId), deadlines: may("gst:write"), gst: may("gst:read") } };
}

// ───────────── Tasks ─────────────
export type TaskInput = { title: string; notes?: string | null; dueDate: string; kind: "TASK" | "FOLLOW_UP" | "RECURRING_EXPENSE" | "RECONCILIATION"; recurrence: Recurrence; amountPaise?: bigint | null; customerId?: string | null; supplierId?: string | null };

export async function createTask(actor: Actor, orgId: string, input: TaskInput) {
  assertTasks(actor, orgId);
  if (!isIsoDate(input.dueDate)) throw new RuleError("Choose a valid date.", "22023");
  const id = randomUUID();
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    await tx.calendarTask.create({ data: {
      id, orgId, kind: input.kind, title: input.title.trim(), notes: input.notes?.trim() || null, dueDate: day(input.dueDate), recurrence: input.recurrence,
      anchorDay: input.recurrence === "NONE" ? null : Number(input.dueDate.slice(8, 10)), amountPaise: input.amountPaise ?? null,
      customerId: input.customerId ?? null, supplierId: input.supplierId ?? null, seriesId: input.recurrence === "NONE" ? null : id, createdBy: actor.userId,
    } });
    await tx.calendarTaskEvent.create({ data: { orgId, taskId: id, action: "CREATED", toDate: day(input.dueDate), actorId: actor.userId } });
    await recordAudit(tx, { orgId, actor, action: "calendar.task_created", entityType: "calendar_task", entityId: id, after: { kind: input.kind, dueDate: input.dueDate, recurrence: input.recurrence } });
    return { id };
  });
}

async function openTask(tx: Tx, orgId: string, taskId: string) {
  const k = await tx.calendarTask.findFirst({ where: { id: taskId, orgId } });
  if (!k) throw new RuleError("That task was not found.", "P0002");
  return k;
}

/** Move an open task to another date. The move is kept in the task's history. */
export async function rescheduleTask(actor: Actor, orgId: string, taskId: string, toDate: string, note?: string | null) {
  assertTasks(actor, orgId);
  if (!isIsoDate(toDate)) throw new RuleError("Choose a valid date.", "22023");
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const k = await openTask(tx, orgId, taskId);
    if (k.status !== "OPEN") throw new RuleError("Only an open task can be moved.", "23514");
    const fromDate = isoOf(k.dueDate);
    if (fromDate === toDate) return { moved: false };
    await tx.calendarTask.update({ where: { id: k.id }, data: { dueDate: day(toDate), updatedAt: new Date() } });
    await tx.calendarTaskEvent.create({ data: { orgId, taskId: k.id, action: "RESCHEDULED", fromDate: k.dueDate, toDate: day(toDate), note: note?.trim().slice(0, 500) || null, actorId: actor.userId } });
    await recordAudit(tx, { orgId, actor, action: "calendar.task_rescheduled", entityType: "calendar_task", entityId: k.id, before: { dueDate: fromDate }, after: { dueDate: toDate } });
    return { moved: true };
  });
}

/** Mark an open task done. A repeating task gets its next occurrence (one open occurrence per series). */
export async function completeTask(actor: Actor, orgId: string, taskId: string) {
  assertTasks(actor, orgId);
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const k = await openTask(tx, orgId, taskId);
    if (k.status !== "OPEN") throw new RuleError("This task is not open.", "23514");
    await tx.calendarTask.update({ where: { id: k.id }, data: { status: "DONE", completedAt: new Date(), completedBy: actor.userId, updatedAt: new Date() } });
    await tx.calendarTaskEvent.create({ data: { orgId, taskId: k.id, action: "COMPLETED", actorId: actor.userId } });
    let next: string | null = null;
    if (k.recurrence !== "NONE") {
      next = nextOccurrence(isoOf(k.dueDate), k.recurrence as Recurrence, k.anchorDay ?? undefined);
      if (next) {
        const id = randomUUID();
        await tx.calendarTask.create({ data: { id, orgId, kind: k.kind, title: k.title, notes: k.notes, dueDate: day(next), recurrence: k.recurrence, anchorDay: k.anchorDay, amountPaise: k.amountPaise, customerId: k.customerId, supplierId: k.supplierId, invoiceId: k.invoiceId, seriesId: k.seriesId ?? k.id, createdBy: actor.userId } });
        await tx.calendarTaskEvent.create({ data: { orgId, taskId: id, action: "CREATED", toDate: day(next), note: "Next repeat, created when the previous one was done", actorId: actor.userId } });
      }
    }
    await recordAudit(tx, { orgId, actor, action: "calendar.task_completed", entityType: "calendar_task", entityId: k.id, after: { next } });
    return { next };
  });
}

/** Undo "done" (for example, marked by mistake). Refused when the next repeat already exists and is open. */
export async function reopenTask(actor: Actor, orgId: string, taskId: string) {
  assertTasks(actor, orgId);
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const k = await openTask(tx, orgId, taskId);
    if (k.status !== "DONE") throw new RuleError("Only a finished task can be reopened.", "23514");
    if (k.seriesId && (await tx.calendarTask.count({ where: { orgId, seriesId: k.seriesId, status: "OPEN" } }))) throw new RuleError("The next repeat of this task is already open. Move or finish that one instead.", "23514");
    await tx.calendarTask.update({ where: { id: k.id }, data: { status: "OPEN", completedAt: null, completedBy: null, updatedAt: new Date() } });
    await tx.calendarTaskEvent.create({ data: { orgId, taskId: k.id, action: "REOPENED", actorId: actor.userId } });
    await recordAudit(tx, { orgId, actor, action: "calendar.task_reopened", entityType: "calendar_task", entityId: k.id });
    return { ok: true };
  });
}

/** Cancel an open task (tasks are never deleted, so the history stays). A cancelled repeat stops the series. */
export async function cancelTask(actor: Actor, orgId: string, taskId: string) {
  assertTasks(actor, orgId);
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const k = await openTask(tx, orgId, taskId);
    if (k.status !== "OPEN") throw new RuleError("Only an open task can be cancelled.", "23514");
    await tx.calendarTask.update({ where: { id: k.id }, data: { status: "CANCELLED", updatedAt: new Date() } });
    await tx.calendarTaskEvent.create({ data: { orgId, taskId: k.id, action: "CANCELLED", actorId: actor.userId } });
    await recordAudit(tx, { orgId, actor, action: "calendar.task_cancelled", entityType: "calendar_task", entityId: k.id });
    return { ok: true };
  });
}

/** One task with its full history (created, moved, done, reopened, cancelled), newest last. */
export async function taskWithHistory(actor: Actor, orgId: string, taskId: string) {
  if (!canSeeCalendar(actor, orgId)) throw new ForbiddenError("reports:read");
  if (!/^[0-9a-f-]{36}$/.test(taskId)) return null;
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const k = await tx.calendarTask.findFirst({ where: { id: taskId, orgId }, include: { events: { orderBy: { at: "asc" }, take: 100 } } });
    if (!k) return null;
    const ids = [...new Set([k.createdBy, ...k.events.map((e) => e.actorId)])];
    const users = await tx.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, email: true } });
    const who = new Map(users.map((u) => [u.id, u.name || u.email]));
    return {
      id: k.id, title: k.title, notes: k.notes, kind: k.kind, status: k.status, dueDate: isoOf(k.dueDate), recurrence: k.recurrence, amountPaise: k.amountPaise,
      history: k.events.map((e) => ({ action: e.action, fromDate: e.fromDate ? isoOf(e.fromDate) : null, toDate: e.toDate ? isoOf(e.toDate) : null, note: e.note, at: e.at.toISOString(), by: who.get(e.actorId) ?? "A team member" })),
    };
  });
}

// ───────────── Compliance deadlines (configured and confirmed by the business) ─────────────
export async function listDeadlines(actor: Actor, orgId: string) {
  assertCan(actor, "gst:read", { orgId });
  return withTenant(ctxFor(actor, orgId), (tx) => tx.complianceDeadline.findMany({ where: { orgId }, orderBy: [{ active: "desc" }, { frequency: "asc" }, { dayOfMonth: "asc" }] }));
}

export type DeadlineInput = { id?: string | null; code: string; label: string; frequency: Frequency; dayOfMonth: number; monthsAfterPeriod: number; yearMonth?: number | null; leadDays: number; source?: string | null; active?: boolean };

/** Add or change a deadline. Saving confirms it: the person's name and time are recorded with it. */
export async function saveDeadline(actor: Actor, orgId: string, input: DeadlineInput) {
  assertCan(actor, "gst:write", { orgId });
  const data = {
    label: input.label.trim(), frequency: input.frequency, dayOfMonth: input.dayOfMonth, monthsAfterPeriod: input.monthsAfterPeriod,
    yearMonth: input.frequency === "YEARLY" ? (input.yearMonth ?? null) : null, leadDays: input.leadDays, source: input.source?.trim() || null,
    active: input.active ?? true, confirmedBy: actor.userId, confirmedAt: new Date(), updatedAt: new Date(),
  };
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    if (input.id) {
      const before = await tx.complianceDeadline.findFirst({ where: { id: input.id, orgId } });
      if (!before) throw new RuleError("That deadline was not found.", "P0002");
      await tx.complianceDeadline.update({ where: { id: before.id }, data });
      await recordAudit(tx, { orgId, actor, action: "calendar.deadline_changed", entityType: "compliance_deadline", entityId: before.id, before: { label: before.label, frequency: before.frequency, dayOfMonth: before.dayOfMonth, monthsAfterPeriod: before.monthsAfterPeriod, active: before.active }, after: { label: data.label, frequency: data.frequency, dayOfMonth: data.dayOfMonth, monthsAfterPeriod: data.monthsAfterPeriod, active: data.active } });
      return { id: before.id };
    }
    const row = await tx.complianceDeadline.create({ data: { ...data, orgId, code: input.code } });
    await recordAudit(tx, { orgId, actor, action: "calendar.deadline_added", entityType: "compliance_deadline", entityId: row.id, after: { code: input.code, label: data.label, frequency: data.frequency, dayOfMonth: data.dayOfMonth, monthsAfterPeriod: data.monthsAfterPeriod } });
    return { id: row.id };
  });
}

/** Turn a deadline off (it stops showing) or back on. Deadlines are never deleted, so their history stays. */
export async function setDeadlineActive(actor: Actor, orgId: string, id: string, active: boolean) {
  assertCan(actor, "gst:write", { orgId });
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const d = await tx.complianceDeadline.findFirst({ where: { id, orgId } });
    if (!d) throw new RuleError("That deadline was not found.", "P0002");
    if (d.active === active) return { changed: false };
    await tx.complianceDeadline.update({ where: { id }, data: { active, updatedAt: new Date() } });
    await recordAudit(tx, { orgId, actor, action: active ? "calendar.deadline_on" : "calendar.deadline_off", entityType: "compliance_deadline", entityId: id });
    return { changed: true };
  });
}
