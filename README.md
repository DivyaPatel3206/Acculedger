# AccuLedger

Financial management and transaction-verification platform for Indian SMEs: OCR invoice capture and review,
buyer/seller synchronisation with disputes, double-entry ledger and dashboards, indicative GST, HSN/GSTIN assistance,
payments (Razorpay test mode, cash, cheques) and reminders, a read-only RAG financial assistant, analytics and
forecasts, explainable audit intelligence with an auditor dashboard, transaction graph, Transaction Passport and a
hash-chained audit trail. Supplier funding and investment are **simulations, disabled by default**.

Day 10 redesigns the interface as a Swiss editorial publication on a golden-ratio grid (newsprint light theme by
default, a matching dark theme, numbered index rail, 61.8 / 38.2 layouts, a bill drawer beside the Sales and Purchases
registers; see [`docs/ui-theme.md`](docs/ui-theme.md)) and adds the **Financial calendar** (`/calendar`): bills,
payments, reminders, bank matching, configured tax dates and tasks on one time line, with .ics/.csv export
([`docs/financial-calendar.md`](docs/financial-calendar.md)).

Day 9 added a dark teal interface (top navigation, dashboard hero chart, "needs attention" panel; see
[`docs/ui-theme.md`](docs/ui-theme.md)) and research-driven features: late-payment risk learned from each business's
own history, an extraction evaluation harness with SROIE/DocILE adapters and synthetic GST invoices, seasonal-naive
forecasting with MASE, HSN suggestion accuracy, and a FinQA/TAT-QA regression runner for the local model
([`docs/research-roadmap.md`](docs/research-roadmap.md)).

**Status (Day 8): prepared for a controlled staging release — not production.** Read
[`docs/release-report.md`](docs/release-report.md) (test evidence, security review, feature status) and
[`docs/known-issues.md`](docs/known-issues.md) (blockers) first. The standard toolchain (lint, typecheck, vitest,
build, Playwright) has **not yet run** on this code; CI is the first step.

## Quick start

Node 22+, pnpm, Docker, psql. Full guide: [`docs/local-setup.md`](docs/local-setup.md).

```bash
pnpm install && cp .env.example .env      # fill BETTER_AUTH_SECRET, FIELD_ENCRYPTION_KEY (openssl rand -base64 32)
pnpm db:up && pnpm db:generate && pnpm db:deploy
pnpm seed:demo                             # optional: demo accounts + 12 months of fictional data
pnpm dev                                   # http://localhost:3000
```

`pnpm seed:demo` creates `demo@acculedger.test` (owner), `demo-accounts@acculedger.test` (accountant),
`demo-buyer@acculedger.test` (a buyer business) and `demo-auditor@acculedger.test` (read-only auditor), password
`Demo-Ledger-2026` unless you pass `--password`, and fills every page with fictional data. It refuses to run in
production and is safe to re-run: run `pnpm hsn:import-sample` first for HSN codes, and set `GSTIN_PROVIDER=mock`,
`RAG_EMBEDDING_PROVIDER=hash`, `FEATURE_FUNDING_ENABLED=true` / `FEATURE_INVESTMENT_ENABLED=true` (development only)
before re-running to fill GSTIN checks, the assistant and the simulations.

## Tests

```bash
pnpm lint && pnpm format:check && pnpm typecheck && pnpm exec prisma validate
TEST_DATABASE_URL=postgresql://<superuser>@localhost:5432/acculedger_test pnpm test:sql   # SQL suites (add TEST_OWNER_ROLE=acculedger_owner too)
TEST_DATABASE_URL=… TEST_APP_DATABASE_URL=… pnpm test                                   # unit + integration
pnpm build && pnpm test:e2e
pnpm eval:extraction --synthetic 60 --noise 0.25 --min-f1 0.93                           # extraction regression (also in CI)
```

CI: [`.github/workflows/ci.yml`](.github/workflows/ci.yml) (mock providers only, no secrets).

## Documentation

| Topic | Document |
|---|---|
| Local setup | [`docs/local-setup.md`](docs/local-setup.md) |
| Architecture and decisions | [`docs/architecture.md`](docs/architecture.md) |
| Data model | [`docs/schema-overview.md`](docs/schema-overview.md), [`docs/rls-design.md`](docs/rls-design.md) |
| Roles and permissions | [`docs/permission-matrix.md`](docs/permission-matrix.md) (generated: `pnpm docs:permissions`) |
| OCR and invoice review | [`docs/ocr-pipeline.md`](docs/ocr-pipeline.md) |
| Running on free plans (on-device OCR, shared rate limits, outside scheduler) | [`docs/free-hosting.md`](docs/free-hosting.md) |
| Buyer/seller sync and disputes | [`docs/sync-and-disputes.md`](docs/sync-and-disputes.md) |
| Ledger, GST, HSN/GSTIN | [`docs/accounting.md`](docs/accounting.md), [`docs/gst-engine.md`](docs/gst-engine.md), [`docs/hsn-gstin.md`](docs/hsn-gstin.md) |
| Payments sandbox and webhooks | [`docs/payments.md`](docs/payments.md), [`docs/deployment.md`](docs/deployment.md) §6 |
| AI assistant (RAG) and limitations | [`docs/rag-assistant.md`](docs/rag-assistant.md) |
| Analytics, forecasting and limitations | [`docs/analytics-forecasting.md`](docs/analytics-forecasting.md) |
| Audit intelligence, passport, integrity proof verification | [`docs/audit-integrity.md`](docs/audit-integrity.md) |
| Deployment, migrations, rollback, backups | [`docs/deployment.md`](docs/deployment.md) |
| Privacy, compliance, provider reviews | [`docs/compliance.md`](docs/compliance.md), [`docs/security-notes.md`](docs/security-notes.md) |
| Research-driven features and evaluation | [`docs/research-roadmap.md`](docs/research-roadmap.md) |
| UI theme (tokens, chart palette, accessibility) | [`docs/ui-theme.md`](docs/ui-theme.md) |
| Financial calendar (events, tax dates, tasks, export) | [`docs/financial-calendar.md`](docs/financial-calendar.md) |
| Performance (caching, streaming, what to tune) | [`docs/performance.md`](docs/performance.md) |
| Notifications and the daily alerts job | [`docs/notifications.md`](docs/notifications.md) |
| Automation: auto-confirm, bank matching, bills by email, WhatsApp, GST drafts, adapters | [`docs/automation.md`](docs/automation.md) |
| Release report and known issues | [`docs/release-report.md`](docs/release-report.md), [`docs/known-issues.md`](docs/known-issues.md) |

## Guardrails that are on by default

- Runtime DB role is RLS-subject (`NOBYPASSRLS`); every org table is FORCE-RLS.
- Live Razorpay keys are refused outside a production deployment; mock payment/GSTIN providers are refused in
  production; funding/investment flags are refused in a production deployment (`src/lib/env.ts`).
- GST figures are indicative; GSTIN checks are format-only unless a real provider is configured (none is).
- AI is read-only, uses local/open-source models only, and never produces the numbers itself.
- External integrity anchoring (OpenTimestamps/blockchain) is **not implemented**.

## Notes

- Prisma is pinned to 7.10.0.
- shadcn/ui-style components are hand-written (`src/components/ui`).
