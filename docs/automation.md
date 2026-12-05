# Automation (Day 9)

The aim: **the app does the routine work, and people handle exceptions and final approvals.** Every rule below is
**off by default** and is switched on by the business Owner on **Administration → Automation** (or Payments →
Reminder settings for WhatsApp). Each automatic action is written to the audit log with the rule that allowed it.

## What runs on its own

| Job | When | Where |
|---|---|---|
| Overdue and late-payment-risk alerts | daily (`/api/jobs/daily`, 02:00 UTC) | `notifications/daily.service.ts` |
| Audit scan (signals only, never verdicts) | daily | same |
| GSTIN checks: new parties daily, all parties monthly | daily / 1st–3rd | same |
| Tamper seal of the day's audit entries | daily | same |
| Assistant knowledge refresh | daily | same |
| Forecasts | Mondays | same |
| GSTR-1 / GSTR-3B due alerts, monthly summary | 8th–10th, 17th–19th, 1st–3rd | same |
| Shared invoices from trusted suppliers (if the rule is on) | daily | `automation/shared-accept.service.ts` |
| Payment reminders by email / in-app / WhatsApp | reminder job | `reminders/reminder.service.ts` |

## Rules with a safety net

### Auto-confirm uploaded bills — `automation/auto-confirm.ts`
After a bill is read, it is confirmed without review only if **all** hold: your GSTIN is on the bill (as seller or
buyer, not both); a person already confirmed an earlier bill with the same counterparty GSTIN (its relationship is
reused, never guessed); no errors **and no warnings** (possible duplicate, tax arithmetic, identity…); reading
confidence ≥ your minimum (default 85%); total ≤ your limit (default ₹1,00,000); line items were read. It is then
confirmed with the uploader's own permissions through the normal `confirmInvoice` (which refuses on any warning
again). Otherwise the "ready to check" alert lists why it was not confirmed. A bill flagged for a GST check at
confirmation still shows "Review" in the GST registers.

### Bank statement import and matching — `automation/bank-statement.ts`, page **Payments → Bank statement**
Upload the CSV from net banking (header row found automatically; day-first Indian dates; debit/credit columns or an
amount with Cr/Dr). Money in is compared with unpaid sales invoices, money out with unpaid bills: amount equals the
balance due (+0.5) or part of it (+0.15), invoice number in the narration (+0.35), a distinctive word of the party name
(+0.15), sensible date (+0.05, before the invoice −0.3). A suggestion needs ≥ 0.6 and a 0.15 lead over the next
invoice. **Nothing is paid until a person clicks Accept**; the payment then goes through `recordPaymentTx` (balance,
status, journal, audit) in the same transaction as marking the line. The same file is imported once (SHA-256);
decided lines cannot be reopened or edited (database trigger and column grants). Narrations are kept on the line but
not copied into the audit log.

### Connected bank account (Account Aggregator) — `automation/bank-connection.service.ts`
The Owner enters the mobile number registered with the bank on **Payments → Bank statement → Connect bank account**.
AccuLedger asks the Account Aggregator (AA) for a consent; the Owner approves it in the AA's screens (OTP, choose the
account). From then on the daily job asks the bank for the days since the last sync (2 days of overlap), and new
entries arrive by themselves. Each entry keeps the bank's own transaction id, so nothing is stored twice. Only the
masked account number is stored (a database rule refuses a full number); the mobile number is not stored. Read-only:
the AA system cannot move money. Disconnecting stops syncing here; the consent is revoked in the AA's own app.
Adapters (`automation/account-aggregator.ts`): **setu** (Setu AA Gateway, FIU side: `POST /consents`,
`GET /consents/:id`, `POST /sessions`, `GET /sessions/:id`; sandbox by default) and **mock** (development, labelled).
The Setu adapter is **untested against Setu**; going live needs a Setu account, FIU onboarding and production approval,
and access-token refresh is not implemented.

### Automatic passbook check — `automation/reconcile.ts`
After every import (CSV or connected bank) and every day, each open bank entry is compared with the payments already in
the books: same direction, exactly the same amount, bank date within 3 days (cheques: up to 10 days after), and only
one such payment, or one named in the narration (reference, cheque or invoice number). Then the entry is marked
**matched automatically**; otherwise it is left for a person. Nothing in the books is created or changed by this.
The page shows three totals, as in a bank reconciliation statement: matches your books; in the bank but not in your
books (to match or record); in your books but not in the bank after 3 days (often an uncleared cheque or a wrong
amount). A wrong automatic match can be undone ("Not the same"); that entry is then never auto-matched again.

### Shared invoices from trusted suppliers — `automation/shared-accept.ts`
Accepted automatically only if the supplier has at least N (default 3) accepted invoices with you, no dispute in the
last 180 days and none open, and the total is within your limit (default ₹50,000). Acceptance uses the Owner who
switched the rule on, through the normal `acceptShared` (snapshot hash and matching checks apply). Not built: matching
against purchase orders ("within ₹100 of my order"), because AccuLedger has no purchase-order module yet.

### HSN reuse — `hsn/reuse.ts`, Products page
Products without a code whose name matches (case, spacing and punctuation ignored) a product text a person already
decided are listed; one click by a person applies those codes and makes them the confirmer. Retired codes are skipped.

### GST return drafts — `tax/gst-return-draft.ts`, page **GST reports → Return drafts**
GSTR-1 tables (B2B, B2CL above ₹1,00,000 inter-state, B2CS, credit notes, HSN summary, document count) and GSTR-3B
headline figures (3.1(a), 4(A)(5), 3.2) with the existing set-off order. Downloadable as JSON in **AccuLedger's own
layout, not the GSTN offline-tool schema**. Not included: exports/SEZ, nil/exempt splits, RCM, ITC reversals,
amendments, GSTR-2B/IMS reconciliation. **AccuLedger never files.**

## Outside services (adapters; live behaviour not tested)

| Service | Setting | What exists | Live status |
|---|---|---|---|
| Bills by email | `INBOUND_EMAIL_PROVIDER` = test / sendgrid / mailgun / postmark | Webhook `/api/inbound-email/<provider>`; basic auth (SendGrid, Postmark, test) or HMAC + 15-min freshness (Mailgun); per-business secret address `bills+<token>@<domain>`; PDF/JPEG/PNG only, sniffed by content, 5 per email; uploaded with the intake Owner's permissions, then read and auto-confirm rules apply | Parsers tested with sample payloads; **no real provider tested** |
| WhatsApp reminders | `WHATSAPP_PROVIDER` = log / meta_cloud | Template message via the Cloud API; only customers whose opt-in the seller recorded (with how it was given); only the last 4 digits of the number are logged | Request shape tested with a stubbed fetch; **not sent to Meta** |
| Account Aggregator (bank connection) | `ACCOUNT_AGGREGATOR_PROVIDER` = setu / mock | Consent, daily sync, de-duplication by bank transaction id, automatic passbook check; Setu adapter + mock | Setu requests tested against a stubbed HTTP server only; **not run against Setu** |
| GSTIN check | `GSTIN_PROVIDER` = http (Day 5) | Generic HTTP adapter + mock | Not tested against a provider |
| GSP | `GSP_PROVIDER` = mock | Interface with `saveDraft` only (no file method) + mock | **No live GSP**; filing is always by a person with OTP/EVC |

Development-only values (`test`, `log`, `mock`) are refused in production by the release guards in `lib/env.ts`.

## Stays with a person
Filing GST returns · sending real money · resolving disputes and credit notes · closing audit signals · granting
access · accepting a bank match · applying remembered HSN codes · confirming the first bill from a new party.

## Known limits
- An automatic passbook match is not undone by itself if that payment is later reversed in the books; undo it with "Not the same".
- Bank matches are not undone automatically if the payment is later reversed: the line stays "matched" with the
  reversed payment; reverse from Payments and re-import if needed.
- Shared auto-accept and the bank-statement page process at most 100 / 300 rows at a time.
- Mailgun token replay is not stored; a replay is harmless because identical files are recognised by their hash.
- GST due-date alerts and drafts assume a monthly filer.
