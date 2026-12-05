# Local setup

Requires Node 22+, pnpm (version pinned in `package.json`), Docker, `psql` (for SQL tests).

```bash
pnpm install
cp .env.example .env
# BETTER_AUTH_SECRET and FIELD_ENCRYPTION_KEY: openssl rand -base64 32
pnpm db:up            # PostgreSQL 16 + pgvector; first start creates acculedger_app and the _test database (docker/initdb)
pnpm db:generate      # Prisma client
pnpm db:deploy        # applies prisma/migrations 0001…0008
pnpm hsn:import-sample   # optional: development HSN sample (NOT authoritative)
pnpm dev              # http://localhost:3000 → register, create your business
```

Optional development settings in `.env`:

- `PAYMENT_PROVIDER=mock` (simulated checkout) or `razorpay` with **test** keys (`docs/payments.md`).
- `GSTIN_PROVIDER=mock` (labelled MOCK).
- `RAG_PROVIDER=ollama` + `RAG_BASE_URL`, `RAG_GENERATION_MODEL`, `RAG_EMBEDDING_MODEL` (`docs/rag-assistant.md`).
- `CRON_SECRET` then call `POST /api/jobs/payments` and `/api/jobs/reminders` with `Authorization: Bearer …`.
- `FEATURE_FUNDING_ENABLED=true` / `FEATURE_INVESTMENT_ENABLED=true` only to demo the **simulations**.

## Tests

```bash
pnpm lint && pnpm format:check && pnpm typecheck
pnpm exec prisma validate
TEST_DATABASE_URL=postgresql://<superuser>@localhost:5432/acculedger_test pnpm test:sql            # SQL suites
TEST_DATABASE_URL=... TEST_OWNER_ROLE=acculedger_owner pnpm test:sql                                # as non-superuser owner
TEST_DATABASE_URL=... TEST_APP_DATABASE_URL=postgresql://acculedger_app:...@localhost:5432/acculedger_test pnpm test  # unit + integration
pnpm build && pnpm test:e2e
```

Without `TEST_DATABASE_URL`, `pnpm test` runs unit tests only and prints that integration suites were skipped.

## Using the main flows

- OCR: `/ocr-upload` → upload JPG/PNG/PDF (≤ 15 MB, type sniffed) → side-by-side review → correct fields →
  confirm (see `docs/ocr-pipeline.md`). OCR finishing never confirms an invoice by itself.
- Sharing with a buyer: confirm a sales invoice to a platform business (exact GSTIN + directory link) → the buyer sees
  a pending purchase → accept or dispute (`docs/sync-and-disputes.md`).
- Audit: `/audit-intelligence` → Run rule scan → open an alert → investigate/resolve; `/passport/<invoice id>`;
  Verify audit chain / Seal Merkle batch / Download proof bundle (`docs/audit-integrity.md`).
