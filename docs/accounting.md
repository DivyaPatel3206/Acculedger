# Accounting: ledger, postings and dashboards

## Service layer

`src/server/accounting/ledger.service.ts` is the only writer of `journals` and `ledger_entries`. It runs inside the
caller's `withTenant` transaction, so a posting commits with the business change that caused it, or not at all.
Rules are pure functions in `posting-rules.ts` (version `posting-rules-v1`, stored on each journal).

## Guarantees (database-enforced, migration 0004)

| Rule | Enforcement |
|---|---|
| One journal per business event | `UNIQUE (orgId, eventType, sourceId)`; posting uses `INSERT … ON CONFLICT DO NOTHING`, so retries and concurrent requests post once |
| Balanced | deferred constraint trigger at COMMIT: ≥ 2 lines, debits = credits > 0 (also checked in TS before insert) |
| Atomic | journal + lines in one transaction; an unbalanced or partial journal fails the commit |
| Immutable | UPDATE/DELETE blocked by trigger and revoked from the app role; corrections are reversal journals |
| Reversed at most once | `reversesJournalId` UNIQUE; a reversal cannot itself be reversed |
| Same org | trigger: line, journal and account must share `orgId`; RLS on all three |

## Event mapping

| Event | Source id | Posted by | Dr | Cr |
|---|---|---|---|---|
| SALES_INVOICE_ISSUED | invoice | seller at confirm | Accounts receivable (total) | Sales (subtotal), Output CGST/SGST/IGST |
| PURCHASE_INVOICE_RECORDED | invoice | buyer at own OCR confirm **or** on accepting a shared invoice | Purchases, Input CGST/SGST/IGST | Accounts payable |
| PAYMENT_RECEIVED / PAYMENT_MADE | payment | recorder | Bank / AP | AR / Bank |
| CREDIT_NOTE_ISSUED | discrepancy event | seller | Sales credit notes, Output GST heads | AR |
| CREDIT_NOTE_RECEIVED | discrepancy event | buyer on accepting the resolution | AP | Purchase credit notes, Input GST heads |
| REVERSAL | reversed journal | payment reversal, invoice cancellation | mirror | mirror |

- Issuing an invoice never touches Bank. Cash figures come only from the Bank account (recorded payments).
- A pending or disputed supplier invoice has **no** ledger effect on the buyer until accepted.
- Each organization posts only its own side, in its own context; there are no cross-organization postings.
- Cancellation reverses every un-reversed journal of the invoice (issue + credit notes) and is blocked while payments
  are recorded. Reversals are dated on the day they are made.

## Chart of accounts (per org, created on first posting)

1000 Bank · 1100 AR · 1300 Supplier advances · 2300 Customer advances (overpayments, Day 5) · 1201–1203 Input CGST/SGST/IGST (*potential ITC*) · 2100 AP · 2201–2203 Output CGST/SGST/IGST ·
4000 Sales · 4100 Sales credit notes (contra) · 5000 Purchases (expensed, no inventory valuation) · 5100 Purchase credit notes (contra).

## Payments

Day 5 (`docs/payments.md`): online payments post `PAYMENT_RECEIVED` (seller) and, in the same transaction, a mirror `PAYMENT_MADE` (buyer) only when a verified provider event captures them; any amount above the invoice balance goes to advances. Cheques post on clearance and reverse on a post-clearance bounce. Cash and transfers post on confirmation.

### Manual payments (Day 4)

`payment.service.ts`: record against an open invoice (no overpayment: `paid + credited ≤ total`, also a DB CHECK),
reverse once with a reason (status `REVERSED`, mirror journal). No payment provider or webhook is wired yet.

## Dashboard definitions

| Figure | Definition |
|---|---|
| Net sales / purchases | ledger: Sales − Sales credit notes (Purchases − Purchase credit notes), last 12 calendar months, excl. GST |
| Output GST / Input GST (potential ITC) | ledger balance per head in the window, net of credit notes; ITC eligibility not validated |
| Receivables / payables outstanding | open invoices: total − credit notes − recorded payments; cross-checked against the AR/AP ledger balance (mismatch is shown) |
| Overdue | outstanding past due date; ageing buckets not due / 1–30 / 31–60 / 61–90 / 90+ days; no due date = not overdue |
| By customer / supplier / product | invoiced taxable value of non-cancelled invoices in the window, **before** credit notes (labelled) |
| Profit / loss | net sales − net purchases (accrual; no other expenses or inventory recorded yet) |
| Cash flow | Bank debits (in) and credits (out) per month |
| Awaiting acceptance / disputed | `shared_transactions` in PENDING_BUYER / DISPUTED for the org's side |

Pure aggregation (`reports.ts`) is unit-tested; queries are in `dashboard.service.ts`.
