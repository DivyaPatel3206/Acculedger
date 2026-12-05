# Financial calendar (Day 10)

Section 02 of the index rail, at `/calendar`. A time layer over the books: it shows what is due, what happened and
what is coming, and every item opens the place where its work is done. It never copies a financial record.

## What appears, and who sees it

| Category (marker) | Items | Source (read, not copied) | Shown to roles that may |
|---|---|---|---|
| Invoices (square) | bill sent / received on its issue date; to collect / to pay on its due date (paid, open or overdue) | `invoices` | `sales:read`, `purchases:read` |
| Payments (circle) | payments received or made; cheques to deposit or clear; reminders planned or sent; **predicted** late payments | `payments`, `cheques`, `payment_reminders`, late-payment risk model | `payments:read`, `receivables:read` |
| Tax & compliance (diamond) | due dates the business configured | `compliance_deadlines` | `gst:read` (add and change: `gst:write`) |
| Reconciliation (two rings) | bank entries still to match, by date; reconciliation tasks | `bank_statement_lines`, `calendar_tasks` | `payments:read` |
| Business activity (dash) | tasks and customer/supplier follow-ups | `calendar_tasks` | every member (add and move: anyone with `sales:write`, `purchases:write` or `payments:write`) |

Every query runs under row-level security as the signed-in member. Auditors do not see the calendar.

## States

- **Confirmed**: a recorded fact (a bill issued, a payment received, a reminder sent).
- **Scheduled**: a date someone set (a due date, a task, a configured deadline). Within the next 7 days it gets the
  yellow highlighter.
- **Overdue**: scheduled, past, and still open. Crimson.
- **Predicted**: an estimate, in italics with an outline marker: a high or medium late-payment risk from the
  customer's own history, or the next repeat of a recurring task. The export labels these as estimates too.
- **Done**: paid, or a task marked done. Muted and struck through; it stays visible as history.

## Tax dates are configured, never built in

Due dates differ by registration (monthly or QRMP, composition) and are sometimes extended, so nothing is hard-coded.
An Owner or Accountant adds each date (code, name, monthly / quarterly / yearly, day, which month after the period)
and must say where they checked it (for example "GST portal, 1 Dec 2026"). Saving records who confirmed it and when.
The form can be pre-filled with the dates monthly GST filers commonly use (GSTR-1 on the 11th, GSTR-3B on the 20th
of the next month), but they are still checked and saved by a person. A deadline is a reminder: when the date has
passed the calendar says that AccuLedger does not know whether the return was filed. Deadlines are turned off, never
deleted. Quarterly deadlines follow Indian financial-year quarters; yearly ones refer to the financial year that ended
before the due date.

## Tasks

Internal tasks, customer or supplier follow-ups, reconciliation tasks and recurring-expense reminders. A recurring
expense is a plan, not a record: completing it does not create an expense or a payment.

- **Move**: drag an open task to another day in the month view, or use "Move to" on the task. Nothing moves until the
  person confirms. Bills, payments and tax dates cannot be dragged: their dates belong to the records.
- **Done** creates the next repeat of a recurring task (one open repeat per series, enforced by a unique index).
- **Reopen** and **Cancel** are available; tasks are never deleted.
- Every change (created, moved from → to, done, reopened, cancelled) is kept in `calendar_task_events`, which is
  append-only, and in the audit log. The task panel shows this history.

## Views and addresses

`/calendar?view=month|week|day|agenda&date=YYYY-MM-DD&cats=INVOICE,PAYMENT…&task=<id>`. Every state is a link, works
after a reload and without script (drag and drop is the only scripted part, and has a keyboard path).

- **Month**: the 61.8% grid, the selected date and the open work in the 38.2% column. On phones the cells show
  markers only and the selected day is listed below.
- **Week**: one row per day. **Day**: the day's items grouped in working order (tax, bills, money, matching, the rest).
- **Agenda**: 30 days in date order, with "expected by due date": what open bills ask to be collected and paid. A due
  date is not a payment, and the page says so.

## Export

`/api/calendar/export?format=ics|csv&from=&to=` (at most two months): an iCalendar file of all-day events for Google
Calendar, Outlook or a phone, or a CSV agenda. Same permissions and the same events as the page; downloaded by the
person, sent nowhere, and a snapshot that does not update itself.

## Database (migration `0017_financial_calendar`)

- `calendar_tasks`: forced RLS; the app role may insert and update only title, notes, date, status and completion;
  delete is refused by a trigger; checks on kind, status, recurrence, lengths, amount, and that "done" always has who
  and when.
- `calendar_task_events`: forced RLS, insert-only (update and delete refused by trigger).
- `compliance_deadlines`: forced RLS; unique per business, code and name; checks on code, day, months after period,
  yearly month; delete refused.

Checked on PostgreSQL 16 with every migration applied: the app role can add and complete its own business's tasks,
cannot write into another business, edit or delete history, delete a task or a deadline, mark a task done without who
and when, or save a yearly deadline without its month; another business sees none of the rows; in auditor mode no row
changes. `prisma/schema.prisma` matches the database (83 models, no drift).

## Not done yet

- No recurring-task editing in place (cancel and add again). No time of day: every item is all-day.
- Reminders before a tax date (notifications) still come from the daily alerts job, which uses its own monthly-filer
  wording; it does not yet read the configured deadlines.
- The calendar file does not update by itself (no subscription link).
