-- Day 9 automation, batch 1: auto-confirm rules for uploaded bills, bills by email, bank statement import + matching.

-- ───────────── Per-business automation settings ─────────────
-- RLS enabled but NOT forced (like reminder_settings): the app role is bound by the tenant policies, while the owning
-- SECURITY DEFINER function inbox_lookup() can resolve an inbound email address without a tenant context.
CREATE TABLE automation_settings (
  "orgId"                     UUID PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  "autoConfirmEnabled"        BOOLEAN NOT NULL DEFAULT false,
  "autoConfirmMaxPaise"       BIGINT NOT NULL DEFAULT 10000000,          -- ₹1,00,000
  "autoConfirmMinConfidence"  NUMERIC(4,3) NOT NULL DEFAULT 0.850,
  "inboxEnabled"              BOOLEAN NOT NULL DEFAULT false,
  "inboxToken"                TEXT UNIQUE,                              -- random, part of the inbox address
  "inboxUserId"               UUID REFERENCES users(id) ON DELETE SET NULL, -- whose upload permission emailed bills use
  "updatedBy"                 UUID NOT NULL,
  "updatedAt"                 TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT automation_cap CHECK ("autoConfirmMaxPaise" >= 0 AND "autoConfirmMaxPaise" <= 100000000000),
  CONSTRAINT automation_conf CHECK ("autoConfirmMinConfidence" BETWEEN 0.5 AND 1),
  CONSTRAINT automation_token CHECK ("inboxToken" IS NULL OR "inboxToken" ~ '^[a-z0-9]{20,40}$'),
  CONSTRAINT automation_inbox_ready CHECK (NOT "inboxEnabled" OR ("inboxToken" IS NOT NULL AND "inboxUserId" IS NOT NULL))
);
ALTER TABLE automation_settings ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_select ON automation_settings FOR SELECT USING ("orgId" = app_org_id());
CREATE POLICY tenant_insert ON automation_settings FOR INSERT WITH CHECK ("orgId" = app_org_id() AND app_can_write());
CREATE POLICY tenant_update ON automation_settings FOR UPDATE USING ("orgId" = app_org_id() AND app_can_write()) WITH CHECK ("orgId" = app_org_id() AND app_can_write());
GRANT SELECT, INSERT, UPDATE ON automation_settings TO acculedger_app;

-- Inbound email: token → (org, user) for an ENABLED inbox whose user is still a member. Callable only by the system
-- user (the webhook route authenticates the provider first). Nothing else about the organization is returned.
CREATE FUNCTION inbox_lookup(p_token TEXT) RETURNS TABLE ("orgId" UUID, "userId" UUID)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF app_user_id() IS DISTINCT FROM app_system_user() THEN RAISE EXCEPTION 'inbox_lookup: system only' USING ERRCODE = '42501'; END IF;
  IF p_token IS NULL OR p_token !~ '^[a-z0-9]{20,40}$' THEN RETURN; END IF;
  PERFORM _set_ctx(NULL, 'none');
  RETURN QUERY
    SELECT s."orgId", s."inboxUserId" FROM automation_settings s
     WHERE s."inboxToken" = p_token AND s."inboxEnabled" AND s."inboxUserId" IS NOT NULL;
END $$;
REVOKE ALL ON FUNCTION inbox_lookup(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION inbox_lookup(TEXT) TO acculedger_app;

-- ───────────── Bank statements ─────────────
CREATE TABLE bank_statement_imports (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "orgId"       UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  "fileName"    TEXT NOT NULL,
  sha256        TEXT NOT NULL,
  "accountLabel" TEXT,
  "source"      TEXT NOT NULL DEFAULT 'CSV',  -- CSV | ACCOUNT_AGGREGATOR_MOCK | …
  "lineCount"   INTEGER NOT NULL,
  "importedBy"  UUID NOT NULL,
  "importedAt"  TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  UNIQUE ("orgId", sha256)
);
CREATE TABLE bank_statement_lines (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "orgId"            UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  "importId"         UUID NOT NULL REFERENCES bank_statement_imports(id) ON DELETE CASCADE,
  "lineNo"           INTEGER NOT NULL,
  "txnDate"          DATE NOT NULL,
  description        TEXT NOT NULL,
  reference          TEXT,
  "amountPaise"      BIGINT NOT NULL,           -- + money in, − money out
  "balancePaise"     BIGINT,
  status             TEXT NOT NULL DEFAULT 'UNMATCHED',
  "suggestedInvoiceId" UUID REFERENCES invoices(id) ON DELETE SET NULL,
  "matchScore"       NUMERIC(4,3),
  "matchReason"      TEXT,
  "paymentId"        UUID REFERENCES payments(id) ON DELETE SET NULL,
  "decidedBy"        UUID,
  "decidedAt"        TIMESTAMPTZ(6),
  UNIQUE ("importId", "lineNo"),
  CONSTRAINT bsl_status CHECK (status IN ('UNMATCHED', 'SUGGESTED', 'MATCHED', 'IGNORED')),
  CONSTRAINT bsl_amount CHECK ("amountPaise" <> 0),
  CONSTRAINT bsl_matched CHECK (status <> 'MATCHED' OR ("paymentId" IS NOT NULL AND "decidedBy" IS NOT NULL))
);
CREATE INDEX bank_statement_lines_open ON bank_statement_lines ("orgId", status, "txnDate");
ALTER TABLE bank_statement_imports ENABLE ROW LEVEL SECURITY; ALTER TABLE bank_statement_imports FORCE ROW LEVEL SECURITY;
ALTER TABLE bank_statement_lines ENABLE ROW LEVEL SECURITY; ALTER TABLE bank_statement_lines FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_select ON bank_statement_imports FOR SELECT USING ("orgId" = app_org_id());
CREATE POLICY tenant_insert ON bank_statement_imports FOR INSERT WITH CHECK ("orgId" = app_org_id() AND app_can_write());
CREATE POLICY tenant_select ON bank_statement_lines FOR SELECT USING ("orgId" = app_org_id());
CREATE POLICY tenant_insert ON bank_statement_lines FOR INSERT WITH CHECK ("orgId" = app_org_id() AND app_can_write());
CREATE POLICY tenant_update ON bank_statement_lines FOR UPDATE USING ("orgId" = app_org_id() AND app_can_write()) WITH CHECK ("orgId" = app_org_id() AND app_can_write());
GRANT SELECT, INSERT ON bank_statement_imports TO acculedger_app;
GRANT SELECT, INSERT ON bank_statement_lines TO acculedger_app;
GRANT UPDATE (status, "suggestedInvoiceId", "matchScore", "matchReason", "paymentId", "decidedBy", "decidedAt") ON bank_statement_lines TO acculedger_app;
-- Imported statement rows are evidence: a decided line cannot be reopened or re-pointed.
CREATE FUNCTION bank_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status IN ('MATCHED', 'IGNORED') THEN RAISE EXCEPTION 'a decided statement line cannot be changed' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER bank_statement_lines_guard BEFORE UPDATE ON bank_statement_lines FOR EACH ROW EXECUTE FUNCTION bank_line_guard();
