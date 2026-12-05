# AccuLedger — Day 8 release readiness report (controlled staging)

Prepared 2026-11-21. **Verdict: ready for CI and a controlled staging deployment once the blockers in
`docs/known-issues.md` §1 are cleared. Not ready for production.** No live payments, funding or investment were
enabled, and nothing here is a legal, tax or security certification.

## 1. Quality checks — exact commands and actual outcomes

The preparation environment had **no package-registry access and no `node_modules`**, so the project's own scripts
could not start. Every real command was attempted; substitutes were run where possible and are labelled as such.

| Check | Command | Outcome |
|---|---|---|
| Install | `pnpm install --frozen-lockfile --offline` | **Did not run** — pnpm could not bootstrap its pinned version offline (`ERROR Command failed … pnpm add pnpm@12.10.1`). |
| Lint | `pnpm lint` | **Did not run** (same). |
| Format | `pnpm format:check` | **Did not run** (same). |
| Type check | `pnpm typecheck` | **Did not run.** Substitute: `tsc` 6 against hand-written stubs for Prisma/Next/React → 125 errors, all of the "unknown/any from stubbed package" or "module not found" kind; zero in the Day 6–8 files apart from stub-`unknown` results. **Not a substitute for the real check.** |
| Prisma validate / migrate diff | `pnpm exec prisma validate` | **Did not run.** Substitute (`drift.py`): all 72 models / 927 scalar columns match the database built from migrations 0001–0008 (types, nullability, enums, arrays) and every relation has its back-relation — 0 problems. |
| Migrations | `scripts/test-sql.sh` (applies every migration in one transaction each) | **Ran:** 0001–0008 apply cleanly as a superuser owner and as a non-superuser owner. |
| SQL / database tests | `TEST_DATABASE_URL=… [TEST_OWNER_ROLE=acculedger_owner] scripts/test-sql.sh` | **Ran: 241/241 checks pass in both owner modes** (sync_ledger 81, payments_hsn_reminders 82, rag_assistant 27, audit_integrity 51). PostgreSQL 16 locally; pgvector replaced by a test-only shim. |
| Raw SQL in services | PREPARE of all 74 `$queryRaw/$executeRaw` statements as `acculedger_app` | **Ran: 74/74 compile** against the real schema. |
| Unit tests | `pnpm test` | **Did not run via vitest.** Substitute: the same 17 suites through `node:test` with a vitest-compatible shim and the same env as `vitest.config.mts` → **251 pass, 0 fail** (all suites, including extraction, storage, OCR and security which previously could not load). |
| Integration tests | `pnpm test` with `TEST_DATABASE_URL` | **Not run** (needs Prisma client). ~80 cases written across 6 files. |
| E2E | `pnpm test:e2e` | **Not run** (no app server). Only 2 smoke specs exist. |
| Build | `pnpm build` | **Not run.** |

Live providers: **not tested** — Razorpay (mock provider + signature unit tests only), S3 (local adapter), email (test
adapter), GSTIN (none/mock), LLM (fakes), pgvector (shim).

## 2. Acceptance scenarios

"Executed" = ran in this environment. "Written" = test exists but has not run here.

| # | Scenario | Evidence executed | Evidence written (not run) | Gaps |
|---|---|---|---|---|
| 1 | Registration, roles, org privacy | SQL: RLS isolation, role checks; unit: permission matrix (security 16) | `isolation.int`: Better Auth register/sign-in, persona not client-settable, cross-org reads/writes, admin/auditor/customer scope (22 cases) | UI flow not exercised |
| 2 | JPG/PNG/PDF → OCR → review → corrections → confirm | Unit: upload sniffing/size (storage, extraction 15), OCR stage (recognize 4) | `ocr-flow.int` (18): pipeline states, duplicates, review history, confirm validation, idempotent transaction | Side-by-side UI not rendered; real scans not run |
| 3 | Transaction IDs + four flows | — | `ocr-flow.int`: "supports all four relationships", TXN-YYYY id, idempotent | — |
| 4 | Seller → buyer pending → accept/dispute, consistent | SQL sync_ledger (81): share/accept/dispute/credit/cancel, idempotent accept, cross-org sweep | `sync-flow.int` (11) | — |
| 5 | Dashboards vs records | SQL: balanced journals, single posting per source | `sync-flow.int`: "dashboards and GST report come from posted data" | No UI reconciliation |
| 6 | GST/HSN, GSTIN mock state, reports | Unit: gst-engine 23, hsn 16; SQL: HSN import/search, GSTIN append-only | `payments-flow.int`: HSN constrained to candidates; GSTIN mock labelled | Rules not reviewed by a GST practitioner |
| 7 | Razorpay test payment + webhook; duplicate/invalid; cash/cheque/bounce; reminders | Unit: payments 20 (signatures, state machine), reminders 11; SQL: idempotent inbox, bounce once, reminder dedupe | `payments-flow.int` (9) with the mock provider | No call to Razorpay test mode |
| 8 | AI chatbot read-only tools; metrics/forecasts match data | Unit: rag-core 55, providers 12, analytics 15; SQL rag 27 | `assistant-flow.int` (14): exact figures, refusals, permission scoping, injection | No real model / pgvector |
| 9 | Anomaly rules, investigation, resolution history | Unit: rules 29; SQL: alert immutability, auditor scope, resolution CHECK, append-only events | `audit-day7.int` (6) | — |
| 10 | Graph permissions, passport consistency | Unit: graph bounds/aggregation; SQL: integrity status cross-org | `audit-day7.int`: graph bounded, passport + integrity | UI not rendered |
| 11 | Hash chain / Merkle / tamper detection | SQL: chain verify, edit and deletion detected, untracked invoice edit detected; unit: PostgreSQL-hashed fixture verified offline, Merkle proofs | `audit-day7.int`: batch seal + verify, exports | No external anchoring |
| 12 | Funding/investment simulated, flags off | SQL: listing visibility, idempotent commits, balanced journals, unbalanced rejected; unit: rating/KYB/listing rules, release guards | `audit-day7.int`: disabled by default | — |

## 3. Security review (Day 8)

Reviewed by reading the code and SQL, with fixes tested where possible. **This is not a penetration test.**

**Fixed in Day 8**

| Issue | Fix | Evidence |
|---|---|---|
| `.gitignore` pattern `.env*` also ignored `.env.example` (template would never be committed) | `!.env.example` exception | file |
| Server actions default to a 1 MB body, so uploads up to the advertised 15 MB would fail | `experimental.serverActions.bodySizeLimit = "16mb"` | needs build check (blocker 4) |
| No security headers | `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, partial CSP (`frame-ancestors 'none'` …), HSTS in production | config |
| CSV export allowed spreadsheet formula injection | `csvCell()` prefixes `= + - @ TAB CR` and quotes | unit test |
| Sign-in/sign-up relied on implicit defaults | explicit Better Auth rate limits (5/min sign-in, 10/h sign-up, 5/h reset) | per-instance only (blocker 5) |
| No upload rate limit (CPU-heavy OCR) | 60 uploads/user/hour, counted in the database | code |
| Internal SECURITY DEFINER helpers (`_lifecycle_audit`, `invoice_integrity_snapshot`, `audit_chain_link`) were executable by the app role | migration `0008`: revoked; trigger functions made definer | SQL tests: direct calls → 42501 |
| Auditor chain export included every audit payload, beyond the engagement's resource scopes | auditors get a links-only bundle (seq, prevHash, hash) | code + int test |
| Live keys could be configured in dev/test/preview; mock adapters in production | `releaseGuards()` at startup (live Razorpay refused outside a production deployment; mock payment/GSTIN/hash embeddings refused in production; funding/investment refused when `VERCEL_ENV=production`) | unit test (3) |
| Vercel Cron uses GET; job route only accepted POST | `GET = POST` (same timing-safe secret check) | code |
| Functional gap: owners had no way to grant/revoke auditor engagements (auditor features were reachable only by seeding the database) | `engagement.service.ts` + section on `/admin` (owner `audit_engagements:manage`; auditor persona must already be set by the operator) | **not tested** (service and UI written; DB triggers for engagements are tested) |

**Reviewed, no change needed:** queries are parameterised (only constant `SAVEPOINT` strings use `$executeRawUnsafe`);
no `dangerouslySetInnerHTML`; no `NEXT_PUBLIC_*` secrets; webhooks verify HMAC over the raw body with
`timingSafeEqual`, cap body size, dedupe by provider event id, and only the configured provider is accepted; cron
secret compared in constant time; uploads sniff magic bytes and cap size; S3 is private with SSE and 300 s presigned
URLs minted after authorization; the local file route requires an HMAC signature; ledger postings are idempotent per
(org, event, source) with a deferred balance check; audit logs, alert events, AI explanations and integrity batches
are append-only and hash-chained; logs record error names, not payloads; the assistant's tools are chosen from the
user's text only, each tool authorises itself, documents are quoted as untrusted text; API POST routes check Origin
(assistant) or signatures (webhooks, jobs); server actions rely on Next.js's built-in Origin check; admins have no
business-record access; auditors are read-only except recording investigation work with the `risk` scope.

**Needs specialist work:** penetration test (auth, IDOR across all routes, file handling), dependency audit and SAST in
CI, DAST against staging, review of SECURITY DEFINER functions and RLS by a database security reviewer, CSP hardening,
shared-store rate limiting, secrets management review, DPDP privacy review, payment gateway compliance review.

## 4. Feature status

| Feature | Status | Test evidence | Provider / credential dependency | Security / compliance caveat | Next action |
|---|---|---|---|---|---|
| Auth, orgs, roles, RLS | working | SQL RLS + unit permissions (executed); isolation.int (written) | none | rate limit per instance; reset email not wired | run CI; shared rate-limit store |
| Business profile, PAN/bank encryption | working | unit (executed); isolation.int (written) | `FIELD_ENCRYPTION_KEY` | key rotation tooling missing | secret manager + rotation plan |
| OCR upload → review → confirm | working (local) | unit (executed); ocr-flow.int (written) | Tesseract bundled; S3 in staging | in-request OCR limits | staging test with real scans; worker |
| Transactions + 4 relationships | working | ocr-flow.int (written) | none | — | run integration tests |
| Buyer/seller sync, disputes | working | SQL 81 checks (executed) | none | GSTIN match is format-level until a provider exists | — |
| Ledger + dashboards | working | SQL balanced/idempotent (executed) | none | indicative accounting | accountant review |
| GST engine + reports | partial (indicative) | unit 23 (executed) | none | needs GST practitioner review; no filing | professional review |
| HSN suggestions | working (sample master) | unit 16 + SQL (executed) | official HSN master; optional LLM | classification is the business's responsibility | import official master |
| GSTIN verification | mock | SQL + unit (executed) | GSP/API contract | never "verified" without provider | choose provider |
| Razorpay checkout + webhooks | working in mock; Razorpay test mode not exercised | unit signatures/state machine + SQL inbox (executed) | Razorpay test keys + webhook secret | live mode refused; refunds manual | staging test-mode run |
| Cash / cheque / bounce | working | SQL + unit (executed) | none | legal follow-up outside app | — |
| Reminders | working (test email) | unit + SQL dedupe (executed) | Resend (optional) | consent/opt-out respected; email deliverability untested | sandbox domain |
| RAG assistant | working with fakes; no real model/pgvector run | unit 67 + SQL 27 (executed); assistant.int (written) | Ollama/OpenAI-compatible server; pgvector | AI output advisory; per-org quotas | staging with a model server |
| Analytics + forecasts | working | unit 15 (executed) | none | statistical estimates only | — |
| Recommendations | working (rule-based) | unit (executed) | optional LLM | human decision required | — |
| Audit rules + investigation | working | unit 29 + SQL (executed); audit-day7.int (written) | none | not proof of fraud | render UI on staging |
| AI auditor | working with fakes | unit guardrails (executed) | local/OSS LLM (Claude adapter not added) | advisory only | decide on provider |
| Auditor dashboard + engagement grants | partial (UI not rendered; grant flow untested) | service + SQL scope (executed/written) | operator sets the AUDITOR persona | scope enforced in backend | staging UI check; auditor invite flow |
| Transaction graph | partial (simple SVG) | unit (executed) | none | ego graph only | graph library if needed |
| Transaction Passport | working | SQL integrity + int (written) | none | sections permission-gated | staging UI check |
| Hash chain + Merkle | working | SQL tamper tests + PostgreSQL-hashed fixture verified offline (executed) | none | no external timestamp | restore-drill verification |
| OpenTimestamps / blockchain anchoring | not started | — | OTS calendar / chain | never put contents on-chain | optional later |
| Supplier ratings | working (simulated) | unit (executed) | none | not a credit rating | — |
| Funding / investment | mock (simulation, off) | SQL + unit (executed) | licensed partners if ever real | RBI/SEBI/legal review mandatory | keep disabled |
| CI pipeline | not started (file written, never run) | — | GitHub Actions | — | push and run |
| Sentry / Inngest | not started | — | Sentry DSN, Inngest | PII scrubbing needed | implement |
| Deployment (Vercel, DB, S3) | documented, not deployed | — | Vercel, Mumbai Postgres, AWS | separate staging/prod | follow `docs/deployment.md` |

## 5. Release checklist (staging)

- [ ] CI green on a PR (install, prisma validate/generate, lint, format, typecheck, SQL suites ×2, unit+integration, build, e2e smoke)
- [ ] Branch protection on `main` with required `ci / checks`
- [ ] Staging Postgres (Mumbai, pgvector) with `acculedger_owner` / `acculedger_app` (NOBYPASSRLS); `prisma migrate deploy`
- [ ] Private S3 bucket + least-privilege IAM + restricted CORS; one upload/preview verified
- [ ] Vercel staging env vars set (test keys only; flags false); startup guards pass
- [ ] Razorpay test-mode webhook configured; capture, duplicate and bad-signature checks done
- [ ] Manual run of the 12 acceptance scenarios on staging, results recorded
- [ ] Backup/PITR enabled and one restore drill with `audit_chain_verify()` done
- [ ] Pentest / dependency audit scheduled; compliance reviews (`docs/compliance.md`) assigned

## Day 9 update: dark theme and research-driven features

What changed: dark teal UI (top navigation, dashboard hero, attention panel; `docs/ui-theme.md`), late-payment risk,
extraction evaluation harness and two parser fixes it found, seasonal-naive forecasting with MASE (migration `0009`),
HSN suggestion accuracy and label export, FinQA/TAT-QA runner (`docs/research-roadmap.md`). The tool limits of §1 still
apply: lint, real typecheck, vitest, integration, build and e2e have **not** run here.

| Check | Outcome |
|---|---|
| Unit suites (node:test shim, same env as vitest) | **285 pass, 0 fail** across 22 suites (254 before + 31 new: late-payment 10, extraction eval 9, QA eval 6, seasonal/MASE 4, HSN eval 2). Existing extraction (15) and analytics (15) suites unchanged and passing. |
| SQL suites, both owner modes, migrations 0001–0009 | **241/241 pass** in each mode; `forecast_evaluations.mase` and its CHECK present. |
| Schema drift (`drift.py`) | 72 models / 928 scalar columns, **0 problems**. |
| Raw SQL PREPARE | **82/82 compile** (74 before + new history and attention queries). |
| Late-payment history query | Executed on scratch data: reversed payments ignored, credit-note-only closure dated in IST, other orgs / purchases / drafts / >3-year invoices excluded. |
| Stub typecheck | 127 errors (125 before); the 2 extra are stub artifacts (Prisma `count()` typed `unknown`, async server component in stub JSX). Two real issues found and fixed. |
| Extraction harness | Synthetic clean: header F1 100%. Synthetic with OCR noise 0.25 (60 invoices): **90.1% → 94.3%** after the parser fixes; CI now fails below 0.93. Real scans and public datasets **not run** (not bundled). |
| Assistant QA runner | Exercised end-to-end against a local stub server only; **no real model was evaluated**. |
| UI | Components rendered (React 19, Tailwind 4) and screenshotted at 1500 px and 420 px; hero chart hydrated in Chrome with hover, tooltip clamping and 6/12-month toggle checked, no console errors. The Next.js app itself was not built. |

| Feature | Status | Test evidence | Provider dependency | Security caveat | Next action |
|---|---|---|---|---|---|
| Dark theme + top navigation | Working (render-checked) | screenshots, hydrated hero | none | none new | Build and click through every page in CI/staging |
| Late-payment risk | Working | 10 unit, query on scratch data | none (in-process) | Shows per-customer risk to `receivables:read` roles only; never stored | Validate on real history; optional extra reminder for HIGH |
| Extraction evaluation harness | Working | 9 unit, CI gate | none | `data/eval/` git-ignored for real invoices | Label 50–100 real GST invoices; run DocILE |
| Seasonal naive + MASE | Working | 4 unit, migration 0009 | none | none | — |
| HSN accuracy + label CSV | Working | 2 unit | none | CSV is the org's own product text; `products:read` only, formula-safe cells | — |
| FinQA/TAT-QA runner | Partial (stub-tested) | 6 unit, stub end-to-end | local model | Context fenced as data | Run against the configured Ollama model |

## Day 9 update 2: automation (batches 1 and 2)

What changed (`docs/automation.md`): more daily jobs (tamper seal, assistant refresh, GSTIN checks for new parties,
weekly forecasts, shared-invoice rule); auto-confirm rules for uploaded bills; bank statement CSV import with payment
suggestions; bills by email (SendGrid, Mailgun, Postmark, test); HSN reuse; GST return drafts (GSTR-1 tables, GSTR-3B
headline figures, JSON download); shared-invoice auto-accept for trusted suppliers; WhatsApp reminders (opt-in, Meta
Cloud API adapter); Account Aggregator and GSP interfaces with labelled mocks. Migrations `0011`–`0013`. Every rule is
off by default. Lint, real typecheck, vitest, integration, build and e2e have still **not** run here.

| Check | Outcome |
|---|---|
| Unit suites (node:test shim) | **333 pass, 0 fail** (291 before + 42 new: auto-confirm 8, bank statement 11, inbound email 7, GST drafts 5, GSP 2, WhatsApp 3, shared accept 2, HSN reuse 2, env guards 2). |
| SQL suites, both owner modes, migrations 0001–0013 | **294/294 pass** in each mode (32 new: settings isolation, inbox lookup only by the system user, statement lines final once decided, column grants, opt-in source required, WhatsApp log stores last 4 digits only). |
| Schema drift | 78 models / 986 scalar columns, **0 problems**. |
| Raw SQL PREPARE | **86/86 compile**. |
| Stub typecheck | New errors are stub artifacts only (Prisma results typed `{}`/`unknown` offline). |
| Demo CSV | The seed's sample statement parsed and matched (2 of 3 rows suggested, bank charges left unmatched). |
| Live providers | **Not tested**: inbound email, WhatsApp Cloud API, GSTIN, AA, GSP. Only sample payloads, a stubbed fetch and mocks ran. |

## Day 9 update 3: connected bank, passbook check, full HSN directory

Migration `0014` (bank connections, de-duplication by bank transaction id, automatic match status). Account Aggregator
connection with a Setu adapter and a mock; automatic passbook reconciliation; direct .xlsx import of the official HSN
directory; binary-search type-ahead.

| Check | Outcome |
|---|---|
| Unit suites | **357 pass, 0 fail** (+24: reconciliation 6, AA adapters 5, xlsx 3, HSN xlsx 2, type-ahead 7, env 1). The type-ahead test also compares binary search with a linear scan for every code prefix. |
| SQL suites, both owner modes, migrations 0001–0014 | **304/304 pass** in each mode (+10: no full account numbers, consent reference fixed, one row per bank transaction, one bank line per payment, automatic matches undoable only by removing the link). |
| Schema drift / PREPARE | 79 models, **0 problems** / **87/87 compile**. |
| Setu AA | Request paths, headers and bodies checked against a stubbed HTTP server only. **Not run against Setu**; no token refresh. |
| HSN directory | Not bundled; the official file must be downloaded from the GST portal. Reader tested on generated .xlsx files laid out like it; **the real download was not available here** to test against. |

