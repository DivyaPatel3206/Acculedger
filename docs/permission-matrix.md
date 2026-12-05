# Permission matrix

> Generated from `src/server/security/permissions.ts` by `pnpm docs:permissions`. Do not edit by hand.

Legend: **R** read, **W** write, **M** manage (approve/resolve/delete/role changes). "–" = denied.

## Business organizations (membership role x resource)
Effective permission = org type may use the resource AND the role grants the verb. Org-level resources (members, business_profile, pan, bank, audit_log, audit_engagements) apply to every org type.

### RETAILER organization

| Resource | OWNER | ACCOUNTANT | STAFF |
|---|---|---|---|
| sales | RWM | RW | RW |
| purchases | RWM | RW | – |
| parties | RWM | RW | R |
| products | RWM | RW | RW |
| gst | RWM | RW | – |
| receivables | RWM | RW | R |
| payables | RWM | RW | – |
| payments | RWM | RW | R |
| reports | RWM | R | – |
| documents | RWM | RW | RW |
| ledger | RWM | RW | – |
| disputes | RWM | RW | R |
| risk | RWM | RW | – |
| funding | RWM | RW | – |
| investments | RWM | R | – |
| members | RWM | R | – |
| business_profile | RWM | R | R |
| pan | RWM | R | – |
| bank | RWM | – | – |
| audit_log | RWM | R | – |
| audit_engagements | RWM | – | – |

### SUPPLIER organization

| Resource | OWNER | ACCOUNTANT | STAFF |
|---|---|---|---|
| sales | RWM | RW | RW |
| purchases | RWM | RW | – |
| parties | RWM | RW | R |
| products | RWM | RW | RW |
| gst | RWM | RW | – |
| receivables | RWM | RW | R |
| payables | RWM | RW | – |
| payments | RWM | RW | R |
| reports | RWM | R | – |
| documents | RWM | RW | RW |
| ledger | RWM | RW | – |
| disputes | RWM | RW | R |
| risk | RWM | RW | – |
| funding | RWM | RW | – |
| investments | RWM | R | – |
| members | RWM | R | – |
| business_profile | RWM | R | R |
| pan | RWM | R | – |
| bank | RWM | – | – |
| audit_log | RWM | R | – |
| audit_engagements | RWM | – | – |

### INDUSTRY organization

| Resource | OWNER | ACCOUNTANT | STAFF |
|---|---|---|---|
| sales | RWM | RW | RW |
| purchases | n/a | n/a | n/a |
| parties | RWM | RW | R |
| products | RWM | RW | RW |
| gst | RWM | RW | – |
| receivables | RWM | RW | R |
| payables | n/a | n/a | n/a |
| payments | RWM | RW | R |
| reports | RWM | R | – |
| documents | RWM | RW | RW |
| ledger | RWM | RW | – |
| disputes | RWM | RW | R |
| risk | RWM | RW | – |
| funding | RWM | RW | – |
| investments | RWM | R | – |
| members | RWM | R | – |
| business_profile | RWM | R | R |
| pan | RWM | R | – |
| bank | RWM | – | – |
| audit_log | RWM | R | – |
| audit_engagements | RWM | – | – |

"n/a" = this org type has no such feature.

## Non-member personas

| Persona | Access |
|---|---|
| CUSTOMER | Read `own_invoices`, `own_payments`, `own_receipts`, `own_transactions` where they are the named customer/payer; `own_transactions:write` only to accept or dispute an invoice addressed to them. Nothing else. |
| AUDITOR | Read-only, only for an ACTIVE `audit_engagement` (org + period + scopes). Auditable resources: sales, purchases, parties, products, gst, receivables, payables, payments, reports, documents, ledger, disputes, audit_log, business_profile, risk. Never `pan`, `bank`, `members`. Dated records outside the period are denied. Single write exception: with the `risk` scope an auditor may record investigation work on alerts (comments, status, resolution); never business records. |
| ADMIN | Platform actions only: `platform_users`, `platform_orgs`, `platform_audit_metadata`. **No business records**, even if the account also holds a membership. Support access to a tenant must be a separate, explicit, logged grant (not built yet). |

## Sensitive fields
- PAN: `pan:read` (Owner, Accountant) returns a masked value; full reveal is a separate audited call. `pan:write`/`bank` are Owner-only. Everyone else gets no PAN field at all.
- Bank details: Owner only; stored encrypted in a separate table.
- Product purchase price: requires `purchases:read`.
