"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import { cn } from "@/lib/utils";
import { addDays, sortEvents, type CalEvent } from "@/lib/calendar";
import { rescheduleTaskAction } from "@/server/calendar/actions";
import { shortDate } from "@/lib/format";
import { EventMark } from "./marks";

const DOW = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
type Move = { taskId: string; title: string; from: string; to: string };

/**
 * Month grid (61.8% canvas). A day is a link that selects it (the agenda beside the grid shows it), so the grid works
 * with a keyboard and without script. Open tasks can be dragged to another day; nothing moves until the person
 * confirms in the bar above the grid, and every move is kept in the task's history. Bills, payments and deadlines
 * are never dragged: their dates belong to the records themselves.
 */
export function MonthGrid({ weeks, events, today, selected, qs, canMove }: {
  weeks: { date: string; inMonth: boolean }[][]; events: CalEvent[]; today: string; selected: string; qs: string; canMove: boolean;
}) {
  const router = useRouter();
  const [move, setMove] = useState<Move | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const byDay = useMemo(() => {
    const m = new Map<string, CalEvent[]>();
    for (const e of sortEvents(events)) m.set(e.date, [...(m.get(e.date) ?? []), e]);
    return m;
  }, [events]);
  const soon = addDays(today, 6);
  const confirm = () => move && start(async () => {
    const r = await rescheduleTaskAction(move.taskId, move.to);
    setMsg({ ok: r.ok, text: r.message }); setMove(null);
    if (r.ok) router.refresh();
  });

  return (
    <div className="space-y-gr-2">
      {move && (
        <div role="alertdialog" aria-labelledby="move-q" className="al-rise flex flex-wrap items-center justify-between gap-3 border-l-2 border-[var(--ink)] bg-[var(--warn-bg)] px-gr-3 py-gr-2">
          <p id="move-q" className="text-[0.875rem]">Move <b>{move.title}</b> from {shortDate(move.from)} to <b>{shortDate(move.to)}</b>?</p>
          <div className="flex gap-2">
            <button type="button" onClick={confirm} disabled={pending} autoFocus className="min-h-11 bg-[var(--brand)] px-4 text-[0.875rem] font-medium text-[var(--on-brand)] sm:min-h-9">{pending ? "Moving…" : "Move it"}</button>
            <button type="button" onClick={() => setMove(null)} className="min-h-11 border border-[var(--ink)] px-4 text-[0.875rem] sm:min-h-9">Keep the date</button>
          </div>
        </div>
      )}
      {msg && <p role="status" className={cn("text-[0.8125rem]", msg.ok ? "text-[var(--ok)]" : "text-[var(--danger)]")}>{msg.text}</p>}
      <div className="border-t-2 border-[var(--ink)]" role="grid" aria-label="Month">
        <div role="row" className="grid grid-cols-7 border-b border-[var(--line)]">
          {DOW.map((d) => <div key={d} role="columnheader" className="kicker px-1 py-1.5 sm:px-2">{d}</div>)}
        </div>
        {weeks.map((w) => (
          <div key={w[0].date} role="row" className="grid grid-cols-7 border-b border-[var(--line)]">
            {w.map(({ date, inMonth }) => {
              const xs = byDay.get(date) ?? [], isSel = date === selected, isToday = date === today;
              const late = xs.some((e) => e.state === "OVERDUE");
              return (
                <div key={date} role="gridcell" aria-selected={isSel}
                  onDragOver={canMove ? (e) => { if (e.dataTransfer.types.includes("application/x-al-task")) { e.preventDefault(); setOver(date); } } : undefined}
                  onDragLeave={canMove ? () => setOver((o) => (o === date ? null : o)) : undefined}
                  onDrop={canMove ? (e) => {
                    e.preventDefault(); setOver(null);
                    const raw = e.dataTransfer.getData("application/x-al-task");
                    try { const t = JSON.parse(raw) as Omit<Move, "to">; if (t.from !== date) setMove({ ...t, to: date }); } catch { /* not a task */ }
                  } : undefined}
                  className={cn("relative min-h-[3.75rem] border-r border-[var(--line)] last:border-r-0 sm:min-h-[6.5rem]", !inMonth && "bg-[var(--surface-1)]/60", over === date && "bg-[var(--brand-soft)]", isSel && "outline outline-2 -outline-offset-2 outline-[var(--ink)]")}>
                  <Link href={`/calendar?view=month&date=${date}${qs}`} scroll={false} aria-label={`${shortDate(date)}${xs.length ? `, ${xs.length} ${xs.length === 1 ? "item" : "items"}` : ""}${late ? ", something overdue" : ""}`}
                    className="absolute inset-0 z-0 hover:bg-[var(--surface-1)]" />
                  <div className="pointer-events-none relative z-[1] flex items-start justify-between px-1 pt-1 sm:px-2">
                    <span className={cn("figure inline-grid h-6 min-w-6 place-items-center px-0.5 text-[0.8125rem]", isToday ? "bg-[var(--ink)] font-semibold text-[var(--bg)]" : inMonth ? "text-[var(--ink)]" : "text-[var(--muted)]")}>{Number(date.slice(8))}</span>
                    {late && <span className="text-[0.75rem] font-semibold text-[var(--danger)]" aria-hidden>!</span>}
                  </div>
                  {/* Phones: markers only. Wider screens: up to three lines, then "+ n more". */}
                  <div className="pointer-events-none relative z-[1] flex flex-wrap gap-1 px-1 pb-1 sm:hidden">{xs.slice(0, 4).map((e) => <EventMark key={e.id} category={e.category} state={e.state} />)}</div>
                  <ul className="relative z-[1] hidden space-y-px px-1 pb-1 sm:block">
                    {xs.slice(0, 3).map((e) => {
                      const movable = canMove && !!e.taskId && e.state !== "DONE";
                      const upcoming = e.state === "SCHEDULED" && e.date >= today && e.date <= soon;
                      return (
                        <li key={e.id} draggable={movable}
                          onDragStart={movable ? (ev) => { ev.dataTransfer.setData("application/x-al-task", JSON.stringify({ taskId: e.taskId, title: e.title, from: e.date })); ev.dataTransfer.effectAllowed = "move"; } : undefined}
                          className={cn("flex min-w-0 items-center gap-1 text-[0.75rem] leading-[1.125rem]", movable ? "cursor-grab" : "pointer-events-none")} title={movable ? `${e.title}: drag to another day to move it` : e.title}>
                          <EventMark category={e.category} state={e.state} />
                          <span className={cn("truncate", e.state === "OVERDUE" && "text-[var(--danger)]", e.state === "DONE" && "text-[var(--muted)] line-through", e.state === "PREDICTED" && "italic text-[var(--ink-2)]", upcoming && "hl")}>{e.short ?? e.title}</span>
                        </li>
                      );
                    })}
                    {xs.length > 3 && <li className="pointer-events-none text-[0.6875rem] text-[var(--muted)]">+ {xs.length - 3} more</li>}
                  </ul>
                </div>
              );
            })}
          </div>
        ))}
      </div>
      {canMove && <p className="text-[0.75rem] text-[var(--muted)]">Drag an open task to another day to move it; you confirm first. Bills, payments and tax dates stay on their own dates.</p>}
    </div>
  );
}
