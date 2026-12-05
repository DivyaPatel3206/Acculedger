# Notifications (Day 9)

All alerts arrive in the bell (in-app). Each one is created through the database function `notify_members()`
(migration 0010), which only accepts calls from a member acting inside that business, or from the scheduled-job
system user with that business selected, and can only reach that business's members (or an auditor engaged on it).
A de-duplication key per event and person means an alert is never repeated, however often a job runs.
An alert never breaks the action that caused it: it runs inside a savepoint and is dropped on error.

| Alert | When | Who gets it | Opens |
|---|---|---|---|
| Bill ready to check | An uploaded bill has been read | The person who uploaded it | The review page |
| Bill could not be read | Reading failed or the scan is unclear | The person who uploaded it | Upload page |
| Invoice overdue | Daily: a sales invoice fell due in the last 7 days and is unpaid | Owners, accountants | Payments |
| May be paid late | Daily: HIGH late-payment risk and due within 5 days | Owners, accountants | Insights → Late-payment risk |
| New audit signals | Nightly audit scan created new signals | Owners, accountants | Audit intelligence |
| GSTIN inactive | A customer's or supplier's GSTIN checks as cancelled, suspended, inactive or not found | Owners, accountants | Suppliers & customers |
| GSTR-1 due | 8th–10th of the month (due 11th, monthly filers) | Owners, accountants | GST reports |
| GSTR-3B due + estimate | 17th–19th (due 20th, monthly filers), with the indicative net GST from the ledger | Owners, accountants | GST reports |
| Monthly summary | 1st–3rd: last month's sales, purchases, profit, cash in/out, who owes whom | Owners | Dashboard |
| Team member added / role changed | Immediately | Owners, and the person concerned | Admin |
| Auditor access granted / revoked | Immediately | Owners, and the auditor | Auditor |

Existing alerts from earlier days (shared invoices, disputes, credit notes, payments, bounced cheques, reminders) are
unchanged.

## Running the daily job

- Production: Vercel Cron calls `GET /api/jobs/daily` at 02:00 UTC (07:30 IST); `CRON_SECRET` is required.
- Locally: `curl -X POST -H "Authorization: Bearer $CRON_SECRET" http://localhost:3000/api/jobs/daily`, or run
  `pnpm seed:demo` (it runs the job once).
- Windows of several days (not single dates) let a missed run catch up the next day.
- The monthly GSTIN re-check needs a GSTIN provider (`GSTIN_PROVIDER=mock` or `http`); format checks alone cannot
  tell that a registration was cancelled. Up to 40 parties per business per month.

## Not yet

- Email, browser push and WhatsApp delivery of these alerts (in-app only for now; reminders keep their email path).
- Per-person preferences, quiet hours and a daily digest.
- "Someone left the team": the app has no remove-member action yet, so there is no event to announce.
- Quarterly (QRMP) filers have different GST dates; the GST alerts say "monthly filers".

## Day 9 automation events
`ocr.auto_confirmed` (a bill passed the auto-confirm rules) replaces `ocr.ready` for that bill; `ocr.ready` now says
why a bill was not confirmed automatically. `email.no_bill` (an email to the bills address had no usable attachment, or
only duplicates). `shared.auto_accepted` (a shared invoice passed the trusted-supplier rule). See `docs/automation.md`.

