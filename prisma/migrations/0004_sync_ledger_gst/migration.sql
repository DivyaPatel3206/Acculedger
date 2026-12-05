-- Day 4: buyer/seller synchronization, discrepancy cases, notifications, double-entry journals, GST metadata.
--
-- Trust model (unchanged from 0002): RLS trusts app.user_id / app.org_id / app.access_mode set by withTenant().
-- Cross-organization effects (seller confirms -> buyer gets a pending entry; buyer accepts -> seller's
-- transaction is confirmed) happen ONLY inside the SECURITY DEFINER functions below. Each function checks the
-- caller's own context and membership role first, then switches app.org_id to the counterparty for the specific
-- rows it must write, and restores the caller's context before returning. They work under FORCE ROW LEVEL
-- SECURITY with a non-superuser owner (tested), so they never rely on BYPASSRLS.
--
-- NOTE: new values added to existing enums (ALTER TYPE ... ADD VALUE) are referenced only inside plpgsql bodies,
-- which are resolved at first call, because a new enum value cannot be used in the transaction that adds it.

ALTER TYPE "TransactionStatus" ADD VALUE IF NOT EXISTS 'CANCELLED';
ALTER TYPE "PaymentStatus" ADD VALUE IF NOT EXISTS 'REVERSED';

CREATE TYPE "SharedStatus" AS ENUM ('PENDING_BUYER', 'ACCEPTED', 'DISPUTED', 'CANCELLED');
CREATE TYPE "DiscrepancyCategory" AS ENUM ('TOTAL_MISMATCH', 'QUANTITY_MISMATCH', 'TAX_MISMATCH', 'INVOICE_NUMBER_MISMATCH', 'WRONG_BUYER', 'WRONG_SELLER', 'LINE_ITEM_MISMATCH', 'OTHER');
CREATE TYPE "CaseStatus" AS ENUM ('OPEN', 'AWAITING_BUYER', 'RESOLVED', 'WITHDRAWN');
CREATE TYPE "CaseOutcome" AS ENUM ('ORIGINAL_UPHELD', 'CREDIT_NOTE', 'INVOICE_CANCELLED');
CREATE TYPE "JournalEvent" AS ENUM ('SALES_INVOICE_ISSUED', 'PURCHASE_INVOICE_RECORDED', 'PAYMENT_RECEIVED', 'PAYMENT_MADE', 'CREDIT_NOTE_ISSUED', 'CREDIT_NOTE_RECEIVED', 'REVERSAL');

-- ───────────── Business directory (GSTIN -> org), maintained by trigger, never readable by the app role ─────────────
CREATE TABLE business_directory (
  gstin               TEXT PRIMARY KEY,
  "orgId"             UUID NOT NULL UNIQUE REFERENCES organizations(id) ON DELETE CASCADE,
  "legalName"         TEXT NOT NULL,
  "orgType"           "BusinessPersona" NOT NULL,
  "verificationState" "VerificationState" NOT NULL,
  "updatedAt"         TIMESTAMPTZ(6) NOT NULL DEFAULT now()
);
REVOKE ALL ON business_directory FROM PUBLIC;

CREATE FUNCTION sync_business_directory() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE t "BusinessPersona"; saved TEXT := current_setting('app.org_id', true);
BEGIN
  DELETE FROM business_directory WHERE "orgId" = COALESCE(NEW."orgId", OLD."orgId");
  IF TG_OP <> 'DELETE' AND NEW.gstin IS NOT NULL THEN
    PERFORM set_config('app.org_id', NEW."orgId"::text, true); -- organizations is under FORCE RLS
    SELECT "orgType" INTO t FROM organizations WHERE id = NEW."orgId";
    PERFORM set_config('app.org_id', COALESCE(saved, ''), true);
    INSERT INTO business_directory (gstin, "orgId", "legalName", "orgType", "verificationState")
    VALUES (NEW.gstin, NEW."orgId", NEW."legalName", t, NEW."verificationState");
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER business_profiles_directory AFTER INSERT OR UPDATE OR DELETE ON business_profiles FOR EACH ROW EXECUTE FUNCTION sync_business_directory();
-- Backfill (FORCE RLS would hide rows from a non-superuser owner, so lift it for this statement only).
ALTER TABLE business_profiles NO FORCE ROW LEVEL SECURITY; ALTER TABLE organizations NO FORCE ROW LEVEL SECURITY;
INSERT INTO business_directory (gstin, "orgId", "legalName", "orgType", "verificationState")
  SELECT p.gstin, p."orgId", p."legalName", o."orgType", p."verificationState"
  FROM business_profiles p JOIN organizations o ON o.id = p."orgId" WHERE p.gstin IS NOT NULL;
ALTER TABLE business_profiles FORCE ROW LEVEL SECURITY; ALTER TABLE organizations FORCE ROW LEVEL SECURITY;

-- ───────────── Canonical two-party transaction ─────────────
CREATE TABLE shared_transactions (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "canonicalNumber"     TEXT NOT NULL UNIQUE,                     -- the seller transaction's TXN number
  relationship          "TxnRelationship" NOT NULL,
  status                "SharedStatus" NOT NULL DEFAULT 'PENDING_BUYER',
  "sellerOrgId"         UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  "sellerInvoiceId"     UUID NOT NULL UNIQUE REFERENCES invoices(id) ON DELETE RESTRICT,
  "sellerTransactionId" UUID NOT NULL UNIQUE REFERENCES transactions(id) ON DELETE RESTRICT,
  "buyerOrgId"          UUID REFERENCES organizations(id) ON DELETE RESTRICT,
  "buyerUserId"         UUID,                                     -- consumer buyer (RETAILER_TO_CUSTOMER)
  "buyerTransactionId"  UUID UNIQUE REFERENCES transactions(id) ON DELETE RESTRICT,
  "matchMethod"         TEXT NOT NULL,
  "buyerVerificationState" "VerificationState",
  snapshot              JSONB NOT NULL,                           -- seller's invoice evidence, immutable
  "snapshotHash"        TEXT NOT NULL,                            -- sha256 of snapshot::text
  "creditTaxablePaise"  BIGINT NOT NULL DEFAULT 0,
  "creditCgstPaise"     BIGINT NOT NULL DEFAULT 0,
  "creditSgstPaise"     BIGINT NOT NULL DEFAULT 0,
  "creditIgstPaise"     BIGINT NOT NULL DEFAULT 0,
  "acceptedBy"          UUID,
  "acceptedAt"          TIMESTAMPTZ(6),
  "sharedBy"            UUID NOT NULL,
  "createdAt"           TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updatedAt"           TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT shared_one_buyer CHECK (("buyerOrgId" IS NULL) <> ("buyerUserId" IS NULL)),
  CONSTRAINT shared_not_self CHECK ("buyerOrgId" IS DISTINCT FROM "sellerOrgId"),
  CONSTRAINT shared_accept_recorded CHECK ((status = 'ACCEPTED') = ("acceptedBy" IS NOT NULL AND "acceptedAt" IS NOT NULL)),
  CONSTRAINT shared_credit_nonneg CHECK ("creditTaxablePaise" >= 0 AND "creditCgstPaise" >= 0 AND "creditSgstPaise" >= 0 AND "creditIgstPaise" >= 0)
);
CREATE INDEX shared_transactions_seller_idx ON shared_transactions ("sellerOrgId", status);
CREATE INDEX shared_transactions_buyer_idx ON shared_transactions ("buyerOrgId", status);
CREATE INDEX shared_transactions_buyer_user_idx ON shared_transactions ("buyerUserId", status);

ALTER TABLE transactions ADD COLUMN "sharedTransactionId" UUID REFERENCES shared_transactions(id) ON DELETE RESTRICT;
CREATE INDEX transactions_shared_idx ON transactions ("sharedTransactionId");

-- Snapshot, parties and links can never change; status moves only along allowed edges; credits only grow.
CREATE FUNCTION guard_shared_transaction() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.snapshot IS DISTINCT FROM OLD.snapshot OR NEW."snapshotHash" IS DISTINCT FROM OLD."snapshotHash"
     OR NEW."sellerOrgId" IS DISTINCT FROM OLD."sellerOrgId" OR NEW."buyerOrgId" IS DISTINCT FROM OLD."buyerOrgId"
     OR NEW."buyerUserId" IS DISTINCT FROM OLD."buyerUserId" OR NEW."sellerInvoiceId" IS DISTINCT FROM OLD."sellerInvoiceId"
     OR NEW."sellerTransactionId" IS DISTINCT FROM OLD."sellerTransactionId" OR NEW."canonicalNumber" IS DISTINCT FROM OLD."canonicalNumber"
     OR NEW.relationship IS DISTINCT FROM OLD.relationship
     OR (OLD."buyerTransactionId" IS NOT NULL AND NEW."buyerTransactionId" IS DISTINCT FROM OLD."buyerTransactionId") THEN
    RAISE EXCEPTION 'shared transaction evidence and parties are immutable' USING ERRCODE = '42501';
  END IF;
  IF NEW."creditTaxablePaise" < OLD."creditTaxablePaise" OR NEW."creditCgstPaise" < OLD."creditCgstPaise"
     OR NEW."creditSgstPaise" < OLD."creditSgstPaise" OR NEW."creditIgstPaise" < OLD."creditIgstPaise" THEN
    RAISE EXCEPTION 'credits can only be added' USING ERRCODE = '42501';
  END IF;
  IF OLD.status = 'ACCEPTED' AND (NEW."acceptedBy" IS DISTINCT FROM OLD."acceptedBy" OR NEW."acceptedAt" IS DISTINCT FROM OLD."acceptedAt") THEN
    RAISE EXCEPTION 'acceptance record is immutable' USING ERRCODE = '42501';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'PENDING_BUYER' AND NEW.status IN ('ACCEPTED', 'DISPUTED', 'CANCELLED'))
    OR (OLD.status = 'DISPUTED' AND NEW.status IN ('PENDING_BUYER', 'ACCEPTED', 'CANCELLED'))) THEN
    RAISE EXCEPTION 'invalid shared transaction transition % -> %', OLD.status, NEW.status USING ERRCODE = '23514';
  END IF;
  NEW."updatedAt" := now();
  RETURN NEW;
END $$;
CREATE TRIGGER shared_transactions_guard BEFORE UPDATE ON shared_transactions FOR EACH ROW EXECUTE FUNCTION guard_shared_transaction();
CREATE TRIGGER shared_transactions_no_delete BEFORE DELETE ON shared_transactions FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- ───────────── Discrepancy cases (both parties see the same case) ─────────────
CREATE TABLE discrepancy_cases (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "sharedTransactionId" UUID NOT NULL REFERENCES shared_transactions(id) ON DELETE RESTRICT,
  "sellerOrgId"         UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  "buyerOrgId"          UUID REFERENCES organizations(id) ON DELETE RESTRICT,
  "buyerUserId"         UUID,
  category              "DiscrepancyCategory" NOT NULL,
  reason                TEXT NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 2000),
  status                "CaseStatus" NOT NULL DEFAULT 'OPEN',
  "responsibleParty"    "PartyRole" NOT NULL DEFAULT 'SELLER',
  outcome               "CaseOutcome",
  "sellerValues"        JSONB NOT NULL,              -- copy of the seller's snapshot at dispute time, immutable
  "buyerClaimed"        JSONB NOT NULL DEFAULT '{}', -- the buyer's values, immutable
  evidence              JSONB NOT NULL DEFAULT '[]', -- append-only list
  "openedBy"            UUID NOT NULL,
  "resolvedBy"          UUID,
  "resolvedAt"          TIMESTAMPTZ(6),
  "createdAt"           TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updatedAt"           TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT case_closed_has_resolver CHECK ((status IN ('RESOLVED', 'WITHDRAWN')) = ("resolvedBy" IS NOT NULL AND "resolvedAt" IS NOT NULL)),
  CONSTRAINT case_resolved_has_outcome CHECK ((status = 'RESOLVED') = (outcome IS NOT NULL))
);
CREATE UNIQUE INDEX discrepancy_cases_one_active ON discrepancy_cases ("sharedTransactionId") WHERE status IN ('OPEN', 'AWAITING_BUYER');
CREATE INDEX discrepancy_cases_seller_idx ON discrepancy_cases ("sellerOrgId", status);
CREATE INDEX discrepancy_cases_buyer_idx ON discrepancy_cases ("buyerOrgId", status);

CREATE FUNCTION guard_discrepancy_case() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."sellerValues" IS DISTINCT FROM OLD."sellerValues" OR NEW."buyerClaimed" IS DISTINCT FROM OLD."buyerClaimed"
     OR NEW.category IS DISTINCT FROM OLD.category OR NEW.reason IS DISTINCT FROM OLD.reason
     OR NEW."sharedTransactionId" IS DISTINCT FROM OLD."sharedTransactionId" OR NEW."openedBy" IS DISTINCT FROM OLD."openedBy"
     OR NEW."sellerOrgId" IS DISTINCT FROM OLD."sellerOrgId" OR NEW."buyerOrgId" IS DISTINCT FROM OLD."buyerOrgId"
     OR NEW."buyerUserId" IS DISTINCT FROM OLD."buyerUserId"
     OR NOT (NEW.evidence @> OLD.evidence AND jsonb_array_length(NEW.evidence) >= jsonb_array_length(OLD.evidence)) THEN
    RAISE EXCEPTION 'both parties'' recorded values are immutable' USING ERRCODE = '42501';
  END IF;
  IF OLD.status IN ('RESOLVED', 'WITHDRAWN') THEN
    RAISE EXCEPTION 'case is closed' USING ERRCODE = '23514';
  END IF;
  NEW."updatedAt" := now();
  RETURN NEW;
END $$;
CREATE TRIGGER discrepancy_cases_guard BEFORE UPDATE ON discrepancy_cases FOR EACH ROW EXECUTE FUNCTION guard_discrepancy_case();
CREATE TRIGGER discrepancy_cases_no_delete BEFORE DELETE ON discrepancy_cases FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- Comments, evidence, status changes and resolution steps. Append-only.
CREATE TABLE discrepancy_events (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "caseId"              UUID NOT NULL REFERENCES discrepancy_cases(id) ON DELETE RESTRICT,
  "sharedTransactionId" UUID NOT NULL REFERENCES shared_transactions(id) ON DELETE RESTRICT,
  "sellerOrgId"         UUID NOT NULL,
  "buyerOrgId"          UUID,
  "buyerUserId"         UUID,
  "actorUserId"         UUID NOT NULL,
  "actorSide"           "PartyRole" NOT NULL,
  kind                  TEXT NOT NULL,
  "fromStatus"          "CaseStatus",
  "toStatus"            "CaseStatus",
  body                  TEXT,
  data                  JSONB,
  "createdAt"           TIMESTAMPTZ(6) NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX discrepancy_events_case_idx ON discrepancy_events ("caseId", "createdAt");
CREATE INDEX discrepancy_events_shared_idx ON discrepancy_events ("sharedTransactionId", kind);
CREATE TRIGGER discrepancy_events_append_only BEFORE UPDATE OR DELETE ON discrepancy_events FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- ───────────── In-app notifications ─────────────
CREATE TABLE notifications (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "orgId"      UUID REFERENCES organizations(id) ON DELETE CASCADE, -- recipient org (NULL for consumers)
  "userId"     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL,
  title        TEXT NOT NULL,
  body         TEXT NOT NULL,
  "entityType" TEXT,
  "entityId"   UUID,
  "readAt"     TIMESTAMPTZ(6),
  "createdAt"  TIMESTAMPTZ(6) NOT NULL DEFAULT now()
);
CREATE INDEX notifications_user_idx ON notifications ("userId", "readAt", "createdAt");

-- ───────────── Double-entry journals ─────────────
CREATE TABLE journals (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "orgId"             UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  "eventType"         "JournalEvent" NOT NULL,
  "sourceType"        TEXT NOT NULL,
  "sourceId"          UUID NOT NULL,
  "invoiceId"         UUID REFERENCES invoices(id) ON DELETE RESTRICT,
  "entryDate"         DATE NOT NULL,
  memo                TEXT,
  "reversesJournalId" UUID UNIQUE REFERENCES journals(id) ON DELETE RESTRICT,
  "ruleVersion"       TEXT,
  "postedBy"          UUID NOT NULL,
  "createdAt"         TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT journals_one_event_per_source UNIQUE ("orgId", "eventType", "sourceId"),
  CONSTRAINT journals_reversal_link CHECK (("eventType" = 'REVERSAL') = ("reversesJournalId" IS NOT NULL))
);
CREATE INDEX journals_org_date_idx ON journals ("orgId", "entryDate");
CREATE INDEX journals_invoice_idx ON journals ("orgId", "invoiceId");

ALTER TABLE ledger_entries ADD CONSTRAINT ledger_entries_journal_fk FOREIGN KEY ("journalId") REFERENCES journals(id) ON DELETE RESTRICT;

CREATE FUNCTION ledger_entry_matches_journal() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE j_org UUID; j_date DATE; a_org UUID;
BEGIN
  SELECT "orgId", "entryDate" INTO j_org, j_date FROM journals WHERE id = NEW."journalId";
  SELECT "orgId" INTO a_org FROM ledger_accounts WHERE id = NEW."accountId";
  IF j_org IS DISTINCT FROM NEW."orgId" OR a_org IS DISTINCT FROM NEW."orgId" THEN
    RAISE EXCEPTION 'ledger entry, journal and account must belong to the same organization' USING ERRCODE = '42501';
  END IF;
  IF j_date IS DISTINCT FROM NEW."entryDate" THEN
    RAISE EXCEPTION 'ledger entry date must equal its journal date' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ledger_entries_match_journal BEFORE INSERT ON ledger_entries FOR EACH ROW EXECUTE FUNCTION ledger_entry_matches_journal();

-- Every journal must have >= 2 lines and debits = credits, checked at COMMIT (deferred), so a journal and its
-- lines are written in one transaction or not at all.
CREATE FUNCTION assert_journal_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE jid UUID; d NUMERIC; c NUMERIC; n INT; saved TEXT := current_setting('app.org_id', true);
BEGIN
  IF TG_TABLE_NAME = 'journals' THEN jid := NEW.id; ELSE jid := NEW."journalId"; END IF;
  -- Deferred: runs at COMMIT, when the session context may differ; count the lines in the journal's own org.
  PERFORM set_config('app.org_id', NEW."orgId"::text, true);
  SELECT COALESCE(sum("debitPaise"), 0), COALESCE(sum("creditPaise"), 0), count(*) INTO d, c, n FROM ledger_entries WHERE "journalId" = jid;
  PERFORM set_config('app.org_id', COALESCE(saved, ''), true);
  IF n < 2 OR d <> c OR d = 0 THEN
    RAISE EXCEPTION 'journal % is unbalanced or incomplete (debits %, credits %, lines %)', jid, d, c, n USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER journals_balanced AFTER INSERT ON journals DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION assert_journal_balanced();
CREATE CONSTRAINT TRIGGER ledger_entries_balanced AFTER INSERT ON ledger_entries DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION assert_journal_balanced();
-- Posted accounting is immutable: corrections are new reversal journals.
CREATE TRIGGER journals_append_only BEFORE UPDATE OR DELETE ON journals FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER ledger_entries_append_only BEFORE UPDATE OR DELETE ON ledger_entries FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- ───────────── Invoice / payment additions ─────────────
ALTER TABLE invoices
  ADD COLUMN "creditedPaise" BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN "taxRuleVersion" TEXT,
  ADD COLUMN "supplyType" TEXT,
  ADD COLUMN "taxReviewRequired" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "taxReviewNotes" JSONB;
ALTER TABLE invoices ADD CONSTRAINT invoices_credit_valid CHECK ("creditedPaise" >= 0 AND "creditedPaise" + "paidPaise" <= "totalPaise");
ALTER TABLE invoices ADD CONSTRAINT invoices_supply_type_valid CHECK ("supplyType" IS NULL OR "supplyType" IN ('INTRA_STATE', 'INTER_STATE', 'UNKNOWN'));

ALTER TABLE payments
  ADD COLUMN direction TEXT NOT NULL DEFAULT 'IN',
  ADD COLUMN reference TEXT,
  ADD COLUMN "reversedAt" TIMESTAMPTZ(6),
  ADD COLUMN "reversedBy" UUID,
  ADD COLUMN "reversalReason" TEXT;
ALTER TABLE payments ADD CONSTRAINT payments_direction_valid CHECK (direction IN ('IN', 'OUT'));
ALTER TABLE payments ADD CONSTRAINT payments_reversal_complete CHECK (("reversedAt" IS NULL) = ("reversedBy" IS NULL));

-- ───────────── RLS ─────────────
ALTER TABLE journals ENABLE ROW LEVEL SECURITY; ALTER TABLE journals FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_select ON journals FOR SELECT USING ("orgId" = app_org_id());
CREATE POLICY tenant_insert ON journals FOR INSERT WITH CHECK ("orgId" = app_org_id() AND app_can_write());

-- Participant tables: either side may read; only the SECURITY DEFINER functions write (app role has SELECT only).
CREATE FUNCTION app_is_participant(seller UUID, buyer_org UUID, buyer_user UUID) RETURNS boolean LANGUAGE sql STABLE AS
  $$ SELECT seller = app_org_id() OR buyer_org = app_org_id() OR (buyer_user IS NOT NULL AND buyer_user = app_user_id()) $$;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['shared_transactions', 'discrepancy_cases', 'discrepancy_events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY participant_select ON %I FOR SELECT USING (app_is_participant("sellerOrgId", "buyerOrgId", "buyerUserId"))', t);
    EXECUTE format('CREATE POLICY participant_insert ON %I FOR INSERT WITH CHECK (app_is_participant("sellerOrgId", "buyerOrgId", "buyerUserId"))', t);
    EXECUTE format('CREATE POLICY participant_update ON %I FOR UPDATE USING (app_is_participant("sellerOrgId", "buyerOrgId", "buyerUserId")) WITH CHECK (app_is_participant("sellerOrgId", "buyerOrgId", "buyerUserId"))', t);
  END LOOP;
END $$;

ALTER TABLE notifications ENABLE ROW LEVEL SECURITY; ALTER TABLE notifications FORCE ROW LEVEL SECURITY;
CREATE POLICY n_select ON notifications FOR SELECT USING ("userId" = app_user_id());
CREATE POLICY n_update ON notifications FOR UPDATE USING ("userId" = app_user_id()) WITH CHECK ("userId" = app_user_id());
CREATE POLICY n_insert ON notifications FOR INSERT WITH CHECK (true); -- app role has no INSERT grant; definer functions only

GRANT SELECT, INSERT ON journals TO acculedger_app;
REVOKE UPDATE, DELETE, TRUNCATE ON journals, ledger_entries FROM acculedger_app;
GRANT SELECT ON shared_transactions, discrepancy_cases, discrepancy_events TO acculedger_app;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON shared_transactions, discrepancy_cases, discrepancy_events FROM acculedger_app;
GRANT SELECT ON notifications TO acculedger_app;
GRANT UPDATE ("readAt") ON notifications TO acculedger_app;
REVOKE ALL ON business_directory FROM acculedger_app;

-- ───────────── Internal helpers (not executable by the app role) ─────────────
CREATE FUNCTION _set_ctx(o UUID, mode TEXT) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('app.org_id', COALESCE(o::text, ''), true);
  PERFORM set_config('app.access_mode', mode, true);
END $$;

-- Caller = the user and org from the request context; role = their membership role in that org (NULL if none).
CREATE FUNCTION _caller(OUT uid UUID, OUT oid UUID, OUT role TEXT, OUT mode TEXT, OUT persona TEXT) LANGUAGE plpgsql AS $$
BEGIN
  uid := app_user_id(); oid := app_org_id(); mode := COALESCE(current_setting('app.access_mode', true), '');
  IF uid IS NULL THEN RAISE EXCEPTION 'no user context' USING ERRCODE = '42501'; END IF;
  SELECT u.persona::text INTO persona FROM users u WHERE u.id = uid;
  IF oid IS NOT NULL THEN
    SELECT m.role::text INTO role FROM memberships m WHERE m."orgId" = oid AND m."userId" = uid;
  END IF;
END $$;

-- Inserts notifications for the given org's members holding one of p_roles (or for a single user), returns recipients.
CREATE FUNCTION _notify(p_org UUID, p_roles TEXT[], p_user UUID, p_kind TEXT, p_title TEXT, p_body TEXT, p_etype TEXT, p_eid UUID)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE saved_org TEXT := current_setting('app.org_id', true); saved_mode TEXT := current_setting('app.access_mode', true); r jsonb;
BEGIN
  IF p_org IS NOT NULL THEN
    PERFORM _set_ctx(p_org, 'member');
    -- No RETURNING: the recipients' rows are not visible to the caller under the notifications SELECT policy.
    INSERT INTO notifications ("orgId", "userId", kind, title, body, "entityType", "entityId")
      SELECT p_org, m."userId", p_kind, p_title, p_body, p_etype, p_eid FROM memberships m
      WHERE m."orgId" = p_org AND m.role::text = ANY (p_roles);
    SELECT COALESCE(jsonb_agg(jsonb_build_object('userId', u.id, 'email', u.email, 'name', u.name)), '[]') INTO r
      FROM memberships m JOIN users u ON u.id = m."userId" WHERE m."orgId" = p_org AND m.role::text = ANY (p_roles);
    PERFORM set_config('app.org_id', COALESCE(saved_org, ''), true); PERFORM set_config('app.access_mode', COALESCE(saved_mode, ''), true);
  ELSE
    INSERT INTO notifications ("orgId", "userId", kind, title, body, "entityType", "entityId") VALUES (NULL, p_user, p_kind, p_title, p_body, p_etype, p_eid);
    SELECT jsonb_build_array(jsonb_build_object('userId', u.id, 'email', u.email, 'name', u.name)) INTO r FROM users u WHERE u.id = p_user;
  END IF;
  RETURN COALESCE(r, '[]');
END $$;

-- Audit row in a specific org (switches context for the insert policy).
CREATE FUNCTION _audit(p_org UUID, p_action TEXT, p_etype TEXT, p_eid UUID, p_after jsonb) RETURNS void LANGUAGE plpgsql AS $$
DECLARE saved_org TEXT := current_setting('app.org_id', true); saved_mode TEXT := current_setting('app.access_mode', true); c record;
BEGIN
  SELECT * INTO c FROM _caller();
  IF p_org IS NULL THEN RETURN; END IF;
  PERFORM _set_ctx(p_org, 'member');
  INSERT INTO audit_logs ("orgId", "actorUserId", "actorPersona", action, "entityType", "entityId", after)
    VALUES (p_org, c.uid, c.persona::"Persona", p_action, p_etype, p_eid::text, p_after);
  PERFORM set_config('app.org_id', COALESCE(saved_org, ''), true); PERFORM set_config('app.access_mode', COALESCE(saved_mode, ''), true);
END $$;

-- Sets a transaction's status in a specific org.
CREATE FUNCTION _set_txn_status(p_org UUID, p_txn UUID, p_status TEXT) RETURNS void LANGUAGE plpgsql AS $$
DECLARE saved_org TEXT := current_setting('app.org_id', true); saved_mode TEXT := current_setting('app.access_mode', true);
BEGIN
  IF p_org IS NULL OR p_txn IS NULL THEN RETURN; END IF;
  PERFORM _set_ctx(p_org, 'member');
  UPDATE transactions SET status = p_status::"TransactionStatus", "updatedAt" = now() WHERE id = p_txn AND "orgId" = p_org;
  PERFORM set_config('app.org_id', COALESCE(saved_org, ''), true); PERFORM set_config('app.access_mode', COALESCE(saved_mode, ''), true);
END $$;

-- Which buyer business type each relationship requires. Consumer relationships have no buyer org.
CREATE FUNCTION _buyer_type_for(rel "TxnRelationship") RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE rel WHEN 'INDUSTRY_TO_SUPPLIER' THEN 'SUPPLIER' WHEN 'SUPPLIER_TO_RETAILER' THEN 'RETAILER'
                  WHEN 'RETAILER_TO_RETAILER' THEN 'RETAILER' ELSE 'CUSTOMER' END $$;

-- Seller-issued credit notes on a shared transaction (for buyer-side posting).
CREATE FUNCTION _credits(p_shared UUID) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('eventId', e.id, 'createdAt', e."createdAt") || e.data ORDER BY e."createdAt"), '[]')
  FROM discrepancy_events e WHERE e."sharedTransactionId" = p_shared AND e.kind = 'CREDIT_NOTE_ISSUED' $$;

-- ───────────── Public functions (EXECUTE granted to the app role) ─────────────

-- Exact-GSTIN lookup of a platform business, for an explicit "link this customer/supplier" step.
-- Never matches on names. Returns only what a counterparty already knows from the invoice plus the legal name.
CREATE FUNCTION find_business_by_gstin(p_gstin TEXT) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c record; d record;
BEGIN
  SELECT * INTO c FROM _caller();
  IF c.oid IS NULL OR c.role IS NULL OR c.mode <> 'member' THEN RAISE EXCEPTION 'not a member of the active organization' USING ERRCODE = '42501'; END IF;
  SELECT * INTO d FROM business_directory WHERE gstin = upper(btrim(p_gstin));
  IF d IS NULL OR d."orgId" = c.oid THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('orgId', d."orgId", 'legalName', d."legalName", 'orgType', d."orgType", 'gstin', d.gstin, 'verificationState', d."verificationState");
END $$;

/*
 * Seller side. Shares an ISSUED sales invoice with the resolved buyer. Buyer resolution is deterministic:
 *  B2B:      invoice.buyerGstin = customer.gstin (the seller's own directory entry on the invoice)
 *            AND customer.linkedOrgId was set by an explicit link step
 *            AND the linked org's profile GSTIN (business_directory) = invoice.buyerGstin
 *            AND the linked org's type matches the transaction relationship.
 *  Consumer: RETAILER_TO_CUSTOMER with customer.linkedUserId (a CUSTOMER persona account).
 * Names are never used for matching. Anything else returns a status and shares nothing.
 */
CREATE FUNCTION share_invoice(p_invoice UUID, p_require_provider_verified BOOLEAN DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  c record; inv record; txn record; cust record; dir record; own record; buyer_org_status TEXT; buyer_persona TEXT;
  existing UUID; snap jsonb; hash TEXT; sid UUID; btxn UUID; bnum TEXT; recipients jsonb; want TEXT; linked_existing BOOLEAN := false;
  saved_org TEXT := current_setting('app.org_id', true);
BEGIN
  SELECT * INTO c FROM _caller();
  IF c.oid IS NULL OR c.mode <> 'member' OR c.role IS NULL OR c.role NOT IN ('OWNER', 'ACCOUNTANT', 'STAFF') THEN
    RAISE EXCEPTION 'not allowed to share sales invoices' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO inv FROM invoices WHERE id = p_invoice AND "orgId" = c.oid AND kind = 'SALES';
  IF inv IS NULL THEN RAISE EXCEPTION 'invoice not found' USING ERRCODE = 'P0002'; END IF;
  IF inv.status::text NOT IN ('ISSUED', 'PARTIALLY_PAID', 'PAID') THEN RETURN jsonb_build_object('status', 'NOT_ISSUED'); END IF;
  SELECT id INTO existing FROM shared_transactions WHERE "sellerInvoiceId" = p_invoice;
  IF existing IS NOT NULL THEN RETURN jsonb_build_object('status', 'ALREADY_SHARED', 'sharedTransactionId', existing); END IF;
  SELECT * INTO txn FROM transactions WHERE "invoiceId" = p_invoice AND type = 'SALE' AND "orgId" = c.oid;
  IF txn IS NULL OR txn.relationship IS NULL OR txn."txnNumber" IS NULL THEN RETURN jsonb_build_object('status', 'NO_TRANSACTION'); END IF;
  -- Wrong-seller guard: the invoice must name this organization's own GSTIN as seller.
  SELECT gstin INTO own FROM business_profiles WHERE "orgId" = c.oid;
  IF own.gstin IS NULL OR inv."sellerGstin" IS DISTINCT FROM own.gstin THEN RETURN jsonb_build_object('status', 'SELLER_MISMATCH'); END IF;

  want := _buyer_type_for(txn.relationship);
  SELECT * INTO cust FROM customers WHERE id = inv."customerId" AND "orgId" = c.oid;

  IF want = 'CUSTOMER' THEN
    IF cust IS NULL OR cust."linkedUserId" IS NULL THEN RETURN jsonb_build_object('status', 'NEEDS_LINK', 'reason', 'NO_CONSUMER_ACCOUNT'); END IF;
    SELECT persona::text INTO buyer_persona FROM users WHERE id = cust."linkedUserId";
    IF buyer_persona IS DISTINCT FROM 'CUSTOMER' THEN RETURN jsonb_build_object('status', 'BUYER_MISMATCH', 'reason', 'LINKED_USER_NOT_CONSUMER'); END IF;
  ELSE
    IF inv."buyerGstin" IS NULL THEN RETURN jsonb_build_object('status', 'NO_BUYER_IDENTITY'); END IF;
    SELECT * INTO dir FROM business_directory WHERE gstin = inv."buyerGstin";
    IF dir IS NULL THEN RETURN jsonb_build_object('status', 'BUYER_NOT_ON_PLATFORM'); END IF;
    IF cust IS NULL OR cust."linkedOrgId" IS NULL OR cust.gstin IS DISTINCT FROM inv."buyerGstin" THEN
      RETURN jsonb_build_object('status', 'NEEDS_LINK', 'reason', 'CUSTOMER_NOT_LINKED');
    END IF;
    -- Wrong-buyer guard: the explicit link must point at the org that actually holds the invoice's buyer GSTIN.
    IF cust."linkedOrgId" IS DISTINCT FROM dir."orgId" THEN RETURN jsonb_build_object('status', 'BUYER_MISMATCH', 'reason', 'LINK_GSTIN_MISMATCH'); END IF;
    IF dir."orgId" = c.oid THEN RETURN jsonb_build_object('status', 'BUYER_MISMATCH', 'reason', 'SELF'); END IF;
    IF dir."orgType"::text <> want THEN RETURN jsonb_build_object('status', 'RELATIONSHIP_MISMATCH', 'expected', want, 'actual', dir."orgType"); END IF;
    IF p_require_provider_verified AND dir."verificationState" <> 'PROVIDER_VERIFIED' THEN RETURN jsonb_build_object('status', 'BUYER_NOT_VERIFIED'); END IF;
    PERFORM _set_ctx(dir."orgId", 'member');
    SELECT status::text INTO buyer_org_status FROM organizations WHERE id = dir."orgId";
    PERFORM _set_ctx(c.oid, 'member');
    IF buyer_org_status IS DISTINCT FROM 'ACTIVE' THEN RETURN jsonb_build_object('status', 'BUYER_INACTIVE'); END IF;
  END IF;

  snap := jsonb_build_object(
    'schema', 1,
    'invoiceNumber', inv.number, 'invoiceDate', inv."issueDate", 'dueDate', inv."dueDate",
    'supplier', jsonb_build_object('name', inv."sellerName", 'gstin', inv."sellerGstin"),
    'buyer', jsonb_build_object('name', inv."buyerName", 'gstin', inv."buyerGstin"),
    'placeOfSupplyState', inv."placeOfSupplyState", 'paymentTerms', inv."paymentTerms", 'poReference', inv."poReference",
    'subtotalPaise', inv."subtotalPaise", 'otherChargesPaise', inv."otherChargesPaise",
    'cgstPaise', inv."cgstPaise", 'sgstPaise', inv."sgstPaise", 'igstPaise', inv."igstPaise",
    'taxPaise', inv."taxPaise", 'totalPaise', inv."totalPaise",
    'supplyType', inv."supplyType", 'taxRuleVersion', inv."taxRuleVersion",
    'items', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'lineNo', i."lineNo", 'description', i.description, 'hsn', i."hsnCode", 'unit', i.unit,
        'quantity', i.quantity::text, 'unitPricePaise', i."unitPricePaise", 'discountPaise', i."discountPaise",
        'taxRateBp', i."taxRateBp", 'taxablePaise', i."taxablePaise", 'taxPaise', i."taxPaise", 'totalPaise', i."totalPaise") ORDER BY i."lineNo"), '[]')
      FROM invoice_items i WHERE i."invoiceId" = inv.id));
  hash := encode(sha256(convert_to(snap::text, 'UTF8')), 'hex');

  INSERT INTO shared_transactions ("canonicalNumber", relationship, "sellerOrgId", "sellerInvoiceId", "sellerTransactionId",
      "buyerOrgId", "buyerUserId", "matchMethod", "buyerVerificationState", snapshot, "snapshotHash", "sharedBy")
  VALUES (txn."txnNumber", txn.relationship, c.oid, inv.id, txn.id,
      CASE WHEN want = 'CUSTOMER' THEN NULL ELSE dir."orgId" END, CASE WHEN want = 'CUSTOMER' THEN cust."linkedUserId" END,
      CASE WHEN want = 'CUSTOMER' THEN 'CONSUMER_ACCOUNT_LINK' ELSE 'GSTIN_EXACT+DIRECTORY_LINK' END,
      CASE WHEN want = 'CUSTOMER' THEN NULL ELSE dir."verificationState" END, snap, hash, c.uid)
  RETURNING id INTO sid;
  UPDATE transactions SET "sharedTransactionId" = sid, "updatedAt" = now() WHERE id = txn.id;
  PERFORM _audit(c.oid, 'shared_transaction.shared', 'shared_transaction', sid, jsonb_build_object('canonicalNumber', txn."txnNumber", 'matchMethod', CASE WHEN want = 'CUSTOMER' THEN 'CONSUMER_ACCOUNT_LINK' ELSE 'GSTIN_EXACT+DIRECTORY_LINK' END));

  IF want = 'CUSTOMER' THEN
    recipients := _notify(NULL, NULL, cust."linkedUserId", 'invoice.awaiting_acceptance', 'Invoice to review',
      format('%s sent invoice %s for your review.', COALESCE(inv."sellerName", 'A seller'), inv.number), 'shared_transaction', sid);
  ELSE
    -- Buyer-side pending purchase entry, in the buyer's books. If the buyer already recorded this exact invoice
    -- (same seller GSTIN + number) we link that instead of creating a duplicate.
    PERFORM _set_ctx(dir."orgId", 'member');
    SELECT t.id INTO btxn FROM invoices bi JOIN transactions t ON t."invoiceId" = bi.id AND t.type = 'PURCHASE'
      WHERE bi."orgId" = dir."orgId" AND bi.kind = 'PURCHASE' AND bi."sellerGstin" = inv."sellerGstin" AND bi.number = inv.number;
    IF btxn IS NOT NULL THEN
      linked_existing := true;
      UPDATE transactions SET "sharedTransactionId" = sid, "updatedAt" = now() WHERE id = btxn AND "sharedTransactionId" IS NULL;
    ELSE
      bnum := next_txn_number(EXTRACT(YEAR FROM now())::int);
      INSERT INTO transactions ("orgId", type, status, "occurredAt", "amountPaise", reference, "txnNumber", relationship, "dueDate", "paymentTerms", "createdBy", "sharedTransactionId", "updatedAt")
      VALUES (dir."orgId", 'PURCHASE', 'PENDING', txn."occurredAt", inv."totalPaise", inv.number, bnum, txn.relationship, inv."dueDate", inv."paymentTerms", c.uid, sid, now())
      RETURNING id INTO btxn;
      INSERT INTO transaction_parties ("orgId", "transactionId", role, "partyOrgId", "nameSnapshot", "gstinSnapshot") VALUES
        (dir."orgId", btxn, 'SELLER', c.oid, COALESCE(inv."sellerName", ''), inv."sellerGstin"),
        (dir."orgId", btxn, 'BUYER', dir."orgId", COALESCE(inv."buyerName", ''), inv."buyerGstin");
    END IF;
    PERFORM _set_ctx(c.oid, 'member');
    UPDATE shared_transactions SET "buyerTransactionId" = btxn WHERE id = sid;
    PERFORM _audit(dir."orgId", 'shared_transaction.received', 'shared_transaction', sid, jsonb_build_object('canonicalNumber', txn."txnNumber", 'linkedExisting', linked_existing));
    recipients := _notify(dir."orgId", ARRAY['OWNER', 'ACCOUNTANT'], NULL, 'invoice.awaiting_acceptance', 'Supplier invoice to accept',
      format('%s sent invoice %s. Review and accept or dispute it.', COALESCE(inv."sellerName", 'A supplier'), inv.number), 'shared_transaction', sid);
  END IF;
  PERFORM set_config('app.org_id', COALESCE(saved_org, ''), true); PERFORM set_config('app.access_mode', 'member', true);
  RETURN jsonb_build_object('status', 'SHARED', 'sharedTransactionId', sid, 'buyerTransactionId', btxn, 'linkedExisting', linked_existing, 'snapshotHash', hash, 'recipients', recipients);
END $$;

-- Resolves which side the caller is on for a shared transaction; raises if neither or not authorized.
CREATE FUNCTION _side(st shared_transactions, c_uid UUID, c_oid UUID, c_role TEXT, c_mode TEXT, c_persona TEXT) RETURNS TEXT LANGUAGE plpgsql AS $$
BEGIN
  IF c_mode = 'member' AND c_oid IS NOT NULL AND c_oid = st."sellerOrgId" AND c_role IN ('OWNER', 'ACCOUNTANT') THEN RETURN 'SELLER'; END IF;
  IF c_mode = 'member' AND c_oid IS NOT NULL AND c_oid = st."buyerOrgId" AND c_role IN ('OWNER', 'ACCOUNTANT') THEN RETURN 'BUYER'; END IF;
  IF st."buyerUserId" IS NOT NULL AND c_uid = st."buyerUserId" AND c_persona = 'CUSTOMER' THEN RETURN 'BUYER'; END IF;
  RAISE EXCEPTION 'not a party to this transaction' USING ERRCODE = '42501';
END $$;

/*
 * Buyer side: ACCEPT or DISPUTE a pending shared invoice. p_expected_hash must equal the snapshot the buyer was shown.
 * ACCEPT is idempotent: a second accept returns the first acceptance unchanged (idempotent = true).
 */
CREATE FUNCTION respond_shared(p_shared UUID, p_action TEXT, p_expected_hash TEXT, p_dispute jsonb DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c record; st shared_transactions; side TEXT; cid UUID; cat "DiscrepancyCategory"; reason TEXT; ev jsonb; inv_no TEXT;
BEGIN
  SELECT * INTO c FROM _caller();
  SELECT * INTO st FROM shared_transactions WHERE id = p_shared FOR UPDATE;
  IF st IS NULL THEN RAISE EXCEPTION 'shared transaction not found' USING ERRCODE = 'P0002'; END IF;
  side := _side(st, c.uid, c.oid, c.role, c.mode, c.persona);
  IF side <> 'BUYER' THEN RAISE EXCEPTION 'only the buyer can accept or dispute' USING ERRCODE = '42501'; END IF;
  inv_no := st.snapshot->>'invoiceNumber';

  IF p_action = 'ACCEPT' THEN
    IF st.status = 'ACCEPTED' THEN
      RETURN jsonb_build_object('status', 'ACCEPTED', 'idempotent', true, 'acceptedBy', st."acceptedBy", 'acceptedAt', st."acceptedAt", 'buyerTransactionId', st."buyerTransactionId");
    END IF;
    IF st.status <> 'PENDING_BUYER' THEN RAISE EXCEPTION 'cannot accept a % transaction', st.status USING ERRCODE = '23514'; END IF;
    IF p_expected_hash IS DISTINCT FROM st."snapshotHash" THEN RAISE EXCEPTION 'the invoice changed since it was displayed' USING ERRCODE = '40001'; END IF;
    UPDATE shared_transactions SET status = 'ACCEPTED', "acceptedBy" = c.uid, "acceptedAt" = now() WHERE id = st.id RETURNING * INTO st;
    PERFORM _set_txn_status(st."sellerOrgId", st."sellerTransactionId", 'CONFIRMED');
    PERFORM _set_txn_status(st."buyerOrgId", st."buyerTransactionId", 'CONFIRMED');
    PERFORM _audit(st."buyerOrgId", 'shared_transaction.accepted', 'shared_transaction', st.id, jsonb_build_object('snapshotHash', st."snapshotHash"));
    PERFORM _audit(st."sellerOrgId", 'shared_transaction.accepted_by_buyer', 'shared_transaction', st.id, NULL);
    PERFORM _notify(st."sellerOrgId", ARRAY['OWNER', 'ACCOUNTANT'], NULL, 'invoice.accepted', 'Invoice accepted', format('The buyer accepted invoice %s.', inv_no), 'shared_transaction', st.id);
    RETURN jsonb_build_object('status', 'ACCEPTED', 'idempotent', false, 'acceptedBy', st."acceptedBy", 'acceptedAt', st."acceptedAt",
      'buyerTransactionId', st."buyerTransactionId", 'snapshot', st.snapshot, 'credits', _credits(st.id));

  ELSIF p_action = 'DISPUTE' THEN
    IF st.status <> 'PENDING_BUYER' THEN RAISE EXCEPTION 'cannot dispute a % transaction', st.status USING ERRCODE = '23514'; END IF;
    IF p_expected_hash IS DISTINCT FROM st."snapshotHash" THEN RAISE EXCEPTION 'the invoice changed since it was displayed' USING ERRCODE = '40001'; END IF;
    cat := (p_dispute->>'category')::"DiscrepancyCategory";
    reason := btrim(COALESCE(p_dispute->>'reason', ''));
    ev := COALESCE(p_dispute->'evidence', '[]');
    IF jsonb_typeof(ev) <> 'array' THEN RAISE EXCEPTION 'evidence must be a list' USING ERRCODE = '22023'; END IF;
    SELECT COALESCE(jsonb_agg(e || jsonb_build_object('addedBy', c.uid, 'side', 'BUYER', 'addedAt', now())), '[]') INTO ev FROM jsonb_array_elements(ev) e;
    INSERT INTO discrepancy_cases ("sharedTransactionId", "sellerOrgId", "buyerOrgId", "buyerUserId", category, reason, "sellerValues", "buyerClaimed", evidence, "openedBy")
    VALUES (st.id, st."sellerOrgId", st."buyerOrgId", st."buyerUserId", cat, reason, st.snapshot, COALESCE(p_dispute->'buyerClaimed', '{}'), ev, c.uid)
    RETURNING id INTO cid;
    INSERT INTO discrepancy_events ("caseId", "sharedTransactionId", "sellerOrgId", "buyerOrgId", "buyerUserId", "actorUserId", "actorSide", kind, "toStatus", body, data)
    VALUES (cid, st.id, st."sellerOrgId", st."buyerOrgId", st."buyerUserId", c.uid, 'BUYER', 'OPENED', 'OPEN', reason, jsonb_build_object('category', cat, 'buyerClaimed', p_dispute->'buyerClaimed', 'evidenceCount', jsonb_array_length(ev)));
    UPDATE shared_transactions SET status = 'DISPUTED' WHERE id = st.id;
    PERFORM _set_txn_status(st."sellerOrgId", st."sellerTransactionId", 'DISPUTED');
    PERFORM _set_txn_status(st."buyerOrgId", st."buyerTransactionId", 'DISPUTED');
    PERFORM _audit(st."buyerOrgId", 'discrepancy.opened', 'discrepancy_case', cid, jsonb_build_object('category', cat));
    PERFORM _audit(st."sellerOrgId", 'discrepancy.received', 'discrepancy_case', cid, jsonb_build_object('category', cat));
    PERFORM _notify(st."sellerOrgId", ARRAY['OWNER', 'ACCOUNTANT'], NULL, 'invoice.disputed', 'Invoice disputed',
      format('The buyer disputed invoice %s (%s).', inv_no, lower(replace(cat::text, '_', ' '))), 'discrepancy_case', cid);
    RETURN jsonb_build_object('status', 'DISPUTED', 'caseId', cid);
  END IF;
  RAISE EXCEPTION 'unknown action %', p_action USING ERRCODE = '22023';
END $$;

/*
 * Discrepancy case actions. Seller: COMMENT, ADD_EVIDENCE, SELLER_REJECT, SELLER_CREDIT_NOTE, SELLER_CANCEL.
 * Buyer: COMMENT, ADD_EVIDENCE, BUYER_REOPEN, BUYER_WITHDRAW, BUYER_ACCEPT_RESOLUTION.
 * The seller's original invoice is never edited: a credit note is a separate, additive document, and
 * cancellation changes only the invoice status (contents preserved).
 */
CREATE FUNCTION case_action(p_case UUID, p_action TEXT, p_payload jsonb DEFAULT '{}') RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  c record; dc discrepancy_cases; st shared_transactions; side TEXT; note TEXT := btrim(COALESCE(p_payload->>'note', ''));
  ev_id UUID; nxt "CaseStatus"; inv record; ct BIGINT; cc BIGINT; cs BIGINT; ci BIGINT; amt BIGINT; other_org UUID; inv_no TEXT;
  saved_org TEXT := current_setting('app.org_id', true); saved_mode TEXT := current_setting('app.access_mode', true); item jsonb;
BEGIN
  SELECT * INTO c FROM _caller();
  SELECT * INTO dc FROM discrepancy_cases WHERE id = p_case FOR UPDATE;
  IF dc IS NULL THEN RAISE EXCEPTION 'case not found' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO st FROM shared_transactions WHERE id = dc."sharedTransactionId" FOR UPDATE;
  side := _side(st, c.uid, c.oid, c.role, c.mode, c.persona);
  inv_no := st.snapshot->>'invoiceNumber';
  IF dc.status IN ('RESOLVED', 'WITHDRAWN') THEN RAISE EXCEPTION 'case is closed' USING ERRCODE = '23514'; END IF;
  other_org := CASE WHEN side = 'SELLER' THEN st."buyerOrgId" ELSE st."sellerOrgId" END;

  IF p_action = 'COMMENT' THEN
    IF length(note) < 1 OR length(note) > 4000 THEN RAISE EXCEPTION 'comment must be 1-4000 characters' USING ERRCODE = '22023'; END IF;
    INSERT INTO discrepancy_events ("caseId", "sharedTransactionId", "sellerOrgId", "buyerOrgId", "buyerUserId", "actorUserId", "actorSide", kind, body)
    VALUES (dc.id, st.id, st."sellerOrgId", st."buyerOrgId", st."buyerUserId", c.uid, side::"PartyRole", 'COMMENT', note) RETURNING id INTO ev_id;
    RETURN jsonb_build_object('eventId', ev_id, 'status', dc.status);

  ELSIF p_action = 'ADD_EVIDENCE' THEN
    item := p_payload->'evidence';
    IF item IS NULL OR jsonb_typeof(item) <> 'object' OR length(btrim(COALESCE(item->>'label', ''))) < 1 THEN RAISE EXCEPTION 'evidence needs a label' USING ERRCODE = '22023'; END IF;
    item := item || jsonb_build_object('addedBy', c.uid, 'side', side, 'addedAt', now());
    UPDATE discrepancy_cases SET evidence = evidence || jsonb_build_array(item) WHERE id = dc.id;
    INSERT INTO discrepancy_events ("caseId", "sharedTransactionId", "sellerOrgId", "buyerOrgId", "buyerUserId", "actorUserId", "actorSide", kind, body, data)
    VALUES (dc.id, st.id, st."sellerOrgId", st."buyerOrgId", st."buyerUserId", c.uid, side::"PartyRole", 'EVIDENCE', item->>'label', item) RETURNING id INTO ev_id;
    RETURN jsonb_build_object('eventId', ev_id, 'status', dc.status);
  END IF;

  IF side = 'SELLER' THEN
    IF dc.status <> 'OPEN' THEN RAISE EXCEPTION 'the seller can act only while the case is open' USING ERRCODE = '23514'; END IF;
    IF p_action = 'SELLER_REJECT' THEN
      IF length(note) < 3 THEN RAISE EXCEPTION 'explain why the original invoice stands' USING ERRCODE = '22023'; END IF;
      nxt := 'AWAITING_BUYER';
      UPDATE discrepancy_cases SET status = nxt, "responsibleParty" = 'BUYER' WHERE id = dc.id;
    ELSIF p_action = 'SELLER_CREDIT_NOTE' THEN
      ct := COALESCE((p_payload->>'taxablePaise')::bigint, 0); cc := COALESCE((p_payload->>'cgstPaise')::bigint, 0);
      cs := COALESCE((p_payload->>'sgstPaise')::bigint, 0); ci := COALESCE((p_payload->>'igstPaise')::bigint, 0);
      amt := ct + cc + cs + ci;
      IF ct < 0 OR cc < 0 OR cs < 0 OR ci < 0 OR amt <= 0 THEN RAISE EXCEPTION 'credit amounts must be non-negative and not all zero' USING ERRCODE = '22023'; END IF;
      IF st."creditTaxablePaise" + ct > (st.snapshot->>'subtotalPaise')::bigint OR st."creditCgstPaise" + cc > (st.snapshot->>'cgstPaise')::bigint
         OR st."creditSgstPaise" + cs > (st.snapshot->>'sgstPaise')::bigint OR st."creditIgstPaise" + ci > (st.snapshot->>'igstPaise')::bigint THEN
        RAISE EXCEPTION 'total credits cannot exceed the original invoice amounts per tax head' USING ERRCODE = '23514';
      END IF;
      SELECT * INTO inv FROM invoices WHERE id = st."sellerInvoiceId";
      IF inv."creditedPaise" + inv."paidPaise" + amt > inv."totalPaise" THEN
        RAISE EXCEPTION 'credit exceeds the unpaid balance; reverse payments or record a refund first' USING ERRCODE = '23514';
      END IF;
      UPDATE invoices SET "creditedPaise" = "creditedPaise" + amt, "updatedAt" = now() WHERE id = inv.id;
      UPDATE shared_transactions SET "creditTaxablePaise" = "creditTaxablePaise" + ct, "creditCgstPaise" = "creditCgstPaise" + cc,
        "creditSgstPaise" = "creditSgstPaise" + cs, "creditIgstPaise" = "creditIgstPaise" + ci WHERE id = st.id;
      nxt := 'AWAITING_BUYER';
      UPDATE discrepancy_cases SET status = nxt, "responsibleParty" = 'BUYER' WHERE id = dc.id;
      INSERT INTO discrepancy_events ("caseId", "sharedTransactionId", "sellerOrgId", "buyerOrgId", "buyerUserId", "actorUserId", "actorSide", kind, "fromStatus", "toStatus", body, data)
      VALUES (dc.id, st.id, st."sellerOrgId", st."buyerOrgId", st."buyerUserId", c.uid, 'SELLER', 'CREDIT_NOTE_ISSUED', dc.status, nxt, note,
        jsonb_build_object('taxablePaise', ct, 'cgstPaise', cc, 'sgstPaise', cs, 'igstPaise', ci, 'totalPaise', amt)) RETURNING id INTO ev_id;
      PERFORM _audit(st."sellerOrgId", 'credit_note.issued', 'discrepancy_case', dc.id, jsonb_build_object('totalPaise', amt));
      PERFORM _notify(other_org, ARRAY['OWNER', 'ACCOUNTANT'], st."buyerUserId", 'discrepancy.credit_note', 'Credit note issued',
        format('The seller issued a credit note on invoice %s. Review and accept the resolution.', inv_no), 'discrepancy_case', dc.id);
      RETURN jsonb_build_object('eventId', ev_id, 'status', nxt, 'invoiceId', st."sellerInvoiceId", 'credit', jsonb_build_object('taxablePaise', ct, 'cgstPaise', cc, 'sgstPaise', cs, 'igstPaise', ci, 'totalPaise', amt));
    ELSIF p_action = 'SELLER_CANCEL' THEN
      IF length(note) < 3 THEN RAISE EXCEPTION 'give a reason for cancelling' USING ERRCODE = '22023'; END IF;
      SELECT * INTO inv FROM invoices WHERE id = st."sellerInvoiceId";
      IF inv."paidPaise" > 0 THEN RAISE EXCEPTION 'reverse recorded payments before cancelling this invoice' USING ERRCODE = '23514'; END IF;
      UPDATE invoices SET status = 'CANCELLED', "updatedAt" = now() WHERE id = inv.id;
      UPDATE discrepancy_cases SET status = 'RESOLVED', outcome = 'INVOICE_CANCELLED', "resolvedBy" = c.uid, "resolvedAt" = now() WHERE id = dc.id;
      UPDATE shared_transactions SET status = 'CANCELLED' WHERE id = st.id;
      PERFORM _set_txn_status(st."sellerOrgId", st."sellerTransactionId", 'CANCELLED');
      PERFORM _set_txn_status(st."buyerOrgId", st."buyerTransactionId", 'CANCELLED');
      INSERT INTO discrepancy_events ("caseId", "sharedTransactionId", "sellerOrgId", "buyerOrgId", "buyerUserId", "actorUserId", "actorSide", kind, "fromStatus", "toStatus", body)
      VALUES (dc.id, st.id, st."sellerOrgId", st."buyerOrgId", st."buyerUserId", c.uid, 'SELLER', 'INVOICE_CANCELLED', dc.status, 'RESOLVED', note) RETURNING id INTO ev_id;
      PERFORM _audit(st."sellerOrgId", 'invoice.cancelled_after_dispute', 'invoice', st."sellerInvoiceId", NULL);
      PERFORM _notify(other_org, ARRAY['OWNER', 'ACCOUNTANT'], st."buyerUserId", 'discrepancy.resolved', 'Invoice cancelled',
        format('The seller cancelled invoice %s after your dispute.', inv_no), 'discrepancy_case', dc.id);
      RETURN jsonb_build_object('eventId', ev_id, 'status', 'RESOLVED', 'outcome', 'INVOICE_CANCELLED', 'invoiceId', st."sellerInvoiceId");
    ELSE
      RAISE EXCEPTION 'action % is not available to the seller', p_action USING ERRCODE = '42501';
    END IF;
    INSERT INTO discrepancy_events ("caseId", "sharedTransactionId", "sellerOrgId", "buyerOrgId", "buyerUserId", "actorUserId", "actorSide", kind, "fromStatus", "toStatus", body)
    VALUES (dc.id, st.id, st."sellerOrgId", st."buyerOrgId", st."buyerUserId", c.uid, 'SELLER', 'SELLER_REJECTED', dc.status, nxt, note) RETURNING id INTO ev_id;
    PERFORM _notify(other_org, ARRAY['OWNER', 'ACCOUNTANT'], st."buyerUserId", 'discrepancy.updated', 'Dispute updated',
      format('The seller kept invoice %s unchanged. Review their response.', inv_no), 'discrepancy_case', dc.id);
    RETURN jsonb_build_object('eventId', ev_id, 'status', nxt);
  END IF;

  -- Buyer actions
  IF p_action = 'BUYER_REOPEN' THEN
    IF dc.status <> 'AWAITING_BUYER' THEN RAISE EXCEPTION 'nothing to reopen' USING ERRCODE = '23514'; END IF;
    IF length(note) < 3 THEN RAISE EXCEPTION 'explain what is still wrong' USING ERRCODE = '22023'; END IF;
    UPDATE discrepancy_cases SET status = 'OPEN', "responsibleParty" = 'SELLER' WHERE id = dc.id;
    INSERT INTO discrepancy_events ("caseId", "sharedTransactionId", "sellerOrgId", "buyerOrgId", "buyerUserId", "actorUserId", "actorSide", kind, "fromStatus", "toStatus", body)
    VALUES (dc.id, st.id, st."sellerOrgId", st."buyerOrgId", st."buyerUserId", c.uid, 'BUYER', 'BUYER_REOPENED', dc.status, 'OPEN', note) RETURNING id INTO ev_id;
    PERFORM _notify(st."sellerOrgId", ARRAY['OWNER', 'ACCOUNTANT'], NULL, 'discrepancy.updated', 'Dispute reopened', format('The buyer reopened the dispute on invoice %s.', inv_no), 'discrepancy_case', dc.id);
    RETURN jsonb_build_object('eventId', ev_id, 'status', 'OPEN');
  ELSIF p_action = 'BUYER_WITHDRAW' THEN
    UPDATE discrepancy_cases SET status = 'WITHDRAWN', "resolvedBy" = c.uid, "resolvedAt" = now() WHERE id = dc.id;
    UPDATE shared_transactions SET status = 'PENDING_BUYER' WHERE id = st.id;
    PERFORM _set_txn_status(st."sellerOrgId", st."sellerTransactionId", 'PENDING');
    PERFORM _set_txn_status(st."buyerOrgId", st."buyerTransactionId", 'PENDING');
    INSERT INTO discrepancy_events ("caseId", "sharedTransactionId", "sellerOrgId", "buyerOrgId", "buyerUserId", "actorUserId", "actorSide", kind, "fromStatus", "toStatus", body)
    VALUES (dc.id, st.id, st."sellerOrgId", st."buyerOrgId", st."buyerUserId", c.uid, 'BUYER', 'BUYER_WITHDREW', dc.status, 'WITHDRAWN', NULLIF(note, '')) RETURNING id INTO ev_id;
    PERFORM _notify(st."sellerOrgId", ARRAY['OWNER', 'ACCOUNTANT'], NULL, 'discrepancy.resolved', 'Dispute withdrawn', format('The buyer withdrew the dispute on invoice %s.', inv_no), 'discrepancy_case', dc.id);
    RETURN jsonb_build_object('eventId', ev_id, 'status', 'WITHDRAWN', 'sharedStatus', 'PENDING_BUYER');
  ELSIF p_action = 'BUYER_ACCEPT_RESOLUTION' THEN
    IF dc.status <> 'AWAITING_BUYER' THEN RAISE EXCEPTION 'the seller has not responded yet' USING ERRCODE = '23514'; END IF;
    UPDATE discrepancy_cases SET status = 'RESOLVED',
      outcome = CASE WHEN EXISTS (SELECT 1 FROM discrepancy_events WHERE "caseId" = dc.id AND kind = 'CREDIT_NOTE_ISSUED') THEN 'CREDIT_NOTE'::"CaseOutcome" ELSE 'ORIGINAL_UPHELD'::"CaseOutcome" END,
      "resolvedBy" = c.uid, "resolvedAt" = now() WHERE id = dc.id RETURNING * INTO dc;
    UPDATE shared_transactions SET status = 'ACCEPTED', "acceptedBy" = c.uid, "acceptedAt" = now() WHERE id = st.id RETURNING * INTO st;
    PERFORM _set_txn_status(st."sellerOrgId", st."sellerTransactionId", 'CONFIRMED');
    PERFORM _set_txn_status(st."buyerOrgId", st."buyerTransactionId", 'CONFIRMED');
    INSERT INTO discrepancy_events ("caseId", "sharedTransactionId", "sellerOrgId", "buyerOrgId", "buyerUserId", "actorUserId", "actorSide", kind, "fromStatus", "toStatus", body, data)
    VALUES (dc.id, st.id, st."sellerOrgId", st."buyerOrgId", st."buyerUserId", c.uid, 'BUYER', 'RESOLUTION_ACCEPTED', 'AWAITING_BUYER', 'RESOLVED', NULLIF(note, ''), jsonb_build_object('outcome', dc.outcome)) RETURNING id INTO ev_id;
    PERFORM _audit(st."buyerOrgId", 'shared_transaction.accepted', 'shared_transaction', st.id, jsonb_build_object('viaCase', dc.id, 'outcome', dc.outcome));
    PERFORM _notify(st."sellerOrgId", ARRAY['OWNER', 'ACCOUNTANT'], NULL, 'discrepancy.resolved', 'Dispute resolved', format('The buyer accepted the resolution for invoice %s.', inv_no), 'discrepancy_case', dc.id);
    RETURN jsonb_build_object('eventId', ev_id, 'status', 'RESOLVED', 'outcome', dc.outcome, 'sharedStatus', 'ACCEPTED',
      'buyerTransactionId', st."buyerTransactionId", 'snapshot', st.snapshot, 'credits', _credits(st.id), 'acceptedBy', st."acceptedBy", 'acceptedAt', st."acceptedAt");
  END IF;
  RAISE EXCEPTION 'action % is not available to the buyer', p_action USING ERRCODE = '42501';
END $$;

REVOKE ALL ON FUNCTION _set_ctx(UUID, TEXT), _caller(), _notify(UUID, TEXT[], UUID, TEXT, TEXT, TEXT, TEXT, UUID), _audit(UUID, TEXT, TEXT, UUID, jsonb),
  _set_txn_status(UUID, UUID, TEXT), _credits(UUID), _side(shared_transactions, UUID, UUID, TEXT, TEXT, TEXT), sync_business_directory() FROM PUBLIC;
REVOKE ALL ON FUNCTION find_business_by_gstin(TEXT), share_invoice(UUID, BOOLEAN), respond_shared(UUID, TEXT, TEXT, jsonb), case_action(UUID, TEXT, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION find_business_by_gstin(TEXT), share_invoice(UUID, BOOLEAN), respond_shared(UUID, TEXT, TEXT, jsonb), case_action(UUID, TEXT, jsonb) TO acculedger_app;
GRANT EXECUTE ON FUNCTION app_is_participant(UUID, UUID, UUID) TO acculedger_app;
