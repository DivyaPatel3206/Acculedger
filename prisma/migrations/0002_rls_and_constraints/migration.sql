-- Row-Level Security, integrity constraints and append-only triggers.
-- Runtime role: acculedger_app (NOBYPASSRLS). Create it with LOGIN in your environment; here we only ensure it exists.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'acculedger_app') THEN
    CREATE ROLE acculedger_app NOLOGIN NOBYPASSRLS;
  END IF;
END $$;

-- Session context helpers. The app sets these with set_config(..., true) inside each transaction.
CREATE FUNCTION app_org_id() RETURNS uuid LANGUAGE sql STABLE AS
  $$ SELECT nullif(current_setting('app.org_id', true), '')::uuid $$;
CREATE FUNCTION app_user_id() RETURNS uuid LANGUAGE sql STABLE AS
  $$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;
-- 'member' = may write; 'auditor' = read-only (auditor engagements).
CREATE FUNCTION app_can_write() RETURNS boolean LANGUAGE sql STABLE AS
  $$ SELECT coalesce(current_setting('app.access_mode', true), '') = 'member' $$;

-- Generic tenant policies for every table that carries "orgId".
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'business_profiles','business_bank_accounts','customers','suppliers','products','invoices','invoice_items',
    'transactions','transaction_parties','transaction_disputes','ledger_accounts','ledger_entries','expenses',
    'payments','payment_events','cheques','payment_reminders','documents','ocr_jobs','ocr_results',
    'document_field_reviews','gstin_verifications','hsn_suggestions','insights','risk_alerts','integrity_batches',
    'supplier_ratings','funding_requests','investment_opportunities','investments','simulated_ledger_entries']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_select ON %I FOR SELECT USING ("orgId" = app_org_id())', t);
    EXECUTE format('CREATE POLICY tenant_insert ON %I FOR INSERT WITH CHECK ("orgId" = app_org_id() AND app_can_write())', t);
    EXECUTE format('CREATE POLICY tenant_update ON %I FOR UPDATE USING ("orgId" = app_org_id() AND app_can_write()) WITH CHECK ("orgId" = app_org_id() AND app_can_write())', t);
    EXECUTE format('CREATE POLICY tenant_delete ON %I FOR DELETE USING ("orgId" = app_org_id() AND app_can_write())', t);
  END LOOP;
END $$;

-- organizations: visible if active org, creator, or the user has a membership.
ALTER TABLE organizations ENABLE ROW LEVEL SECURITY; ALTER TABLE organizations FORCE ROW LEVEL SECURITY;
CREATE POLICY org_select ON organizations FOR SELECT USING (
  id = app_org_id() OR "createdBy" = app_user_id()
  OR EXISTS (SELECT 1 FROM memberships m WHERE m."orgId" = organizations.id AND m."userId" = app_user_id()));
CREATE POLICY org_insert ON organizations FOR INSERT WITH CHECK ("createdBy" = app_user_id());
CREATE POLICY org_update ON organizations FOR UPDATE USING (id = app_org_id() AND app_can_write()) WITH CHECK (id = app_org_id() AND app_can_write());

-- memberships: a user may always read their own memberships (needed to pick an organization).
ALTER TABLE memberships ENABLE ROW LEVEL SECURITY; ALTER TABLE memberships FORCE ROW LEVEL SECURITY;
CREATE POLICY m_select ON memberships FOR SELECT USING ("orgId" = app_org_id() OR "userId" = app_user_id());
CREATE POLICY m_insert ON memberships FOR INSERT WITH CHECK ("orgId" = app_org_id() AND app_can_write());
CREATE POLICY m_update ON memberships FOR UPDATE USING ("orgId" = app_org_id() AND app_can_write()) WITH CHECK ("orgId" = app_org_id() AND app_can_write());
CREATE POLICY m_delete ON memberships FOR DELETE USING ("orgId" = app_org_id() AND app_can_write());

-- audit_engagements: auditors may read their own engagements; the org manages them.
ALTER TABLE audit_engagements ENABLE ROW LEVEL SECURITY; ALTER TABLE audit_engagements FORCE ROW LEVEL SECURITY;
CREATE POLICY ae_select ON audit_engagements FOR SELECT USING ("orgId" = app_org_id() OR "auditorUserId" = app_user_id());
CREATE POLICY ae_insert ON audit_engagements FOR INSERT WITH CHECK ("orgId" = app_org_id() AND app_can_write());
CREATE POLICY ae_update ON audit_engagements FOR UPDATE USING ("orgId" = app_org_id() AND app_can_write()) WITH CHECK ("orgId" = app_org_id() AND app_can_write());

-- audit_logs: read within the org, insert-only (platform events have NULL orgId). No update/delete policy exists.
ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY; ALTER TABLE audit_logs FORCE ROW LEVEL SECURITY;
CREATE POLICY al_select ON audit_logs FOR SELECT USING ("orgId" = app_org_id());
CREATE POLICY al_insert ON audit_logs FOR INSERT WITH CHECK ("orgId" IS NULL OR "orgId" = app_org_id());

-- Consumer (Customer persona) self-access across organizations: strictly their own rows, read-only.
CREATE POLICY customer_self_select ON invoices FOR SELECT USING ("customerUserId" = app_user_id());
CREATE POLICY customer_self_select ON invoice_items FOR SELECT USING (EXISTS (SELECT 1 FROM invoices i WHERE i.id = invoice_items."invoiceId"));
CREATE POLICY customer_self_select ON payments FOR SELECT USING ("payerUserId" = app_user_id());
CREATE POLICY customer_self_select ON transaction_parties FOR SELECT USING ("partyUserId" = app_user_id() AND role = 'BUYER');
CREATE POLICY customer_self_select ON transactions FOR SELECT USING (EXISTS (SELECT 1 FROM transaction_parties tp WHERE tp."transactionId" = transactions.id));

-- Append-only: audit_logs and payment_events cannot be updated, deleted or truncated.
CREATE FUNCTION forbid_mutation() RETURNS trigger LANGUAGE plpgsql AS
  $$ BEGIN RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = '42501'; END $$;
CREATE TRIGGER audit_logs_append_only BEFORE UPDATE OR DELETE ON audit_logs FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER audit_logs_no_truncate BEFORE TRUNCATE ON audit_logs FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER payment_events_append_only BEFORE UPDATE OR DELETE ON payment_events FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- Data-integrity CHECK constraints.
ALTER TABLE ledger_entries ADD CONSTRAINT ledger_entries_one_sided CHECK ("debitPaise" >= 0 AND "creditPaise" >= 0 AND (("debitPaise" = 0) <> ("creditPaise" = 0)));
ALTER TABLE invoices ADD CONSTRAINT invoices_amounts_valid CHECK ("subtotalPaise" >= 0 AND "taxPaise" >= 0 AND "totalPaise" = "subtotalPaise" + "taxPaise" AND "paidPaise" >= 0 AND "paidPaise" <= "totalPaise");
ALTER TABLE invoice_items ADD CONSTRAINT invoice_items_amounts_valid CHECK (quantity > 0 AND "unitPricePaise" >= 0 AND "taxPaise" >= 0 AND "totalPaise" = "taxablePaise" + "taxPaise");
ALTER TABLE payments ADD CONSTRAINT payments_amount_positive CHECK ("amountPaise" > 0);
ALTER TABLE supplier_ratings ADD CONSTRAINT supplier_ratings_score_range CHECK (score BETWEEN 1 AND 5);
ALTER TABLE business_profiles ADD CONSTRAINT business_profiles_gstin_format CHECK (gstin IS NULL OR gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$');
-- A mock/format-only check can never be stored as PROVIDER_VERIFIED.
ALTER TABLE business_profiles ADD CONSTRAINT business_profiles_verified_requires_real_provider CHECK (
  "verificationState" <> 'PROVIDER_VERIFIED' OR ("verificationProvider" IS NOT NULL AND "verificationIsMock" = false AND "verifiedAt" IS NOT NULL));
-- Prototype tables are always simulated.
ALTER TABLE supplier_ratings ADD CONSTRAINT supplier_ratings_simulated CHECK ("isSimulated");
ALTER TABLE funding_requests ADD CONSTRAINT funding_requests_simulated CHECK ("isSimulated");
ALTER TABLE investment_opportunities ADD CONSTRAINT investment_opportunities_simulated CHECK ("isSimulated");
ALTER TABLE investments ADD CONSTRAINT investments_simulated CHECK ("isSimulated");
ALTER TABLE simulated_ledger_entries ADD CONSTRAINT simulated_ledger_nonneg CHECK ("debitPaise" >= 0 AND "creditPaise" >= 0);

-- Least-privilege grants for the runtime role.
GRANT USAGE ON SCHEMA public TO acculedger_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO acculedger_app;
REVOKE UPDATE, DELETE, TRUNCATE ON audit_logs, payment_events FROM acculedger_app;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON hsn_codes FROM acculedger_app;
GRANT SELECT ON hsn_codes TO acculedger_app;
