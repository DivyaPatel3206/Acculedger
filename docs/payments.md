# Day 5: payments, cheques, cash and reminders

No real money is moved by default. `PAYMENT_PROVIDER=none` (default) turns online payments off; `mock` is a simulated
provider for development (refused in production, every row labelled `SIMULATED`); `razorpay` refuses live keys unless
`RAZORPAY_ALLOW_LIVE=true`. Supplier funding / investment flows stay off and are unrelated.

## Lifecycle

```
PENDING ─► AUTHORIZED ─► CAPTURED ─► REFUNDED / REVERSED          (only CAPTURED moves money in the books)
   ├────────────────────►│
   ├─► FAILED ─┐  retry or late capture on the same provider order
   └─► EXPIRED ┴─► AUTHORIZED / CAPTURED
MANUALLY_RECORDED ─► REVERSED                                      (cash / transfers entered by a person)
```
Enforced twice: `payment-state.ts` (decisions, unit-tested) and the `guard_payment` trigger (SQL-tested). Amount,
invoice, method, direction, currency and provider references are immutable; payments cannot be deleted.

Each payment records amount (paise), method, provider, provider order/payment ids, status, created / settled times,
failure code and reason, evidence and confirming person (manual), and reconciliation state.

## Online payment (Pay Now)

1. The buyer org's Owner/Accountant (or the consumer buyer) opens an **accepted** shared invoice and clicks Pay now.
2. `create_payment_intent()` checks they are the buyer, locks the **seller's** invoice and refuses amounts above
   `total − paid − credit notes − in-flight payments` (unexpired PENDING/AUTHORIZED orders and uncleared cheques), so
   two tabs cannot overpay. It creates a PENDING payment in the seller's books (visible to the payer).
3. The server creates the provider order (timeout `PROVIDER_TIMEOUT_MS`). On timeout/error the intent is marked
   FAILED (`TIMEOUT` / `HTTP_5XX` …) and nothing was charged. The order amount must equal the intent.
4. The browser opens hosted checkout (Razorpay Checkout.js). **No card, UPI or bank details reach this application.**
5. The checkout callback signature (`HMAC(order_id|payment_id, key_secret)`) is verified and recorded
   (`callbackVerifiedAt`). The UI says "processing". **It does not change the payment status or the invoice.**
6. The provider's webhook arrives at `POST /api/webhooks/razorpay`:
   - signature verified over the **raw body** (`X-Razorpay-Signature`, constant-time) → else 401, nothing stored;
   - stored once in `provider_webhook_events` (unique provider event id, `X-Razorpay-Event-Id`), payload allow-listed
     (no card/VPA/contact/email);
   - org resolved by provider order id (`payment_order_index`, not readable by the app role);
   - applied in **one transaction**: order, amount and currency validated; payment → CAPTURED; seller invoice balance;
     seller `PAYMENT_RECEIVED` journal; buyer mirror payment (OUT), buyer invoice balance and `PAYMENT_MADE` journal;
     notifications; audit. Duplicates (same event id, or a second "captured" for the same order) change nothing.
   - Mismatched amount/currency/order → payment flagged NEEDS_REVIEW, invoice untouched.
   - Captured more than the balance (e.g. a late capture after a manual payment) → invoice paid only up to the balance,
     the excess posted to *Customer advances* (buyer: *Supplier advances*) and flagged for review. Refunds are not
     automated: refund events go to review.
7. Retries/reconciliation (`POST /api/jobs/payments`, every ~10 min): reprocesses FAILED/stale events with backoff
   (after 5 attempts → NEEDS_REVIEW) and asks the provider (server-to-server, authenticated) about unfinished orders
   past expiry. A captured payment found this way goes through the same inbox path; none → EXPIRED.

## Finance reconciliation screen (`/payments/reconciliation`)

Bounced-cheque alerts, payments needing review (with reason), unfinished online payments past expiry (re-check with
provider), provider events not applied (retry), cheques awaiting deposit/clearance, failed payments in the last 30 days.
"Mark resolved" requires a note and is audited. Events for unknown orders are kept platform-side (no org sees them).

## Cash and cheques (Owner/Accountant only)

- **Cash:** amount, date and a receipt/voucher reference are required; the confirming person and time are stored
  (DB CHECK for new rows). Posts immediately.
- **Bank transfer / UPI to your own account:** UTR / bank reference required. Posts immediately.
- **Cheque:** number, bank, cheque date, received date, drawer. Recorded **pending** (reserves the balance, not
  counted as paid). `RECEIVED (pending) → DEPOSITED → CLEARED`; `→ BOUNCED` from any of them; `RECEIVED → CANCELLED`.
  Deposit is refused before a post-dated cheque's date and after three months (stale). Clearance requires the bank
  statement / credit reference and posts the receipt. A bounce requires the bank's return reason; after clearance it
  reverses the receipt exactly once. Every bounce raises a HIGH `CHEQUE_BOUNCED` risk alert and notifies Owners and
  Accountants. History is append-only (`cheque_events`). **Bounces are entered manually** — no bank bounce API is assumed.
  Bank charges and legal notices for bounced cheques are not modelled.
- Cards and netbanking cannot be entered manually (DB CHECK).

## Reminders

Settings (`/payments/reminders`): days before the due date (default 7 and 1), on the due date, overdue every N days
(default 7, max 3), email and/or in-app. **Only the Owner can switch automatic reminders on**; that is recorded as the
standing approval that replaces per-reminder approval from Day 1.

`POST /api/jobs/reminders` (daily, e.g. 09:00 IST): computes the calendar day in `APP_TIMEZONE` (Asia/Kolkata), plans
reminders per open sales invoice (`plan.ts`), inserts them under a unique `(invoice, rule, due date)` key — re-runs never
duplicate — and sends at most one per invoice per run (earlier missed ones are recorded as superseded; a missed run is
caught up for two days). Disputed invoices are skipped. Recipients are resolved in the database (`reminder_prepare`):

| Buyer | In-app | Email |
|---|---|---|
| AccuLedger business (shared invoice) | Owners + Accountants | same people, unless they turned reminder emails off |
| Linked consumer | the consumer | the consumer, unless opted out |
| Off-platform customer | – | the reminder email the seller set, unless the customer opted out |

Deliveries are tracked per channel and recipient (`reminder_deliveries`: queued/sent/failed/skipped, attempts, last
error, provider message id). Failed emails retry after 15 min, 1 h and 6 h, then stop. Invoices paid or cancelled before
sending are skipped. Platform users' emails contain no amounts (sign in to see them).

**Email adapters:** outside production the default is `test` (in-memory outbox, nothing sent). `resend` sends via the
Resend API and must be set explicitly with `RESEND_API_KEY` and a verified `EMAIL_FROM`. `log` prints a line only.

## Test-mode setup (Razorpay)

1. Razorpay Dashboard → switch to **Test mode** → API keys → generate (`rzp_test_…`).
2. `.env`: `PAYMENT_PROVIDER=razorpay`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` (any long
   random string you also enter in step 3). Leave `RAZORPAY_ALLOW_LIVE=false`.
3. Dashboard (test mode) → Webhooks → add `https://<your-host>/api/webhooks/razorpay` with that secret and the events
   `payment.authorized`, `payment.captured`, `payment.failed`, `order.paid`. For local development expose the dev server
   with a tunnel (for example `cloudflared tunnel --url http://localhost:3000`).
4. Enable automatic capture for test payments in the dashboard's payment capture settings (otherwise payments stay
   AUTHORIZED; capturing authorized payments from here is not implemented).
5. Pay with the test card / UPI details from Razorpay's test-mode documentation.
6. Schedule the jobs: `CRON_SECRET=<32+ chars>`, then e.g. `curl -X POST -H "Authorization: Bearer $CRON_SECRET" https://<host>/api/jobs/payments`
   every 10 minutes and `/api/jobs/reminders` daily.

Without Razorpay: `PAYMENT_PROVIDER=mock` shows a SIMULATED checkout with "Simulate success/failure" buttons that send a
signed provider-format webhook through the real verification and processing path.

**Cashfree:** `providers/cashfree.ts` implements webhook signature verification (`base64(HMAC(timestamp + body))`);
order creation, event mapping and status lookup are a documented boundary and fail with NOT_IMPLEMENTED.

## Still manual / not done

- Refunds (provider refund events go to review), capture of authorized-only payments, partial refunds.
- Cheque bounces, bank charges, stale-cheque replacement; bank statement import / auto-matching.
- Marketplace settlement (paying the seller's own merchant account, e.g. Razorpay Route) is not modelled; the test
  integration uses one platform test account.
- The Razorpay adapter, Resend adapter, webhook route and the TypeScript services were **not exercised** in the build
  sandbox (no network, no npm install). The SQL layer and pure logic were tested (see below).

## Tests

- `prisma/tests/payments_hsn_reminders.test.sql` (82 checks, `pnpm test:sql`): intents (buyer only, after acceptance,
  overpayment, parallel in-flight reserve, cash refused online), attach/callback rules (callback never settles), inbox
  idempotency and claiming, unknown orders, state-machine edges and immutability, hosted-only cards, cash evidence,
  cross-org isolation, cheque transitions and history, reminder approval, de-duplication, recipient authorization and opt-outs.
- `src/server/payments/__tests__/payments.test.ts`: event decisions (duplicate, mismatch, overpayment, late failure),
  Razorpay/Cashfree signatures, payload redaction, advance postings. `src/server/reminders/__tests__/plan.test.ts`.
- `src/server/__tests__/payments-flow.int.test.ts`: end-to-end through the services with the mock provider (success,
  duplicate webhook, invalid signature, amount mismatch, overpayment, failure, provider timeout, reconciliation expiry,
  cash/cheque/bounce, reminders without duplicates, email failure retry) — **written, not executed here**.
