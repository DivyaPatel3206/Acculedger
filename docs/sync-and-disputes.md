# Day 4: buyer/seller synchronization and discrepancy cases

## Flow

```
seller confirms sales invoice ──► share_invoice()  ──► shared_transactions (PENDING_BUYER)
                                   │                    + buyer-side PURCHASE transaction (PENDING, no ledger effect)
                                   │                    + in-app notifications to buyer OWNER/ACCOUNTANT (+ optional email)
buyer: Accept ──► respond_shared('ACCEPT') ──► ACCEPTED; both transactions CONFIRMED; buyer posts the purchase
buyer: Dispute ─► respond_shared('DISPUTE') ─► DISPUTED; discrepancy_cases row (seller values + buyer claim kept side by side)
case actions ───► case_action(...)          ─► credit note / keep original / cancel / withdraw / reopen / accept resolution
```

`confirmInvoice` (Day 3) now calls `share_invoice` **in the same database transaction** for sales, so a confirmed
sale and its buyer-side pending entry commit together. Resolution failures do not undo the seller's confirmation;
they come back as a status (shown after confirming and on the Sales page, with a "Send to buyer" retry).

## Buyer resolution (no guessing)

| Relationship | Buyer must be | How it is matched |
|---|---|---|
| INDUSTRY_TO_SUPPLIER, SUPPLIER_TO_RETAILER, RETAILER_TO_RETAILER | an AccuLedger business of the right type | invoice buyer GSTIN = seller's customer record GSTIN, the customer record was **explicitly linked** by the seller (`linkBuyerAndShare`, which re-checks the exact-GSTIN match the user confirmed), and the linked org's profile GSTIN equals the invoice buyer GSTIN |
| RETAILER_TO_CUSTOMER | a CUSTOMER-persona user | the seller's customer record is linked to that user (`linkedUserId`) |

Names are never a lookup key. GSTIN → org lookups go through `business_directory`, which the app role cannot read;
`find_business_by_gstin()` answers one exact GSTIN at a time. Outcomes other than `SHARED`: `NEEDS_LINK`,
`BUYER_NOT_ON_PLATFORM`, `BUYER_MISMATCH` (link points at a different org than the GSTIN holder), `RELATIONSHIP_MISMATCH`,
`BUYER_INACTIVE`, `BUYER_NOT_VERIFIED` (only when `SYNC_REQUIRE_PROVIDER_VERIFIED_BUYER=true`), `SELLER_MISMATCH`,
`NO_BUYER_IDENTITY`, `NOT_ISSUED`, `NO_TRANSACTION`, `ALREADY_SHARED`.

**Verification caveat:** no GSTIN provider is integrated, so every profile is `NOT_VERIFIED`. The match is exact-GSTIN
plus an explicit link, and the buyer's verification state is recorded on the shared record and shown to the buyer. Turn
on `SYNC_REQUIRE_PROVIDER_VERIFIED_BUYER` once a provider exists.

## Duplicates

- `shared_transactions.sellerInvoiceId` is unique: sharing twice returns `ALREADY_SHARED`.
- If the buyer had already recorded the same invoice (same seller GSTIN + number) from its own OCR upload, the sync
  links that transaction instead of creating a second one. Accepting then requires the amounts to match.
- A buyer OCR-confirming an invoice the supplier already shared is blocked (`SHARED_BY_SUPPLIER`).
- Accept is idempotent: the row is locked, a second accept returns the first `acceptedBy/acceptedAt` and posts nothing.
  Accept carries the snapshot hash the buyer saw; a different hash is refused.

## Discrepancy cases

Categories: different total, quantity, tax, invoice number, wrong buyer, wrong seller, mismatched line items, other.
Each case stores `sellerValues` (the shared snapshot) and `buyerClaimed` (the buyer's values), both immutable, plus
an append-only `evidence` list, `status`, `responsibleParty`, `outcome`, and `discrepancy_events` (comments, evidence,
every status change, credit notes, resolution) which cannot be edited or deleted.

| Status | Responsible | Seller may | Buyer may |
|---|---|---|---|
| OPEN | seller | comment, evidence, keep original, issue credit note, cancel invoice | comment, evidence, withdraw |
| AWAITING_BUYER | buyer | comment, evidence | comment, evidence, accept resolution, reopen, withdraw |
| RESOLVED / WITHDRAWN | – | – | – |

Only OWNER/ACCOUNTANT act on disputes (STAFF has `disputes:read`). One active case per shared transaction.

**The seller's invoice is never overwritten.** A credit note is a separate document (tracked in
`invoices.creditedPaise` and `shared_transactions.credit*`, capped per tax head and by the unpaid balance). Cancelling
changes only the invoice status; the contents stay. Withdrawing returns the invoice to PENDING_BUYER.

## Where the logic lives

The database functions in `prisma/migrations/0004_sync_ledger_gst` are the authority for cross-organization state:
they check the caller's own context and membership role, switch `app.org_id` only for the rows they must write in the
other organization, and restore it. The app role has SELECT only on `shared_transactions`, `discrepancy_cases`,
`discrepancy_events` and cannot insert notifications. `src/server/sync/dispute-rules.ts` mirrors the action table for
the UI. `src/server/sync/sync.service.ts` authorizes, validates (Zod), calls the functions and posts the caller's own
accounting in the same transaction.

## Email

`EMAIL_PROVIDER=none` (default) = in-app only. `log` = development: logs that an email would be sent, nothing else.
No real email provider is bundled. Emails are sent after commit and contain no amounts or line items.

## Tests

- `prisma/tests/sync_ledger.test.sql` (81 checks, run with `pnpm test:sql`): buyer resolution (wrong mapping, similar
  name, wrong org type, unlinked), notifications only to authorized roles, accept/duplicate accept/stale hash, cross-org
  leakage sweep, dispute preservation, credit note caps, cancellation, consumer flow, journal balance/idempotency/immutability.
  Verified here against PostgreSQL 16 with both a superuser and a **non-superuser** migration owner.
- `src/server/__tests__/sync-flow.int.test.ts`: the same flows through the TypeScript services (OCR confirm → share →
  accept/dispute → postings → dashboards). **Written but not executed in the build sandbox** (no npm registry access).
