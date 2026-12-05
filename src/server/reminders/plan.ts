/**
 * Reminder planning. Pure. Dates are calendar dates (YYYY-MM-DD) in the business time zone (Asia/Kolkata by
 * default), so "1 day before" means the previous calendar day there, not 24 hours.
 *
 * Rules per open invoice with a due date:
 *   BEFORE_n   on dueDate − n days, for each configured n (default 7 and 1)
 *   DUE        on the due date (if enabled)
 *   OVERDUE_k  on dueDate + k × overdueEveryDays, k = 1 … overdueMaxCount
 * The scheduler may have missed a run: anything scheduled within the last `catchUpDays` is still eligible, older
 * ones are not sent. At most ONE reminder is sent per invoice per run (the latest eligible); earlier eligible ones in
 * the same run are recorded as skipped ("superseded") so they never go out late. Uniqueness of
 * (invoice, kind, dueDate) in the database makes re-runs harmless.
 */
export type ReminderSettings = { daysBefore: number[]; onDueDate: boolean; overdueEveryDays: number; overdueMaxCount: number };
export type Plan = { send: { kind: string; scheduledOn: string } | null; supersede: { kind: string; scheduledOn: string }[] };
export const DEFAULT_SETTINGS: ReminderSettings = { daysBefore: [7, 1], onDueDate: true, overdueEveryDays: 7, overdueMaxCount: 3 };

const toDay = (s: string) => Math.round(Date.parse(`${s}T00:00:00Z`) / 86_400_000);
const fromDay = (n: number) => new Date(n * 86_400_000).toISOString().slice(0, 10);
export const addDays = (s: string, n: number) => fromDay(toDay(s) + n);
export const daysBetween = (a: string, b: string) => toDay(b) - toDay(a);

/** Today's calendar date in a time zone (IANA). */
export function localDate(now: Date, timeZone = "Asia/Kolkata"): string {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const g = (t: string) => p.find((x) => x.type === t)!.value;
  return `${g("year")}-${g("month")}-${g("day")}`;
}

export function schedule(dueDate: string, s: ReminderSettings): { kind: string; scheduledOn: string }[] {
  const out = [...new Set(s.daysBefore)].filter((n) => n >= 1 && n <= 30).sort((a, b) => b - a).map((n) => ({ kind: `BEFORE_${n}`, scheduledOn: addDays(dueDate, -n) }));
  if (s.onDueDate) out.push({ kind: "DUE", scheduledOn: dueDate });
  for (let k = 1; k <= Math.min(Math.max(s.overdueMaxCount, 0), 12); k++) out.push({ kind: `OVERDUE_${k}`, scheduledOn: addDays(dueDate, k * Math.max(1, s.overdueEveryDays)) });
  return out;
}

export function plan(input: { today: string; dueDate: string | null; outstandingPaise: bigint; open: boolean; existingKinds: readonly string[]; settings: ReminderSettings; catchUpDays?: number }): Plan {
  if (!input.dueDate || !input.open || input.outstandingPaise <= 0n) return { send: null, supersede: [] };
  const catchUp = input.catchUpDays ?? 2;
  const eligible = schedule(input.dueDate, input.settings).filter((r) => {
    const age = daysBetween(r.scheduledOn, input.today);
    return age >= 0 && age <= catchUp && !input.existingKinds.includes(r.kind);
  });
  if (eligible.length === 0) return { send: null, supersede: [] };
  const latest = eligible.reduce((a, r) => (r.scheduledOn >= a.scheduledOn ? r : a));
  return { send: latest, supersede: eligible.filter((r) => r !== latest) };
}

/** Badge for an invoice relative to today. */
export function dueBadge(today: string, dueDate: string | null, outstandingPaise: bigint): { label: string; tone: "neutral" | "warn" | "late" } | null {
  if (!dueDate || outstandingPaise <= 0n) return null;
  const d = daysBetween(today, dueDate);
  if (d < 0) return { label: `Overdue ${-d} day${d === -1 ? "" : "s"}`, tone: "late" };
  if (d === 0) return { label: "Due today", tone: "warn" };
  if (d <= 7) return { label: `Due in ${d} day${d === 1 ? "" : "s"}`, tone: "warn" };
  return { label: `Due ${dueDate}`, tone: "neutral" };
}
/** Retry schedule for failed email deliveries: 15 min, 1 h, 6 h, then give up. */
export const retryDelayMs = (attempts: number) => [15 * 60_000, 60 * 60_000, 6 * 60 * 60_000][attempts - 1] ?? null;
