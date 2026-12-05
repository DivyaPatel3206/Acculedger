-- Day 9: bank account connected through an Account Aggregator, and automatic passbook reconciliation.

-- One row per consent a business gives through an Account Aggregator. Nothing secret is stored here: the consent id
-- is a reference the AA issued; account numbers are kept only in masked form ("XXXXXX4373").
CREATE TABLE bank_connections (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "orgId"            UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  provider           TEXT NOT NULL,                       -- setu | mock
  status             TEXT NOT NULL DEFAULT 'PENDING',
  "consentId"        TEXT NOT NULL,
  "maskedAccount"    TEXT,
  "fipId"            TEXT,
  "accountLabel"     TEXT,
  "syncedThrough"    TIMESTAMPTZ(6),                      -- end of the last data range fetched
  "pendingSessionId" TEXT,                                -- a data session asked for and not yet fetched
  "lastSyncAt"       TIMESTAMPTZ(6),
  "lastError"        TEXT,
  "createdBy"        UUID NOT NULL,
  "createdAt"        TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updatedAt"        TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  UNIQUE ("orgId", provider, "consentId"),
  CONSTRAINT bank_connections_status CHECK (status IN ('PENDING', 'ACTIVE', 'PAUSED', 'REVOKED', 'EXPIRED', 'REJECTED', 'FAILED')),
  CONSTRAINT bank_connections_masked CHECK ("maskedAccount" IS NULL OR "maskedAccount" !~ '[0-9]{5,}')
);
ALTER TABLE bank_connections ENABLE ROW LEVEL SECURITY; ALTER TABLE bank_connections FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_select ON bank_connections FOR SELECT USING ("orgId" = app_org_id());
CREATE POLICY tenant_insert ON bank_connections FOR INSERT WITH CHECK ("orgId" = app_org_id() AND app_can_write());
CREATE POLICY tenant_update ON bank_connections FOR UPDATE USING ("orgId" = app_org_id() AND app_can_write()) WITH CHECK ("orgId" = app_org_id() AND app_can_write());
GRANT SELECT, INSERT ON bank_connections TO acculedger_app;
GRANT UPDATE (status, "maskedAccount", "fipId", "accountLabel", "syncedThrough", "pendingSessionId", "lastSyncAt", "lastError", "updatedAt") ON bank_connections TO acculedger_app;

-- Statement rows fetched from a connection carry the bank's own transaction id, so a re-fetch never duplicates them.
ALTER TABLE bank_statement_imports ADD COLUMN "connectionId" UUID REFERENCES bank_connections(id) ON DELETE SET NULL;
ALTER TABLE bank_statement_lines
  ADD COLUMN "connectionId" UUID REFERENCES bank_connections(id) ON DELETE SET NULL,
  ADD COLUMN "externalId" TEXT;
CREATE UNIQUE INDEX bank_statement_lines_external ON bank_statement_lines ("orgId", "connectionId", "externalId") WHERE "externalId" IS NOT NULL;

-- RECONCILED = matched automatically to a payment already in the books (no money record is created or changed).
ALTER TABLE bank_statement_lines DROP CONSTRAINT bsl_status, DROP CONSTRAINT bsl_matched;
ALTER TABLE bank_statement_lines
  ADD CONSTRAINT bsl_status CHECK (status IN ('UNMATCHED', 'SUGGESTED', 'MATCHED', 'RECONCILED', 'IGNORED')),
  ADD CONSTRAINT bsl_matched CHECK (status NOT IN ('MATCHED', 'RECONCILED') OR ("paymentId" IS NOT NULL AND "decidedBy" IS NOT NULL));
-- A payment is linked to at most one bank line.
CREATE UNIQUE INDEX bank_statement_lines_payment ON bank_statement_lines ("paymentId") WHERE "paymentId" IS NOT NULL AND status IN ('MATCHED', 'RECONCILED');

-- MATCHED (a person recorded the payment) and IGNORED stay final. An automatic RECONCILED link may be undone by a
-- person (back to UNMATCHED with the link removed), and nothing else.
CREATE OR REPLACE FUNCTION bank_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status IN ('MATCHED', 'IGNORED') THEN RAISE EXCEPTION 'a decided statement line cannot be changed' USING ERRCODE = '23514'; END IF;
  IF OLD.status = 'RECONCILED' AND NOT (NEW.status = 'UNMATCHED' AND NEW."paymentId" IS NULL) THEN
    RAISE EXCEPTION 'an automatic match can only be undone' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
