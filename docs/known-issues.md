# Known issues and production blockers (Day 8)

## Blockers before staging sign-off

1. **The standard toolchain has not run on this code.** `pnpm install`, `pnpm lint`, `pnpm format:check`,
   `pnpm typecheck`, `prisma validate`/`generate`, `pnpm test` (integration suites), `pnpm build` and Playwright could
   not run in the preparation environment (no package registry access). Substitutes that *did* run are listed in
   `docs/release-report.md`. **First action: run CI** (`.github/workflows/ci.yml`) and fix whatever it reports.
2. **Integration tests never executed** (`src/server/__tests__/*.int.test.ts`, 80 cases across OCR, sync, payments,
   isolation, assistant, audit). They need a Prisma client and a database.
3. **No end-to-end UI coverage.** `e2e/shell.spec.ts` has 2 smoke tests; the 12 acceptance scenarios need Playwright
   specs (or a scripted manual run on staging) before sign-off. None of the Day 6–7 screens have been rendered.
4. **`next.config.ts` server-action body limit** (`experimental.serverActions.bodySizeLimit = "16mb"`) was added so
   15 MB uploads are accepted; confirm the key is honoured by Next 16 in `pnpm build` and with a real 10 MB PDF.

## Blockers before production

5. ~~**Rate limiting is per instance.**~~ Fixed (Dec 2026, migration `0018_shared_rate_limits`): Better Auth's limits
   and the GSTIN-lookup and buyer-answer limits are counted in Postgres through `customStorage.consume` (0019) and `rate_limit_hit`.
   Still to check on a live deployment: that the sixth wrong password in a minute is refused (docs/free-hosting.md).
6. **OCR runs inside the request (partly fixed).** Bills uploaded in the app are now read on the person's device and
   sent with their text; the server reads only what the device could not, limited by `OCR_SERVER_MODE`
   (docs/free-hosting.md). Bills arriving by email are still read on the server, and rule scans and knowledge-base
   reindexing still run in requests: a queue/worker is still the long-term fix.
7. **No error monitoring** (Sentry not implemented) and no structured log pipeline.
8. **Real providers not integrated or not tested live:** Razorpay tested with the in-repo mock provider and unit-level
   signature tests only (no call to Razorpay test mode was made); S3 tested only via the local adapter; email via the
   test adapter; GSTIN has no real provider; no LLM server was called (fakes only); real pgvector was not used locally
   (a test-only shim with identical cosine maths, no ANN index).
9. **Password reset email is not wired** (reset requests are logged without the token).
10. **Content-Security-Policy is partial** (frame-ancestors/base-uri/form-action/object-src only). A nonce-based
    `script-src` needs testing with Next.js.
11. **Security review is not a penetration test.** Independent pentest, dependency audit (`pnpm audit`), SAST/DAST and
    secret scanning are required (see `docs/release-report.md` §3).
12. **Compliance reviews outstanding**: GST practitioner review of tax rules, DPDP privacy programme, payment gateway
    onboarding, and legal review before any funding/investment activation (`docs/compliance.md`).

## Functional limitations (documented, not blockers for staging)

- GST figures and reports are indicative; no return filing or e-invoicing. Day 9 return drafts use AccuLedger's own JSON layout, not the GSTN offline-tool schema.
- Refunds and chargebacks go to manual review; Cashfree is a boundary only.
- Assistant intent detection is rule-based English; answers that rephrase figures fall back to the extractive summary.
- Forecasts need ≥ 6 complete months; no seasonal model.
- Audit scans are bounded (3,000 invoices / 400 days) and run in-request; statistical rules need history.
- Transaction graph is a simple SVG (no graph library installed); bounded to 40 counterparties.
- External integrity anchoring (OpenTimestamps/blockchain) is **not implemented**; `anchorStatus` is always
  `NOT_ANCHORED`.
- Supplier rating "on-time" uses the last settling payment date; ratings are not credit ratings.
- Funding/investment are simulations only and disabled by default (refused at startup in a production deployment).
- Auditors receive a links-only chain export (no audit payloads) because payloads span resources outside their scope.
- Auditor accounts need the operator to set the AUDITOR persona in the database; there is no invite flow. Engagement grant/revoke on `/admin` (Day 8) is untested.
- `FIELD_ENCRYPTION_KEY` rotation requires re-encrypting PAN/bank fields (no tooling yet).
- Day 9: the new UI was render-checked component by component, not through a running Next.js build; pages other than the dashboard were restyled by token replacement and need a visual pass.
- Day 9: late-payment risk treats an invoice closed only by credit notes as settled on its last update date, and unrecorded payments make customers look late. It needs 30 settled invoices (5 late, 5 on time) before a model is fitted; until then it shows each customer's smoothed history.
- Day 9: the DocILE field map in `extraction/eval.ts` follows the published field list and must be checked against the downloaded release; SROIE/DocILE/FinQA/TAT-QA are research datasets (licences not reviewed).
- Day 9: the synthetic GST benchmark is easier than real scans; its CI floor catches regressions, it is not an accuracy claim.
- Day 9 notifications: no remove-member action exists, so "left the team" is not announced; alerts are in-app only (WhatsApp exists for payment reminders only); GST due-date alerts assume monthly filers (not QRMP).
- Day 9 automation (see `docs/automation.md`): live email-inbound, WhatsApp, Account Aggregator, GSTIN and GSP providers were **not tested**; only sample payloads, stubbed HTTP and labelled mocks ran. There is no live AA or GSP adapter. Bank matches are not reopened when a payment is reversed. Shared auto-accept has no purchase-order matching. The inbound webhook, bank import, auto-confirm hook, GST draft page and seed additions have not run against a real Next.js/Prisma build.
- Day 9 bank connection: the Setu adapter follows Setu's published endpoints but has not run against Setu (no account); access-token refresh is not implemented; consent revocation must be done in the AA app. The HSN .xlsx reader was tested on generated files, not on the real GST portal download (sheet and column names are matched loosely; check the import counts the first time).



## Phase 3 (Dec 2026)

- **Real SMS not tested.** `SMS_PROVIDER=msg91` follows MSG91's Flow API; it needs a DLT-registered template and was
  not run against MSG91. `log` is development-only and is flagged by the environment check in production.
- **Better Auth phone plugin not run here.** It is configured from Better Auth's documentation (plugin options, the
  `phoneNumber` and `phoneNumberVerified` user fields in migration 0015). Run the sign-in once against a real database
  before relying on it.
- **Phone-only accounts have no email.** They carry `<digits>@phone.acculedger.invalid`; email delivery refuses it. Such
  a person cannot yet be added to another business by email (Settings → Add someone looks people up by email).
- **Limits fail closed.** GSTIN look-ups before a business exists (10 an hour per person) and buyer answers (20 an hour
  per address) are now shared across servers (0018). If the database is unreachable they refuse, which is safe.
- **Translations are partial and unreviewed.** Only menus, sign-in, set-up, Home and the buyer page are translated; the
  Hindi and Gujarati are AI first drafts that must be reviewed by a trade speaker and checked with shop owners.
- **Bill links are shown once.** Only the token's hash is stored, so a seller cannot see an old link again; they make a
  new one (old ones keep working until they expire or are turned off).
- **"All clear" does not mean "filed".** AccuLedger does not know whether a return was filed, so the moment says only
  that the bank entries match and no bill needs a GST check.
- **Testing with shop owners has not happened.** docs/testing-with-shop-owners.md is the kit.
