import Link from "next/link";
import { ArrowLeft, ArrowRight, Download } from "lucide-react";
import { getCurrentActor } from "@/server/auth/session";
import { calendarEvents, canSeeCalendar, listDeadlines, taskWithHistory } from "@/server/calendar/calendar.service";
import { localDate } from "@/server/reminders/plan";
import { getEnv } from "@/lib/env";
import {
  addDays, byDate, CATEGORIES, CATEGORY_LABEL, expectedCash, isIsoDate, monthGrid, parseCategories, parseView, rangeFor, STATE_LABEL, step,
  weekDates, type CalEvent, type Category, type View,
} from "@/lib/calendar";
import { GoldenSplit, Layer, PageHeader } from "@/components/page-layout";
import { EmptyState } from "@/components/states";
import { GoldenSpiral } from "@/components/golden-spiral";
import { EventMark, Legend } from "@/components/calendar/marks";
import { MonthGrid } from "@/components/calendar/month-grid";
import { AddTaskForm, DeadlineForm, DeadlineToggle, TaskActions } from "@/components/calendar/task-forms";
import { cn } from "@/lib/utils";
import { inr, inrWhole, shortDate } from "@/lib/format";

export const metadata = { title: "Financial calendar" };

/**
 * Financial calendar (Swiss editorial planner × golden ratio). The calendar canvas takes 61.8%; the selected date,
 * open items, tasks and tax dates sit in the 38.2% agenda column. Four views (month, week, day, agenda) share one
 * address: ?view=…&date=…&cats=…, so every state can be linked, reloaded and used without script.
 * Every event opens the workflow it belongs to; only internal tasks can be completed or moved from here.
 */
const VIEW_LABEL: Record<View, string> = { month: "Month", week: "Week", day: "Day", agenda: "Agenda" };
const fmt = (d: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-IN", { ...o, timeZone: "UTC" }).format(new Date(`${d}T00:00:00Z`));
const fyOf = (d: string) => { const y = Number(d.slice(0, 4)), m = Number(d.slice(5, 7)); const s = m >= 4 ? y : y - 1; return `FY ${s}–${String(s + 1).slice(2)}`; };

export default async function CalendarPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const s = await getCurrentActor();
  const orgId = s?.actor.membership?.orgId;
  if (!s || !orgId || !canSeeCalendar(s.actor, orgId)) return <PageHeader kicker="Financial calendar" title="Financial calendar" sub="Your role does not include bills, payments or GST, so there is nothing to show here." />;
  const sp = await searchParams;
  const today = localDate(new Date(), getEnv().APP_TIMEZONE);
  const view = parseView(sp.view);
  const date = isIsoDate(sp.date) ? sp.date : today;
  const cats = parseCategories(sp.cats);
  const taskId = typeof sp.task === "string" ? sp.task : null;
  const range = rangeFor(view, date);
  const [d, task] = await Promise.all([
    calendarEvents(s.actor, orgId, range.from, range.to, today),
    taskId ? taskWithHistory(s.actor, orgId, taskId) : Promise.resolve(null),
  ]);
  const configured = d.may.gst ? await listDeadlines(s.actor, orgId) : [];
  const shown = d.events.filter((e) => cats.includes(e.category));
  const overdue = d.overdue.filter((e) => cats.includes(e.category));
  const catsQs = cats.length === CATEGORIES.length ? "" : `&cats=${cats.join(",")}`;
  const href = (o: { view?: View; date?: string; cats?: Category[] | null } = {}) => {
    const c = o.cats === undefined ? catsQs : o.cats && o.cats.length && o.cats.length < CATEGORIES.length ? `&cats=${o.cats.join(",")}` : "";
    return `/calendar?view=${o.view ?? view}&date=${o.date ?? date}${c}`;
  };
  const toggle = (c: Category) => { const all = cats.length === CATEGORIES.length; const next = all ? [c] : cats.includes(c) ? cats.filter((x) => x !== c) : [...cats, c]; return next.length ? next : null; };
  const title = view === "month" ? fmt(date, { month: "long", year: "numeric" })
    : view === "week" ? `${fmt(range.from, { day: "numeric", month: "short" })} – ${fmt(range.to, { day: "numeric", month: "short", year: "numeric" })}`
    : view === "day" ? fmt(date, { weekday: "long", day: "numeric", month: "long", year: "numeric" })
    : `From ${fmt(date, { day: "numeric", month: "long", year: "numeric" })}`;
  const selected = byDate(shown).get(date) ?? [];

  return (
    <div className="space-y-gr-5">
      <PageHeader editorial kicker={`AccuLedger. ${fyOf(date)} / Financial calendar / 02`} title={title}
        sub="Bills, payments, reminders, bank matching and your own tasks on one time line. Each item opens where its work is done." />

      <div className="flex flex-wrap items-end justify-between gap-gr-3">
        <nav aria-label="Calendar view" className="flex gap-gr-4 border-b border-[var(--line)]">
          {(["month", "week", "day", "agenda"] as View[]).map((v) => (
            <Link key={v} href={href({ view: v })} aria-current={v === view ? "page" : undefined}
              className={cn("inline-flex min-h-11 items-center border-b-2 px-1 text-[0.875rem] font-medium sm:min-h-9", v === view ? "border-[var(--ink)] text-[var(--ink)]" : "border-transparent text-[var(--ink-2)] hover:text-[var(--ink)]")}>{VIEW_LABEL[v]}</Link>
          ))}
        </nav>
        <nav aria-label="Move through dates" className="flex items-center gap-1">
          <Link href={href({ date: step(view, date, -1) })} className="grid h-11 w-11 place-items-center border border-[var(--line-strong)] hover:bg-[var(--surface-1)] sm:h-9 sm:w-9" aria-label={`Previous ${view === "agenda" ? "30 days" : view}`}><ArrowLeft size={16} aria-hidden /></Link>
          <Link href={href({ date: today })} className="inline-flex min-h-11 items-center border border-[var(--line-strong)] px-3 text-[0.8125rem] font-medium hover:bg-[var(--surface-1)] sm:min-h-9">Today</Link>
          <Link href={href({ date: step(view, date, 1) })} className="grid h-11 w-11 place-items-center border border-[var(--line-strong)] hover:bg-[var(--surface-1)] sm:h-9 sm:w-9" aria-label={`Next ${view === "agenda" ? "30 days" : view}`}><ArrowRight size={16} aria-hidden /></Link>
        </nav>
      </div>
      <nav aria-label="Show categories" className="-mt-gr-2 flex flex-wrap gap-x-gr-3 gap-y-1">
        {CATEGORIES.map((c) => {
          const on = cats.includes(c);
          return (
            <Link key={c} href={href({ cats: toggle(c) })} aria-pressed={on}
              className={cn("inline-flex min-h-11 items-center gap-1.5 text-[0.8125rem] sm:min-h-8", on ? "text-[var(--ink)]" : "text-[var(--muted)] line-through decoration-[var(--line-strong)]")}>
              <EventMark category={c} state={on ? "CONFIRMED" : "DONE"} />{CATEGORY_LABEL[c]}
            </Link>
          );
        })}
      </nav>

      <GoldenSplit sideLabel="Selected date and agenda"
        main={<>
          {view === "month" && <MonthGrid weeks={monthGrid(date)} events={shown} today={today} selected={date} qs={catsQs} canMove={d.may.tasks} />}
          {view === "week" && <WeekView events={shown} date={date} today={today} hrefFor={(x) => href({ view: "day", date: x })} />}
          {view === "day" && <DayView events={selected} today={today} canMove={d.may.tasks} />}
          {view === "agenda" && <AgendaView events={shown} from={range.from} to={range.to} today={today} hrefFor={(x) => href({ view: "day", date: x })} />}
        </>}
        side={<>
          {task && (
            <section aria-labelledby="task-h" className="al-enter space-y-gr-3 border-t-2 border-[var(--ink)] bg-[var(--surface-0)] p-gr-4">
              <div>
                <p className="kicker">Task / {task.kind.replaceAll("_", " ").toLowerCase()}</p>
                <h2 id="task-h" className="mt-gr-1 text-[1.125rem] font-semibold leading-7">{task.title}</h2>
                <p className="text-[0.8125rem] text-[var(--ink-2)]">Due {shortDate(task.dueDate)}{task.recurrence !== "NONE" ? ` · repeats ${task.recurrence.toLowerCase()}` : ""}{task.amountPaise != null ? <> · expected <span className="figure">{inr(task.amountPaise)}</span></> : null}</p>
                {task.notes && <p className="mt-gr-2 whitespace-pre-wrap text-[0.875rem]">{task.notes}</p>}
              </div>
              {d.may.tasks && <TaskActions taskId={task.id} status={task.status} dueDate={task.dueDate} />}
              <div>
                <p className="kicker">History</p>
                <ol className="mt-gr-1 space-y-1 border-l border-[var(--line)] pl-gr-3 text-[0.8125rem]">
                  {task.history.map((h, i) => (
                    <li key={i}><span className="figure text-[var(--muted)]">{shortDate(h.at)}</span> · {h.action === "RESCHEDULED" ? <>moved from {shortDate(h.fromDate)} to {shortDate(h.toDate)}</> : h.action.toLowerCase()} · {h.by}{h.note ? <span className="text-[var(--muted)]"> · {h.note}</span> : null}</li>
                  ))}
                </ol>
              </div>
              <Link href={href()} scroll={false} className="inline-flex min-h-11 items-center text-[0.8125rem] font-medium text-[var(--brand)] sm:min-h-8">Close</Link>
            </section>
          )}

          {view !== "day" && (
            <Layer id="sel-h" title={fmt(date, { weekday: "long", day: "numeric", month: "long" })} sub={`Selected date${date === today ? " · today" : ""}`}>
              {selected.length === 0 ? <p className="text-[0.875rem] text-[var(--muted)]">Nothing on this day.</p> : <EventList events={selected} today={today} />}
              <Link href={href({ view: "day" })} className="inline-flex min-h-11 items-center gap-1 text-[0.8125rem] font-medium text-[var(--brand)] sm:min-h-8">Open the day <ArrowRight size={13} aria-hidden /></Link>
            </Layer>
          )}

          {overdue.length > 0 && (
            <Layer id="late-h" title="Still open from earlier" sub="Past their date and not done. Oldest first.">
              <EventList events={overdue.slice(0, 8)} today={today} />
            </Layer>
          )}

          {d.may.gst && (
            <Layer id="tax-h" title="Tax & compliance dates" sub="Only the dates you set here appear. They are reminders: AccuLedger prepares figures and never files a return.">
              {configured.length === 0 ? (
                <p className="border-l-2 border-[var(--warn-line)] bg-[var(--warn-bg)] px-gr-3 py-gr-2 text-[0.8125rem]">No tax dates set yet. Add the ones that apply to your registration below.</p>
              ) : (
                <ul className="divide-y divide-[var(--line)] border-y border-[var(--line)] text-[0.875rem]">
                  {configured.map((c) => (
                    <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-gr-2">
                      <span className={cn(!c.active && "text-[var(--muted)] line-through")}><span className="ref mr-1.5">{c.code}</span>{c.label} · {c.frequency === "YEARLY" ? `${c.dayOfMonth}/${c.yearMonth} each year` : `day ${c.dayOfMonth} of the ${c.monthsAfterPeriod === 0 ? "same" : c.monthsAfterPeriod === 1 ? "next" : `${c.monthsAfterPeriod}th`} month`}{c.frequency === "QUARTERLY" ? ", quarterly" : ""}{c.source ? <span className="block text-[0.75rem] text-[var(--muted)]">Checked: {c.source}</span> : null}</span>
                      {d.may.deadlines && <DeadlineToggle id={c.id} active={c.active} />}
                    </li>
                  ))}
                </ul>
              )}
              {d.may.deadlines && (
                <details className="border-y border-[var(--line)]" open={configured.length === 0}>
                  <summary className="flex min-h-11 cursor-pointer items-center text-[0.875rem] font-medium">Add a tax or statutory date</summary>
                  <div className="pb-gr-3"><DeadlineForm /></div>
                </details>
              )}
            </Layer>
          )}

          {d.may.tasks && (
            <Layer id="add-h" title="Add a task or follow-up" sub="Internal tasks, customer or supplier follow-ups, and reminders of recurring expenses.">
              <AddTaskForm date={date} />
            </Layer>
          )}

          <Layer id="key-h" title="Key">
            <Legend />
          </Layer>

          <Layer id="exp-h" title="Export" sub={`${shortDate(range.from)} – ${shortDate(range.to)}, the dates on screen.`}>
            <div className="flex flex-wrap gap-x-gr-4">
              <a href={`/api/calendar/export?format=ics&from=${range.from}&to=${range.to}`} className="inline-flex min-h-11 items-center gap-1.5 text-[0.875rem] font-medium text-[var(--brand)] sm:min-h-9"><Download size={14} aria-hidden />Calendar file (.ics)</a>
              <a href={`/api/calendar/export?format=csv&from=${range.from}&to=${range.to}`} className="inline-flex min-h-11 items-center gap-1.5 text-[0.875rem] font-medium text-[var(--brand)] sm:min-h-9"><Download size={14} aria-hidden />Agenda (.csv)</a>
            </div>
            <p className="text-[0.75rem] text-[var(--muted)]">For Google Calendar, Outlook or your phone. A copy at the time of download; it does not update by itself.</p>
          </Layer>
        </>}
      />
    </div>
  );
}

/** One event as an editorial row: marker, what, detail, amount in tabular figures, state in words. */
function EventRow({ e, today, actions }: { e: CalEvent; today: string; actions?: React.ReactNode }) {
  const upcoming = e.state === "SCHEDULED" && e.date >= today && e.date <= addDays(today, 6);
  return (
    <li className="py-gr-2">
      <div className="flex items-start gap-2">
        <EventMark category={e.category} state={e.state} className="mt-1.5" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3">
            <Link href={e.href} className={cn("inline-block min-w-0 py-2.5 font-medium underline-offset-4 hover:underline sm:py-0", e.state === "OVERDUE" && "text-[var(--danger)]", e.state === "DONE" && "text-[var(--muted)] line-through", e.state === "PREDICTED" && "italic")}>
              <span className={cn(upcoming && "hl")}>{e.title}</span>
            </Link>
            {e.amountPaise && <span className={cn("figure shrink-0 text-[0.875rem]", e.state === "PREDICTED" && "text-[var(--ink-2)]")}>{e.direction === "OUT" ? "−" : e.direction === "IN" ? "+" : ""}{inr(BigInt(e.amountPaise))}</span>}
          </div>
          <p className="text-[0.8125rem] text-[var(--muted)]">
            <span className={cn("micro mr-1.5 align-middle", e.state === "OVERDUE" && "text-[var(--danger)]")}>{STATE_LABEL[e.state]}{e.rescheduled ? " · moved" : ""}</span>
            {CATEGORY_LABEL[e.category]}{e.detail ? ` · ${e.detail}` : ""}
          </p>
          {actions}
        </div>
      </div>
    </li>
  );
}

function EventList({ events, today }: { events: CalEvent[]; today: string }) {
  return <ul className="divide-y divide-[var(--line)] border-y border-[var(--line)]">{events.map((e) => <EventRow key={e.id} e={e} today={today} />)}</ul>;
}

/** Weekly schedule: one row per day, a narrow date column and the day's items beside it. */
function WeekView({ events, date, today, hrefFor }: { events: CalEvent[]; date: string; today: string; hrefFor: (d: string) => string }) {
  const m = byDate(events);
  return (
    <ol className="border-t-2 border-[var(--ink)]">
      {weekDates(date).map((x) => {
        const xs = m.get(x) ?? [];
        return (
          <li key={x} className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-gr-3 border-b border-[var(--line)] py-gr-2 sm:grid-cols-[7rem_minmax(0,1fr)]">
            <Link href={hrefFor(x)} className="pt-gr-2">
              <span className="kicker block">{fmt(x, { weekday: "short" })}</span>
              <span className={cn("figure inline-grid h-8 min-w-8 place-items-center px-1 text-[1.25rem]", x === today && "bg-[var(--ink)] text-[var(--bg)]")}>{Number(x.slice(8))}</span>
            </Link>
            {xs.length ? <ul className="divide-y divide-[var(--line)]">{xs.map((e) => <EventRow key={e.id} e={e} today={today} />)}</ul> : <p className="pt-gr-3 text-[0.8125rem] text-[var(--muted)]">—</p>}
          </li>
        );
      })}
    </ol>
  );
}

/** Daily timeline: the day's items in the order of the work (tax first, then bills, money, matching, the rest). */
function DayView({ events, today, canMove }: { events: CalEvent[]; today: string; canMove: boolean }) {
  if (!events.length) return <EmptyState title="Nothing on this day" line="Bills due, payments, reminders, tax dates and your tasks appear here." />;
  const order: Category[] = ["COMPLIANCE", "INVOICE", "PAYMENT", "RECONCILIATION", "ACTIVITY"];
  return (
    <div className="space-y-gr-4">
      {order.map((c) => {
        const xs = events.filter((e) => e.category === c);
        if (!xs.length) return null;
        return (
          <section key={c} aria-label={CATEGORY_LABEL[c]} className="rule">
            <p className="kicker flex items-center gap-2"><EventMark category={c} state="CONFIRMED" />{CATEGORY_LABEL[c]} <span className="figure">{xs.length}</span></p>
            <ul className="divide-y divide-[var(--line)]">
              {xs.map((e) => <EventRow key={e.id} e={e} today={today} actions={canMove && e.taskId && e.kind === "task" ? <div className="mt-gr-2"><TaskActions taskId={e.taskId} status={e.state === "DONE" ? "DONE" : "OPEN"} dueDate={e.date} /></div> : undefined} />)}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

/** Chronological agenda for 30 days, with the cash the due dates suggest (expected, not confirmed). */
function AgendaView({ events, from, to, today, hrefFor }: { events: CalEvent[]; from: string; to: string; today: string; hrefFor: (d: string) => string }) {
  const m = byDate(events);
  const cash = expectedCash(events);
  const tin = cash.reduce((a, c) => a + c.inPaise, 0n), tout = cash.reduce((a, c) => a + c.outPaise, 0n);
  return (
    <div className="space-y-gr-5">
      <section aria-labelledby="cash-h" className="rule">
        <h2 id="cash-h" className="text-[1rem] font-semibold leading-6">Expected by due date</h2>
        <p className="text-[0.8125rem] text-[var(--muted)]">Open bills falling due {shortDate(from)} – {shortDate(to)}. A due date is not a payment: this is what the bills ask for, not cash received.</p>
        <dl className="mt-gr-3 grid grid-cols-3 border-y border-[var(--line)]">
          <div className="border-r border-[var(--line)] p-gr-3"><dt className="kicker">To collect</dt><dd className="figure mt-1 text-[1.25rem]">{inrWhole(tin)}</dd></div>
          <div className="border-r border-[var(--line)] p-gr-3"><dt className="kicker">To pay</dt><dd className="figure mt-1 text-[1.25rem]">{inrWhole(tout)}</dd></div>
          <div className="p-gr-3"><dt className="kicker">Net</dt><dd className={cn("figure mt-1 text-[1.25rem]", tin - tout < 0n && "text-[var(--danger)]")}>{tin - tout < 0n ? "−" : ""}{inrWhole(tin - tout < 0n ? tout - tin : tin - tout)}</dd></div>
        </dl>
      </section>
      {m.size === 0 ? (
        <div className="flex flex-col items-center gap-gr-2 border-y border-[var(--line)] py-gr-5 text-center">
          <GoldenSpiral size={89} className="text-[var(--line-strong)]" />
          <p className="font-semibold">Nothing in the next 30 days</p>
          <p className="max-w-md text-[0.8125rem] text-[var(--ink-2)]">Bills with due dates, reminders, tax dates you set and your tasks will appear here.</p>
        </div>
      ) : (
        <ol className="border-t-2 border-[var(--ink)]">
          {[...m.entries()].map(([x, xs]) => (
            <li key={x} className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-gr-3 border-b border-[var(--line)] py-gr-2 sm:grid-cols-[7rem_minmax(0,1fr)]">
              <Link href={hrefFor(x)} className="pt-gr-2"><span className="kicker block">{fmt(x, { weekday: "short" })}</span><span className={cn("figure text-[1rem]", x === today && "font-semibold")}>{fmt(x, { day: "numeric", month: "short" })}</span></Link>
              <ul className="divide-y divide-[var(--line)]">{xs.map((e) => <EventRow key={e.id} e={e} today={today} />)}</ul>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
