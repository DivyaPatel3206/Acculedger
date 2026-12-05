# Staging deployment and rollback (Day 8)

Target: a **controlled staging release** on Vercel + managed PostgreSQL (Mumbai) + private S3 (ap-south-1), all
providers in test/mock mode. Nothing here enables live payments, funding or investment. No secret values belong in
this repository; every value below is set in the provider dashboards or secret stores.

> **Free plans:** to run on Vercel Hobby + Neon Free with an outside scheduler, follow `docs/free-hosting.md`.

## 1. GitHub repository and protected `main`

1. Create a **private** repository; push the code (`.env` is git-ignored; `.env.example` is the only env file committed).
2. Settings → Branches → add a rule for `main`: require a pull request, ≥ 1 approval, dismiss stale approvals,
   require status check **`ci / checks`**, require branches up to date, block force pushes and deletion, include
   administrators. Enable secret scanning + push protection and Dependabot alerts.
3. CODEOWNERS for `prisma/migrations/**`, `src/server/security/**`, `src/server/payments/**` (two-person review of
   migrations and security code is recommended).

## 2. GitHub Actions CI (`.github/workflows/ci.yml`)

Runs on every PR and on `main`: secrets guard (no committed `.env*`, no live Razorpay/AWS key patterns) →
`prisma validate` → `prisma generate` → lint → format check → typecheck → SQL suites (non-superuser owner and
superuser owner) → `pnpm test` (unit + integration against a `pgvector/pgvector:pg16` service) → `pnpm build` →
Playwright smoke. CI uses throwaway values only (`PAYMENT_PROVIDER=mock`, `RAG_PROVIDER=none`, flags false).
**Status: written, not yet executed** (this preparation environment had no package registry access).

## 3. Vercel staging project

> **Dec 2026 change:** `vercel.json` now pins functions to `sin1` (Singapore), next to the current Neon database
> (`ap-southeast-1`), runs `prisma generate` before `next build`, and runs every cron once a day so the project
> deploys on Vercel's free Hobby plan. On a paid plan with a Mumbai database, set `"regions": ["bom1"]` and the
> payments job back to `*/10 * * * *` (pending online payments are otherwise re-checked only daily).


- Import the repo; framework Next.js; install `pnpm install --frozen-lockfile`; build `pnpm build`.
- Region: `vercel.json` pins functions to **`bom1` (Mumbai)** so they sit next to the database.
- Environments: **Preview** (PR builds) and **Production of the staging project** use the *staging* database and
  bucket. Create a **separate Vercel project** (or team) for real production later — never share env vars.
- Env vars (Settings → Environment Variables), per environment: `DATABASE_URL` (owner — only if migrations run from
  CI, otherwise omit from Vercel), `APP_DATABASE_URL` (runtime role), `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`
  (staging URL), `FIELD_ENCRYPTION_KEY` (`openssl rand -base64 32`, unique per environment), `S3_BUCKET`,
  `AWS_REGION=ap-south-1`, AWS credentials (prefer Vercel OIDC → IAM role over static keys), `PAYMENT_PROVIDER=razorpay`
  with **test** keys, `RAZORPAY_WEBHOOK_SECRET`, `CRON_SECRET`, `EMAIL_PROVIDER=test` (or `resend` with a sandbox
  domain), `GSTIN_PROVIDER=none`, `RAG_PROVIDER=none` (or a self-hosted model URL reachable from Vercel),
  `FEATURE_FUNDING_ENABLED=false`, `FEATURE_INVESTMENT_ENABLED=false`, `RAZORPAY_ALLOW_LIVE=false`.
- **Guards at startup** (`src/lib/env.ts` → `releaseGuards`): live Razorpay keys or `RAZORPAY_ALLOW_LIVE` are refused
  in development, test and **Vercel Preview**; `PAYMENT_PROVIDER=mock`, `GSTIN_PROVIDER=mock` and hash embeddings
  are refused in production builds; funding/investment flags are refused when `VERCEL_ENV=production`.
  Note: staging deployed as Vercel "Production" is treated as production by these guards (mock providers refused) —
  use Razorpay **test** keys there, not the mock provider.
- Cron (`vercel.json`): `/api/jobs/payments` every 10 min and `/api/jobs/reminders` at 03:30 UTC (09:00 IST). Vercel
  sends `Authorization: Bearer $CRON_SECRET`. Sub-daily crons need a paid Vercel plan.
- Function limits: OCR (Tesseract + PDF rendering) runs in the request; large scans can exceed default memory/time.
  Set the upload route's function memory ≥ 1 GB / max duration ≥ 60 s, or move OCR to a background worker
  (see known issues). Native packages (`@napi-rs/canvas`, `tesseract.js`) are excluded from bundling in `next.config.ts`.

## 4. PostgreSQL (Mumbai) — separate staging and production

- Choose a managed Postgres **16** with **pgvector** in `ap-south-1`/Mumbai (e.g. AWS RDS, Neon or Supabase in
  ap-south-1 — confirm availability and data-residency terms at signup). Two **separate** instances/projects:
  `acculedger-staging`, `acculedger-prod` — different credentials, networks and backups.
- Roles (once per database, as admin):
  ```sql
  CREATE ROLE acculedger_owner LOGIN PASSWORD '<from secret store>';          -- owns schema, runs migrations
  CREATE ROLE acculedger_app LOGIN NOBYPASSRLS PASSWORD '<from secret store>'; -- runtime, RLS-subject
  GRANT CONNECT ON DATABASE acculedger TO acculedger_app;
  ALTER SCHEMA public OWNER TO acculedger_owner;
  ```
  The runtime role must **not** be superuser or `BYPASSRLS` (`isolation.int.test.ts` asserts this). Require TLS
  (`?sslmode=require`) in both URLs. Use the provider's pooled endpoint for `APP_DATABASE_URL` and a direct
  endpoint for migrations.
- Extensions needed: `vector`, `pg_trgm` (created by migrations; the provider must allow them).

## 5. Private S3, least-privilege IAM, restricted CORS

- Bucket `acculedger-staging-docs` in `ap-south-1`: Block Public Access (all four), ACLs disabled (bucket owner
  enforced), default encryption SSE-S3 (the app also sets `AES256`) or SSE-KMS, versioning on, lifecycle for
  non-current versions, server access logging to a separate log bucket. Separate bucket for production.
- IAM policy for the app role (no `s3:*`, no bucket listing):
  ```json
  { "Version": "2012-10-17", "Statement": [{ "Effect": "Allow", "Action": ["s3:PutObject", "s3:GetObject"],
    "Resource": "arn:aws:s3:::acculedger-staging-docs/orgs/*" }] }
  ```
  Add `"Condition": {"StringEquals": {"s3:x-amz-server-side-encryption": "AES256"}}` on PutObject if desired.
- CORS: the app downloads through 300-second presigned GET URLs minted after authorization (`PRESIGN_TTL_SECONDS`);
  uploads go through the server. Restrict CORS to `GET` from the staging origin only (or no CORS rule if previews
  open in a new tab). Never allow `*`.
- **Not verified here:** S3 behaviour was tested only through the local adapter; run one upload/preview on staging.

## 6. Razorpay test-mode webhook

1. Razorpay Dashboard in **Test Mode** → API Keys → generate `rzp_test_…` key id/secret → Vercel env.
2. Webhooks → add `https://<staging-host>/api/webhooks/razorpay`, set a strong secret (= `RAZORPAY_WEBHOOK_SECRET`),
   events: `payment.authorized`, `payment.captured`, `payment.failed`, `order.paid`, `refund.created`, `refund.processed` (refunds go to manual review).
3. Verify: make a test payment with Razorpay test cards/UPI; confirm the invoice settles only after the webhook;
   resend the same webhook from the dashboard → no second settlement (idempotent inbox); send a request with a wrong
   signature → 401 and nothing stored. Details: `docs/payments.md`.
4. Live mode stays off (`RAZORPAY_ALLOW_LIVE=false`; live keys are refused outside a production deployment).

## 7. Migrations: deploy and rollback

- Deploy from CI or a release job with the **owner** URL, never from developer laptops against staging/prod:
  `pnpm exec prisma migrate deploy` (applies `prisma/migrations/0001…0008` in order, each in one transaction).
- Before each production migration: take an on-demand snapshot / note the PITR timestamp; run
  `prisma migrate diff --from-migrations prisma/migrations --to-schema prisma/schema.prisma --exit-code` in CI.
- **Rollback**: Prisma has no automatic down-migrations. Preferred = **roll forward** with a corrective migration.
  If a migration failed half-way: fix the cause, then `prisma migrate resolve --rolled-back <name>` and redeploy.
  For a bad but successful migration on production: restore the pre-migration snapshot/PITR into a new instance,
  verify, and switch `APP_DATABASE_URL` (data written since the snapshot must be reconciled — audit chains will show
  the gap). Application rollback = Vercel "Instant Rollback" to the previous deployment, only if the schema is still
  compatible.
- Day 7–8 notes: `0007` adds enum values, a hash chain backfill (disables the append-only trigger only inside the
  migration transaction) and integrity triggers; `0008` only changes function privileges.

## 8. Observability: Sentry and Inngest

**Not implemented** in the codebase. Recommended next steps: `@sentry/nextjs` with `sendDefaultPii: false`, request
bodies and cookies scrubbed, `beforeSend` removing `authorization`, `cookie`, GSTIN/PAN patterns; Inngest (or a queue)
for OCR, scans, reindexing and reminders instead of in-request work. Until then: Vercel logs (the app logs error
names only, never payloads) and the `/api/health` probe.

## 9. Backup, restore and recovery

- Enable automated backups with **PITR** (≥ 7 days staging, ≥ 30 days production) and cross-region copies for prod.
- S3 versioning + lifecycle; consider Object Lock (compliance mode) for original invoice documents.
- **Restore drill (do before go-live):** restore the latest backup to a scratch instance, run
  `SELECT * FROM audit_chain_verify()` per organization (set `app.org_id`), compare batch roots on the Audit
  intelligence page, and spot-check document downloads. Record RPO/RTO achieved.
- After any restore, audit chains continue from the restored head; record the incident in the audit log of affected
  organizations and re-seal a Merkle batch.
- Secrets: rotate `BETTER_AUTH_SECRET` (logs everyone out), `CRON_SECRET`, Razorpay webhook secret as needed.
  **`FIELD_ENCRYPTION_KEY` cannot be rotated without re-encrypting PAN/bank fields** — store it in a secret manager
  with backup; losing it makes encrypted fields unrecoverable.
