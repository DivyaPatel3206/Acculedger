# AccuLedger architecture (foundation)

**Shape.** One Next.js App Router app with a modular service layer. No microservices until a measured need appears.

| Layer     | Location                       | Rule                                                                       |
| --------- | ------------------------------ | -------------------------------------------------------------------------- |
| UI        | `src/app`, `src/components`    | No business logic. Calls Server Actions / Route Handlers.                  |
| Transport | Route Handlers, Server Actions | Validate input with Zod, resolve the session, delegate to a service.       |
| Services  | `src/server/services`          | All business rules. Every function takes an explicit organization context. |
| Data      | Prisma + PostgreSQL            | Source of truth for orgs, invoices, payments, audit, permissions.          |

**Decisions**

- Money is integer paise; tax uses basis points with half-up rounding (`money.ts`, tested).
- Original invoices and generated documents go to private S3; the DB holds metadata and object keys only.
- Language models (a locally hosted / open-source server: Ollama or an OpenAI-compatible endpoint) and payment providers are called server-side only. Model names come from `RAG_GENERATION_MODEL` / `RAG_EMBEDDING_MODEL`; nothing is hard-coded. No Anthropic API or SDK is used (Day 6).
- Payments go through a `PaymentProvider` adapter (Razorpay test mode first, Cashfree later). Only verified webhooks set payment status, never browser redirects.
- Tenancy: every query is scoped by `orgId` in the service layer, backed by PostgreSQL RLS (see `docs/rls-design.md`).
- Platform personas (Industry, Supplier, Retailer, Customer, Auditor, Admin) are separate from org membership roles (Owner, Accountant, Staff).
- AI may explain and suggest. It cannot change records, file taxes, approve disputes, move money or make investment decisions without authorized human confirmation.
- Mock adapters are labelled as mocks in UI and code. Mock GSTIN/KYC results are never shown as verified.
- Feature flags (default off): `FEATURE_FUNDING_ENABLED`, `FEATURE_INVESTMENT_ENABLED`, `FEATURE_EXTERNAL_INTEGRITY_ANCHORING`. Read at build time for statically rendered pages, so changing them needs a redeploy.
- `AuditEvent` is insert-only by convention; DB-level enforcement (revoked UPDATE/DELETE or trigger) is a later migration.
