/**
 * Financial calendar: pure date logic (no database, no clock), so it can be unit-tested.
 * Dates are calendar dates as "YYYY-MM-DD" strings in the business's time zone (APP_TIMEZONE); weeks start on Monday.
 * Nothing here invents a tax date: compliance occurrences come only from deadlines a person configured and confirmed.
 */

export const CATEGORIES = ["INVOICE", "PAYMENT", "COMPLIANCE", "RECONCILIATION", "ACTIVITY"] as const;
export type Category = (typeof CATEGORIES)[number];
export const CATEGORY_LABEL: Record<Category, string> = {
  INVOICE: "Invoices",
  PAYMENT: "Payments",
  COMPLIANCE: "Tax & compliance",
  RECONCILIATION: "Reconciliation",
  ACTIVITY: "Business activity",
};

/**
 * How sure an event is. CONFIRMED: it happened or is a recorded fact (a bill issued, a payment received).
 * SCHEDULED: a date someone set (a due date, a task, a configured deadline, a reminder). PREDICTED: an estimate
 * (an expected payment, a projected repeat). DONE: completed. OVERDUE: scheduled, now past and still open.
 */
export type EventState = "CONFIRMED" | "SCHEDULED" | "PREDICTED" | "DONE" | "OVERDUE";
export const STATE_LABEL: Record<EventState, string> = { CONFIRMED: "Confirmed", SCHEDULED: "Scheduled", PREDICTED: "Predicted", DONE: "Done", OVERDUE: "Overdue" };

export type CalEvent = {
  id: string;
  date: string;
  category: Category;
  kind: string; // e.g. invoice_due, payment_in, gst_deadline, task
  title: string;
  short?: string; // the few words that fit in a month-grid cell (the marker shape carries the category)
  detail?: string;
  amountPaise?: string | null; // paise as a string so events cross the server/client boundary
  direction?: "IN" | "OUT";
  state: EventState;
  href: string; // the existing workflow this event opens
  taskId?: string; // internal tasks only: these may be completed or rescheduled from the calendar
  rescheduled?: boolean;
};

export type View = "month" | "week" | "day" | "agenda";
export const VIEWS: View[] = ["month", "week", "day", "agenda"];
export const AGENDA_DAYS = 30;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const isIsoDate = (s: unknown): s is string => typeof s === "string" && DATE_RE.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && toIso(new Date(`${s}T00:00:00Z`)) === s;
export const toIso = (d: Date) => d.toISOString().slice(0, 10);
const utc = (s: string) => new Date(`${s}T00:00:00Z`);
export const addDays = (s: string, n: number) => toIso(new Date(utc(s).getTime() + n * 86_400_000));
export const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate(); // m is 1-12
/** Same day n months later, clamped to the month's last day (31 Jan + 1 month = 28/29 Feb). */
export function addMonths(s: string, n: number, day = Number(s.slice(8, 10))) {
  const y = Number(s.slice(0, 4)), m = Number(s.slice(5, 7)) - 1 + n;
  const yy = y + Math.floor(m / 12), mm = ((m % 12) + 12) % 12 + 1;
  return `${yy}-${String(mm).padStart(2, "0")}-${String(Math.min(day, daysInMonth(yy, mm))).padStart(2, "0")}`;
}
export const weekday = (s: string) => (utc(s).getUTCDay() + 6) % 7; // 0 = Monday
export const startOfWeek = (s: string) => addDays(s, -weekday(s));
export const startOfMonth = (s: string) => `${s.slice(0, 7)}-01`;
export const endOfMonth = (s: string) => `${s.slice(0, 7)}-${String(daysInMonth(Number(s.slice(0, 4)), Number(s.slice(5, 7)))).padStart(2, "0")}`;

/** The weeks shown for a month: Monday of the first week to Sunday of the last (5 or 6 rows). */
export function monthGrid(s: string): { date: string; inMonth: boolean }[][] {
  const first = startOfMonth(s), last = endOfMonth(s), month = s.slice(0, 7);
  const weeks: { date: string; inMonth: boolean }[][] = [];
  for (let d = startOfWeek(first); d <= last; d = addDays(d, 7)) weeks.push(Array.from({ length: 7 }, (_, i) => { const x = addDays(d, i); return { date: x, inMonth: x.slice(0, 7) === month }; }));
  return weeks;
}
export const weekDates = (s: string) => Array.from({ length: 7 }, (_, i) => addDays(startOfWeek(s), i));

/** The dates a view loads. Month includes the leading/trailing days of the grid. */
export function rangeFor(view: View, s: string): { from: string; to: string } {
  if (view === "day") return { from: s, to: s };
  if (view === "week") return { from: startOfWeek(s), to: addDays(startOfWeek(s), 6) };
  if (view === "agenda") return { from: s, to: addDays(s, AGENDA_DAYS - 1) };
  const g = monthGrid(s);
  return { from: g[0][0].date, to: g[g.length - 1][6].date };
}
/** Previous / next page of a view. */
export function step(view: View, s: string, dir: 1 | -1) {
  if (view === "month") return addMonths(startOfMonth(s), dir, 1);
  if (view === "week") return addDays(s, 7 * dir);
  if (view === "agenda") return addDays(s, AGENDA_DAYS * dir);
  return addDays(s, dir);
}

// ───────────── Recurrence (internal tasks and recurring expenses) ─────────────
export const RECURRENCES = ["NONE", "WEEKLY", "MONTHLY", "QUARTERLY", "YEARLY"] as const;
export type Recurrence = (typeof RECURRENCES)[number];
export function nextOccurrence(s: string, r: Recurrence, anchorDay = Number(s.slice(8, 10))): string | null {
  switch (r) {
    case "WEEKLY": return addDays(s, 7);
    case "MONTHLY": return addMonths(s, 1, anchorDay);
    case "QUARTERLY": return addMonths(s, 3, anchorDay);
    case "YEARLY": return addMonths(s, 12, anchorDay);
    default: return null;
  }
}
/** Future repeats of an open recurring task inside [from, to], after its current date (at most `max`). */
export function projectOccurrences(s: string, r: Recurrence, from: string, to: string, max = 60): string[] {
  const out: string[] = [], anchor = Number(s.slice(8, 10));
  let d = nextOccurrence(s, r, anchor), n = 0;
  while (d && d <= to && n < max) { if (d >= from) out.push(d); d = nextOccurrence(d, r, anchor); n++; }
  return out;
}

// ───────────── Compliance deadlines (configured by the business, never built in) ─────────────
export type Frequency = "MONTHLY" | "QUARTERLY" | "YEARLY";
export type Deadline = { id: string; code: string; label: string; frequency: Frequency; dayOfMonth: number; monthsAfterPeriod: number; yearMonth?: number | null; active?: boolean };
export type Occurrence = { date: string; period: string; periodFrom: string; periodTo: string };
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const monthName = (ym: string) => `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;

/**
 * Due dates of a configured deadline that fall inside [from, to]. MONTHLY: for the month before (monthsAfterPeriod = 1)
 * or the same month (0). QUARTERLY: Indian financial-year quarters (Apr–Jun, Jul–Sep, Oct–Dec, Jan–Mar), due
 * monthsAfterPeriod after the quarter's last month. YEARLY: the financial year (Apr–Mar) that ended before the due date,
 * due on yearMonth/dayOfMonth each year. A day past the month's end is moved to its last day.
 */
export function deadlineOccurrences(d: Deadline, from: string, to: string): Occurrence[] {
  if (d.active === false) return [];
  const out: Occurrence[] = [];
  const day = Math.min(Math.max(1, d.dayOfMonth), 31), after = Math.max(0, d.monthsAfterPeriod);
  if (d.frequency === "YEARLY") {
    const m = Math.min(Math.max(1, d.yearMonth ?? 12), 12);
    for (let y = Number(from.slice(0, 4)); y <= Number(to.slice(0, 4)); y++) {
      const date = addMonths(`${y}-${String(m).padStart(2, "0")}-01`, 0, day);
      if (date < from || date > to) continue;
      const fyEnd = m >= 4 ? y : y - 1; // the financial year that ended on 31 March before the due date
      out.push({ date, period: `FY ${fyEnd - 1}–${String(fyEnd).slice(2)}`, periodFrom: `${fyEnd - 1}-04-01`, periodTo: `${fyEnd}-03-31` });
    }
    return out;
  }
  // Walk the periods whose due date could land in the window.
  let p = addMonths(startOfMonth(from), -(after + 3), 1);
  const stop = startOfMonth(to);
  for (let guard = 0; p <= stop && guard < 400; p = addMonths(p, 1, 1), guard++) {
    const m = Number(p.slice(5, 7));
    if (d.frequency === "QUARTERLY" && m % 3 !== 0) continue; // quarter-end months: Mar, Jun, Sep, Dec
    const date = addMonths(p, after, day);
    if (date < from || date > to) continue;
    if (d.frequency === "QUARTERLY") {
      const qFrom = addMonths(p, -2, 1);
      out.push({ date, period: `${MONTHS[Number(qFrom.slice(5, 7)) - 1]}–${monthName(p.slice(0, 7))}`, periodFrom: qFrom, periodTo: endOfMonth(p) });
    } else {
      out.push({ date, period: monthName(p.slice(0, 7)), periodFrom: p, periodTo: endOfMonth(p) });
    }
  }
  return out;
}

// ───────────── State and grouping ─────────────
/** A scheduled date that has passed while the item is still open becomes overdue. */
export function stateFor(date: string, today: string, open: boolean, kind: "fact" | "scheduled" | "predicted"): EventState {
  if (kind === "fact") return "CONFIRMED";
  if (kind === "predicted") return "PREDICTED";
  if (!open) return "DONE";
  return date < today ? "OVERDUE" : "SCHEDULED";
}
const ORDER: Record<EventState, number> = { OVERDUE: 0, SCHEDULED: 1, PREDICTED: 2, CONFIRMED: 3, DONE: 4 };
export function sortEvents(xs: CalEvent[]) {
  return [...xs].sort((a, b) => a.date.localeCompare(b.date) || ORDER[a.state] - ORDER[b.state] || CATEGORIES.indexOf(a.category) - CATEGORIES.indexOf(b.category) || a.title.localeCompare(b.title));
}
export function byDate(xs: CalEvent[]): Map<string, CalEvent[]> {
  const m = new Map<string, CalEvent[]>();
  for (const e of sortEvents(xs)) m.set(e.date, [...(m.get(e.date) ?? []), e]);
  return m;
}
export function parseCategories(v: unknown): Category[] {
  const raw = typeof v === "string" ? v.split(",") : [];
  const ok = raw.filter((x): x is Category => (CATEGORIES as readonly string[]).includes(x));
  return ok.length ? ok : [...CATEGORIES];
}
export function parseView(v: unknown): View {
  return typeof v === "string" && (VIEWS as string[]).includes(v) ? (v as View) : "month";
}

/**
 * Expected cash by day from open bills' due dates (receivables in, payables out), for a forecast line in the agenda.
 * Labelled as expected, never as cash: a due date is not a payment.
 */
export function expectedCash(events: CalEvent[]): { date: string; inPaise: bigint; outPaise: bigint }[] {
  const m = new Map<string, { inPaise: bigint; outPaise: bigint }>();
  for (const e of events) {
    if (e.kind !== "invoice_due" || e.state === "DONE" || !e.amountPaise) continue;
    const x = m.get(e.date) ?? { inPaise: 0n, outPaise: 0n };
    if (e.direction === "IN") x.inPaise += BigInt(e.amountPaise); else x.outPaise += BigInt(e.amountPaise);
    m.set(e.date, x);
  }
  return [...m.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, v]) => ({ date, ...v }));
}

// ───────────── Export (iCalendar, RFC 5545) ─────────────
const icsText = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
/** Lines longer than 75 octets are folded (CRLF + space), counting UTF-8 bytes and never splitting a character. */
export function foldIcs(line: string): string {
  const out: string[] = [];
  const enc = new TextEncoder();
  let cur = "", bytes = 0;
  for (const ch of line) {
    const b = enc.encode(ch).length;
    if (bytes + b > (out.length ? 74 : 75)) { out.push(cur); cur = ""; bytes = 0; }
    cur += ch; bytes += b;
  }
  out.push(cur);
  return out.join("\r\n ");
}
export function toIcs(events: CalEvent[], opts: { calendarName: string; origin: string; now: Date; amount: (paise: string) => string }): string {
  const stamp = opts.now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//AccuLedger//Financial calendar//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH", `X-WR-CALNAME:${icsText(opts.calendarName)}`];
  for (const e of sortEvents(events)) {
    const d = e.date.replace(/-/g, ""), next = addDays(e.date, 1).replace(/-/g, "");
    const summary = `${e.title}${e.amountPaise ? ` · ${opts.amount(e.amountPaise)}` : ""}`;
    const desc = [`${CATEGORY_LABEL[e.category]} · ${STATE_LABEL[e.state]}`, e.detail ?? "", e.state === "PREDICTED" ? "This is an estimate, not a confirmed record." : ""].filter(Boolean).join("\n");
    lines.push("BEGIN:VEVENT", `UID:${e.id.replace(/[^A-Za-z0-9._:-]/g, "-")}@acculedger`, `DTSTAMP:${stamp}`, `DTSTART;VALUE=DATE:${d}`, `DTEND;VALUE=DATE:${next}`,
      `SUMMARY:${icsText(summary)}`, `DESCRIPTION:${icsText(desc)}`, `CATEGORIES:${icsText(CATEGORY_LABEL[e.category])}`, `URL:${opts.origin}${e.href}`, "TRANSP:TRANSPARENT", "END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return lines.map(foldIcs).join("\r\n") + "\r\n";
}
