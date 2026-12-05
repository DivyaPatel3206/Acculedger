# Row-Level Security design

Authorization is enforced twice: the service layer (`assertCan`) and PostgreSQL RLS. RLS is the backstop for a missing `where orgId = ...`, not a replacement for authorization.

## Connection strategy

- Two URLs. `DATABASE_URL` is the owner, used only by the Prisma CLI for migrations. `APP_DATABASE_URL` is the runtime role `acculedger_app` (`NOBYPASSRLS`, not superuser, DML grants only).
- Every request runs in `withTenant(ctx, fn)`: one transaction that first calls `set_config('app.user_id' | 'app.org_id' | 'app.access_mode', …, true)`. The `true` makes them transaction-local, so they cannot leak between requests and are safe with PgBouncer transaction pooling.
- `withTenant` is only called after `assertCan` has approved the (actor, action, org) combination.
- All tenant tables use `FORCE ROW LEVEL SECURITY`.

## Policies

- **Tenant tables (31):** SELECT `orgId = app_org_id()`. INSERT/UPDATE/DELETE additionally require `app_can_write()` (mode = `member`).
- **Auditor mode** (`app.access_mode = 'auditor'`): reads are allowed for the engagement's org; every write policy fails, so auditors are read-only at the database level.
- **organizations:** visible if it is the active org, you created it, or you hold a membership. Insert requires `createdBy = app_user_id()`.
- **memberships:** also readable by their own user (to find which orgs they belong to). **audit_engagements:** also readable by the auditor concerned.
- **audit_logs:** SELECT within the org; INSERT allowed (NULL org = platform event); no UPDATE/DELETE policy, no grant, plus a trigger that blocks mutation and truncation, even for the owner.
- **Customer self-access:** extra read-only policies on `invoices` (`customerUserId`), `invoice_items`, `payments` (`payerUserId`), `transaction_parties` and `transactions` for the named buyer. No other table is reachable.
- Not under RLS: `users`, `sessions`, `accounts`, `verifications` (Better Auth) and `hsn_codes` (global reference).

## Tested (real PostgreSQL, `pnpm test`)

Unfiltered queries return only the active org's rows; another org's rows cannot be read, updated, deleted, inserted or inferred by id; no context returns zero rows; auditor mode cannot write; customers see only their own invoices; `audit_logs` cannot be modified; the runtime role is not superuser. A mutation check (disabling RLS on `invoices`) makes 6 of these tests fail.

## Day 4: shared records and cross-organization functions

- **Participant tables** `shared_transactions`, `discrepancy_cases`, `discrepancy_events`: readable when the active org is the seller or the buyer org, or the user is the consumer buyer. The app role has **SELECT only**; all writes go through `share_invoice`, `respond_shared` and `case_action` (SECURITY DEFINER).
- Those functions read the caller's context first (user, org, mode, membership role), refuse auditor mode and unauthorized roles, then switch `app.org_id` to the counterparty only for the specific rows they write (pending purchase entry, status changes, notifications, audit rows) and restore it. They work under FORCE RLS with a **non-superuser** owner; nothing needs BYPASSRLS.
- Triggers keep the shared snapshot, parties and links immutable, allow only valid status edges, make credits additive and history append-only.
- `notifications`: readable/updatable (`readAt` only) by the recipient user; inserted only by the functions.
- `journals`: tenant policies, INSERT + SELECT only. `ledger_entries` lost UPDATE/DELETE. The deferred balance check counts lines in the journal's own org, so it is independent of the context at commit.
- `business_directory` (GSTIN → org): no grants to the app role at all; read only inside the functions, exact GSTIN only.
- Gap: the functions trust `app.user_id`/`app.org_id` like every policy does (limit 1 below).

## Day 5: system paths and new tables

- **Verified webhooks and cron jobs** run as the system user (`app_system_user()`, no membership) with the org context taken from the provider order (`payment_order_index`, no app grants) or the list of orgs with reminders on.
- **RLS enabled but not forced** (so owner-run SECURITY DEFINER functions can scan across orgs; the app role is still filtered): `provider_webhook_events` (app: SELECT own org only), `reminder_settings`, `notification_preferences` (self only).
- Buyer-initiated checkout (`create_payment_intent`, `payment_intent_update`) writes the PENDING payment in the seller's org after checking the caller is the buyer; the payer can read its own payment rows (`payer_select`).
- `_side()` now answers "not found" (P0002) to non-participants under any owner, so a superuser migration owner cannot leak existence.
- Tenant RLS on `cheque_events` (append-only) and `reminder_deliveries`. `hsn_codes` and import tables are global, read-only for the app; `hsn_apply_import()` is owner-only.
- The SQL suites pass with a superuser owner and with a non-superuser owner (FORCE RLS applies to it).

## Limits and gaps

1. RLS trusts the session variables. Code that sets the wrong org context defeats it. Keep `withTenant` the only entry point.
2. `users`/`accounts` are outside RLS, so any service could look up other users. A separate, narrower DB role for Better Auth is recommended.
3. Auditor scope and period are enforced in the service layer, not in SQL.
4. Superusers and `BYPASSRLS` roles ignore RLS. The Docker `POSTGRES_USER` is a superuser, so the app must never use it. The app does not yet verify its role at startup.
5. Cross-organization sharing is modeled only through `shared_transactions` (an immutable snapshot of the seller's invoice). Invoices themselves still belong to exactly one org; the buyer gets its own copy on acceptance.
6. Platform-admin support access to a tenant is deliberately absent.
