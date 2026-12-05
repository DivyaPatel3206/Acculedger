-- Day 5: HSN/SAC master + search, GSTIN verification history, payment lifecycle (orders, webhooks, cheques, cash),
-- payment reminders.
--
-- Cross-organization / system access patterns used here (see docs/rls-design.md):
--  * Lookup tables with NO grants to the app role (payment_order_index), read only inside SECURITY DEFINER functions.
--  * System-scan tables with RLS ENABLED but NOT FORCED (provider_webhook_events, reminder_settings): the app role is
--    subject to tenant policies, the owner-run SECURITY DEFINER functions can scan across organizations.
--  * New enum values are used only inside plpgsql bodies (resolved at first call), never in DDL of this migration.

CREATE EXTENSION IF NOT EXISTS pg_trgm; -- trusted extension (PG13+): the database owner may create it

ALTER TYPE "PaymentStatus" ADD VALUE IF NOT EXISTS 'EXPIRED';
ALTER TYPE "ReminderStatus" ADD VALUE IF NOT EXISTS 'SCHEDULED';
ALTER TYPE "ReminderStatus" ADD VALUE IF NOT EXISTS 'SKIPPED';
ALTER TYPE "ReminderStatus" ADD VALUE IF NOT EXISTS 'FAILED';

-- System actor for scheduled jobs and verified webhooks (not a login; never has a membership).
CREATE FUNCTION app_system_user() RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT '00000000-0000-0000-0000-000000000000'::uuid $$;
GRANT EXECUTE ON FUNCTION app_system_user() TO acculedger_app;

-- Day 4's _side() raised 42501 for everyone. With a superuser migration owner, SECURITY DEFINER functions bypass RLS,
-- so a non-participant could tell a row exists. Non-participants now get the same "not found" (P0002) under any owner.
CREATE OR REPLACE FUNCTION _side(st shared_transactions, c_uid UUID, c_oid UUID, c_role TEXT, c_mode TEXT, c_persona TEXT) RETURNS TEXT LANGUAGE plpgsql AS $$
BEGIN
  IF NOT (c_oid IS NOT NULL AND (c_oid = st."sellerOrgId" OR c_oid = st."buyerOrgId")) AND NOT (st."buyerUserId" IS NOT NULL AND c_uid = st."buyerUserId") THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF c_mode = 'member' AND c_oid = st."sellerOrgId" AND c_role IN ('OWNER', 'ACCOUNTANT') THEN RETURN 'SELLER'; END IF;
  IF c_mode = 'member' AND c_oid = st."buyerOrgId" AND c_role IN ('OWNER', 'ACCOUNTANT') THEN RETURN 'BUYER'; END IF;
  IF st."buyerUserId" IS NOT NULL AND c_uid = st."buyerUserId" AND c_persona = 'CUSTOMER' THEN RETURN 'BUYER'; END IF;
  RAISE EXCEPTION 'not a party to this transaction' USING ERRCODE = '42501';
END $$;
REVOKE ALL ON FUNCTION _side(shared_transactions, UUID, UUID, TEXT, TEXT, TEXT) FROM PUBLIC;

-- ───────────── HSN / SAC master ─────────────
CREATE TABLE hsn_import_batches (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source            TEXT NOT NULL,            -- e.g. "GST portal HSN/SAC master (downloaded file)"
  "sourceReference" TEXT,                     -- URL / notification number / file name as published
  "versionLabel"    TEXT NOT NULL,
  "fileSha256"      TEXT NOT NULL UNIQUE,     -- the same file cannot be imported twice
  "effectiveFrom"   DATE,
  "isSample"        BOOLEAN NOT NULL DEFAULT false,
  status            TEXT NOT NULL DEFAULT 'STAGED' CHECK (status IN ('STAGED', 'APPLIED', 'FAILED')),
  "rowCount"        INTEGER NOT NULL DEFAULT 0,
  inserted          INTEGER NOT NULL DEFAULT 0,
  updated           INTEGER NOT NULL DEFAULT 0,
  retired           INTEGER NOT NULL DEFAULT 0,
  unchanged         INTEGER NOT NULL DEFAULT 0,
  "importedBy"      TEXT NOT NULL,
  "createdAt"       TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "appliedAt"       TIMESTAMPTZ(6)
);
CREATE TABLE hsn_import_staging (
  "batchId"       UUID NOT NULL REFERENCES hsn_import_batches(id) ON DELETE CASCADE,
  code            TEXT NOT NULL CHECK (code ~ '^[0-9]{2,8}$'),
  description     TEXT NOT NULL CHECK (length(btrim(description)) > 0),
  kind            TEXT NOT NULL CHECK (kind IN ('HSN', 'SAC')),
  "gstRateBp"     INTEGER CHECK ("gstRateBp" IS NULL OR "gstRateBp" BETWEEN 0 AND 10000),
  "effectiveFrom" DATE,
  "effectiveTo"   DATE,
  PRIMARY KEY ("batchId", code)
);
ALTER TABLE hsn_codes
  ALTER COLUMN "gstRateBp" DROP NOT NULL,       -- the HSN master does not carry rates; rates come from notifications
  ADD COLUMN chapter TEXT,
  ADD COLUMN "effectiveFrom" DATE,
  ADD COLUMN "effectiveTo" DATE,
  ADD COLUMN status TEXT NOT NULL DEFAULT 'ACTIVE',
  ADD COLUMN "sourceBatchId" UUID REFERENCES hsn_import_batches(id),
  ADD COLUMN "rateSource" TEXT,
  ADD COLUMN "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  ADD COLUMN search TSVECTOR GENERATED ALWAYS AS (to_tsvector('english', code || ' ' || description)) STORED;
ALTER TABLE hsn_codes ADD CONSTRAINT hsn_codes_status_valid CHECK (status IN ('ACTIVE', 'RETIRED'));
ALTER TABLE hsn_codes ADD CONSTRAINT hsn_codes_code_format CHECK (code ~ '^[0-9]{2,8}$') NOT VALID;
CREATE INDEX hsn_codes_search_idx ON hsn_codes USING GIN (search);
CREATE INDEX hsn_codes_desc_trgm_idx ON hsn_codes USING GIN (lower(description) gin_trgm_ops);
CREATE INDEX hsn_codes_code_prefix_idx ON hsn_codes (code text_pattern_ops);

CREATE TABLE hsn_code_changes (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code        TEXT NOT NULL,
  "batchId"   UUID NOT NULL REFERENCES hsn_import_batches(id),
  change      TEXT NOT NULL CHECK (change IN ('ADDED', 'DESCRIPTION_CHANGED', 'KIND_CHANGED', 'RATE_CHANGED', 'RETIRED', 'REACTIVATED')),
  "oldValue"  JSONB,
  "newValue"  JSONB,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now()
);
CREATE INDEX hsn_code_changes_code_idx ON hsn_code_changes (code, "createdAt");
CREATE TRIGGER hsn_code_changes_append_only BEFORE UPDATE OR DELETE ON hsn_code_changes FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

/*
 * Applies a staged import. Owner-only (run by scripts/import-hsn.ts with the migration connection).
 * New codes are added, changed descriptions/kinds/rates are updated with a change row, retired codes are
 * re-activated, and (when p_retire_missing) active codes absent from the file are RETIRED, never deleted, so
 * products and past invoices keep resolving.
 */
CREATE FUNCTION hsn_apply_import(p_batch UUID, p_retire_missing BOOLEAN DEFAULT false) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE b hsn_import_batches; ins INT := 0; upd INT := 0; ret INT := 0; same INT := 0; r record; h hsn_codes;
BEGIN
  SELECT * INTO b FROM hsn_import_batches WHERE id = p_batch FOR UPDATE;
  IF b IS NULL THEN RAISE EXCEPTION 'batch not found'; END IF;
  IF b.status <> 'STAGED' THEN RAISE EXCEPTION 'batch % is %', p_batch, b.status; END IF;
  FOR r IN SELECT * FROM hsn_import_staging WHERE "batchId" = p_batch ORDER BY code LOOP
    SELECT * INTO h FROM hsn_codes WHERE code = r.code FOR UPDATE;
    IF h IS NULL THEN
      INSERT INTO hsn_codes (code, description, kind, "gstRateBp", chapter, "effectiveFrom", "effectiveTo", status, "sourceBatchId", "rateSource")
      VALUES (r.code, btrim(r.description), r.kind, r."gstRateBp", left(r.code, 2), COALESCE(r."effectiveFrom", b."effectiveFrom"), r."effectiveTo", 'ACTIVE', p_batch,
              CASE WHEN r."gstRateBp" IS NULL THEN NULL ELSE b.source END);
      INSERT INTO hsn_code_changes (code, "batchId", change, "newValue") VALUES (r.code, p_batch, 'ADDED', jsonb_build_object('description', r.description, 'kind', r.kind));
      ins := ins + 1;
    ELSE
      IF h.status = 'RETIRED' THEN
        INSERT INTO hsn_code_changes (code, "batchId", change, "oldValue") VALUES (r.code, p_batch, 'REACTIVATED', jsonb_build_object('effectiveTo', h."effectiveTo"));
      END IF;
      IF h.description IS DISTINCT FROM btrim(r.description) THEN
        INSERT INTO hsn_code_changes (code, "batchId", change, "oldValue", "newValue") VALUES (r.code, p_batch, 'DESCRIPTION_CHANGED', to_jsonb(h.description), to_jsonb(btrim(r.description)));
      END IF;
      IF h.kind IS DISTINCT FROM r.kind THEN
        INSERT INTO hsn_code_changes (code, "batchId", change, "oldValue", "newValue") VALUES (r.code, p_batch, 'KIND_CHANGED', to_jsonb(h.kind), to_jsonb(r.kind));
      END IF;
      IF r."gstRateBp" IS NOT NULL AND h."gstRateBp" IS DISTINCT FROM r."gstRateBp" THEN
        INSERT INTO hsn_code_changes (code, "batchId", change, "oldValue", "newValue") VALUES (r.code, p_batch, 'RATE_CHANGED', to_jsonb(h."gstRateBp"), to_jsonb(r."gstRateBp"));
      END IF;
      IF h.status = 'RETIRED' OR h.description IS DISTINCT FROM btrim(r.description) OR h.kind IS DISTINCT FROM r.kind
         OR (r."gstRateBp" IS NOT NULL AND h."gstRateBp" IS DISTINCT FROM r."gstRateBp") THEN
        UPDATE hsn_codes SET description = btrim(r.description), kind = r.kind, status = 'ACTIVE', "effectiveTo" = r."effectiveTo",
          "gstRateBp" = COALESCE(r."gstRateBp", "gstRateBp"), "rateSource" = CASE WHEN r."gstRateBp" IS NULL THEN "rateSource" ELSE b.source END,
          "sourceBatchId" = p_batch, "updatedAt" = now() WHERE id = h.id;
        upd := upd + 1;
      ELSE
        same := same + 1;
      END IF;
    END IF;
  END LOOP;
  IF p_retire_missing THEN
    FOR h IN SELECT * FROM hsn_codes c WHERE c.status = 'ACTIVE'
        AND NOT EXISTS (SELECT 1 FROM hsn_import_staging s WHERE s."batchId" = p_batch AND s.code = c.code) FOR UPDATE LOOP
      UPDATE hsn_codes SET status = 'RETIRED', "effectiveTo" = COALESCE(b."effectiveFrom", current_date) - 1, "updatedAt" = now() WHERE id = h.id;
      INSERT INTO hsn_code_changes (code, "batchId", change, "oldValue") VALUES (h.code, p_batch, 'RETIRED', jsonb_build_object('description', h.description));
      ret := ret + 1;
    END LOOP;
  END IF;
  UPDATE hsn_import_batches SET status = 'APPLIED', "appliedAt" = now(), "rowCount" = ins + upd + same, inserted = ins, updated = upd, retired = ret, unchanged = same WHERE id = p_batch;
  RETURN jsonb_build_object('inserted', ins, 'updated', upd, 'retired', ret, 'unchanged', same);
END $$;
REVOKE ALL ON FUNCTION hsn_apply_import(UUID, BOOLEAN) FROM PUBLIC;
REVOKE ALL ON hsn_import_batches, hsn_import_staging, hsn_code_changes FROM acculedger_app;
GRANT SELECT ON hsn_import_batches, hsn_code_changes TO acculedger_app;

/*
 * Candidate retrieval: full-text (english) + trigram word similarity on the description, plus code prefix for numeric
 * queries. Only ACTIVE codes. Returns at most 25 rows. Scores are relative evidence, not probabilities.
 */
CREATE FUNCTION hsn_search(q TEXT, lim INTEGER DEFAULT 10)
RETURNS TABLE (id UUID, code TEXT, description TEXT, kind TEXT, "gstRateBp" INTEGER, "textRank" REAL, "wordSimilarity" REAL, "codeMatch" BOOLEAN, score REAL)
LANGUAGE sql STABLE AS $$
  WITH p AS (
    SELECT websearch_to_tsquery('english', COALESCE(q, '')) AS tq, lower(btrim(COALESCE(q, ''))) AS lq,
           CASE WHEN btrim(COALESCE(q, '')) ~ '^[0-9]{2,8}$' THEN btrim(q) END AS digits,
           ARRAY(SELECT w FROM regexp_split_to_table(lower(COALESCE(q, '')), '[^a-z0-9]+') w WHERE length(w) >= 3 LIMIT 8) AS words),
  c AS (
    SELECT h.*, ts_rank(h.search, p.tq) AS tr,
           COALESCE((SELECT avg(word_similarity(w, lower(h.description))) FROM unnest(p.words) w), 0) AS ws,
           (p.digits IS NOT NULL AND h.code LIKE p.digits || '%') AS cm
    FROM hsn_codes h, p
    WHERE h.status = 'ACTIVE' AND length(p.lq) >= 2
      AND (h.search @@ p.tq
           OR EXISTS (SELECT 1 FROM unnest(p.words) w WHERE w <% lower(h.description)) -- per-word trigram: tolerates typos
           OR (p.digits IS NOT NULL AND h.code LIKE p.digits || '%')))
  SELECT c.id, c.code, c.description, c.kind, c."gstRateBp", c.tr::real, c.ws::real, c.cm,
         (c.tr * 2 + c.ws + CASE WHEN c.cm THEN 1 ELSE 0 END)::real AS score
  FROM c
  ORDER BY score DESC, c.code
  LIMIT least(greatest(COALESCE(lim, 10), 1), 25)
$$;
GRANT EXECUTE ON FUNCTION hsn_search(TEXT, INTEGER) TO acculedger_app;

-- Suggestions: evidence is stored with every suggestion; the suggested code must be one of the retrieved candidates.
ALTER TABLE hsn_suggestions
  ALTER COLUMN "hsnCodeId" DROP NOT NULL,
  ADD COLUMN query TEXT,
  ADD COLUMN candidates JSONB NOT NULL DEFAULT '[]',
  ADD COLUMN rationale TEXT,
  ADD COLUMN model TEXT,
  ADD COLUMN "promptVersion" TEXT,
  ADD COLUMN "errorCode" TEXT,
  ADD COLUMN uncertain BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "confirmedCodeId" UUID REFERENCES hsn_codes(id),
  ADD COLUMN "decidedAt" TIMESTAMPTZ(6);
CREATE FUNCTION guard_hsn_suggestion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."hsnCodeId" IS NOT NULL AND NOT (NEW.candidates @> jsonb_build_array(jsonb_build_object('id', NEW."hsnCodeId"::text))) THEN
    RAISE EXCEPTION 'suggested HSN code is not one of the retrieved candidates' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW."hsnCodeId" IS DISTINCT FROM OLD."hsnCodeId" OR NEW.candidates IS DISTINCT FROM OLD.candidates
     OR NEW.confidence IS DISTINCT FROM OLD.confidence OR NEW.rationale IS DISTINCT FROM OLD.rationale OR NEW.source IS DISTINCT FROM OLD.source) THEN
    RAISE EXCEPTION 'suggestion evidence is immutable; only the human decision may change' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status <> 'PENDING' THEN RAISE EXCEPTION 'suggestion already decided' USING ERRCODE = '23514'; END IF;
  IF NEW.status IN ('ACCEPTED', 'CORRECTED') AND (NEW."confirmedCodeId" IS NULL OR NEW."decidedBy" IS NULL) THEN
    RAISE EXCEPTION 'a confirmed HSN needs the chosen code and the person who chose it' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER hsn_suggestions_guard BEFORE INSERT OR UPDATE ON hsn_suggestions FOR EACH ROW EXECUTE FUNCTION guard_hsn_suggestion();

ALTER TABLE products ADD COLUMN "hsnConfirmedBy" UUID, ADD COLUMN "hsnConfirmedAt" TIMESTAMPTZ(6);

-- ───────────── GSTIN verification history ─────────────
ALTER TABLE gstin_verifications
  ADD COLUMN "providerReference" TEXT,
  ADD COLUMN "expiresAt" TIMESTAMPTZ(6),
  ADD COLUMN "formatValid" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "checksumValid" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "registrationStatus" TEXT,
  ADD COLUMN "legalName" TEXT,
  ADD COLUMN "errorCode" TEXT,
  ADD COLUMN "subjectType" TEXT NOT NULL DEFAULT 'ADHOC';
ALTER TABLE gstin_verifications ADD CONSTRAINT gstin_verifications_subject_valid CHECK ("subjectType" IN ('OWN_PROFILE', 'CUSTOMER', 'SUPPLIER', 'ADHOC'));
-- Only a real, non-mock provider with a reference can produce PROVIDER_VERIFIED.
ALTER TABLE gstin_verifications ADD CONSTRAINT gstin_verifications_official_requires_provider CHECK (
  outcome <> 'PROVIDER_VERIFIED' OR ("isMock" = false AND provider NOT IN ('mock', 'local-format', 'none') AND "providerReference" IS NOT NULL));
ALTER TABLE gstin_verifications ADD CONSTRAINT gstin_verifications_mock_labelled CHECK (provider <> 'mock' OR "isMock");
CREATE INDEX gstin_verifications_recent_idx ON gstin_verifications ("orgId", gstin, "checkedAt" DESC);
CREATE TRIGGER gstin_verifications_append_only BEFORE UPDATE OR DELETE ON gstin_verifications FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- ───────────── Payments lifecycle ─────────────
ALTER TABLE payments
  ADD COLUMN currency TEXT NOT NULL DEFAULT 'INR',
  ADD COLUMN "settledAt" TIMESTAMPTZ(6),
  ADD COLUMN "failureCode" TEXT,
  ADD COLUMN "failureReason" TEXT,
  ADD COLUMN "expiresAt" TIMESTAMPTZ(6),
  ADD COLUMN "callbackVerifiedAt" TIMESTAMPTZ(6),
  ADD COLUMN "sharedTransactionId" UUID REFERENCES shared_transactions(id),
  ADD COLUMN "payerOrgId" UUID REFERENCES organizations(id),
  ADD COLUMN "counterpartPaymentId" UUID UNIQUE,
  ADD COLUMN "unappliedPaise" BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN reconciliation TEXT NOT NULL DEFAULT 'OK',
  ADD COLUMN "reconciliationNote" TEXT,
  ADD COLUMN evidence TEXT,
  ADD COLUMN "confirmedBy" UUID,
  ADD COLUMN "confirmedAt" TIMESTAMPTZ(6),
  ADD COLUMN "lastSyncedAt" TIMESTAMPTZ(6),
  ADD COLUMN "syncAttempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "checkoutMode" TEXT;
ALTER TABLE payments ADD CONSTRAINT payments_currency_inr CHECK (currency = 'INR');
ALTER TABLE payments ADD CONSTRAINT payments_reconciliation_valid CHECK (reconciliation IN ('OK', 'NEEDS_REVIEW', 'RESOLVED'));
ALTER TABLE payments ADD CONSTRAINT payments_unapplied_valid CHECK ("unappliedPaise" >= 0 AND "unappliedPaise" <= "amountPaise");
ALTER TABLE payments ADD CONSTRAINT payments_checkout_mode_valid CHECK ("checkoutMode" IS NULL OR "checkoutMode" IN ('TEST', 'LIVE', 'SIMULATED'));
-- Cards and netbanking only through hosted provider checkout (no card data is ever handled here).
ALTER TABLE payments ADD CONSTRAINT payments_hosted_methods CHECK (method NOT IN ('CARD', 'NETBANKING') OR (provider IS NOT NULL AND NOT "isManual")) NOT VALID;
-- Manual cash needs evidence and a confirming person (new rows; Day 4 rows predate the rule).
ALTER TABLE payments ADD CONSTRAINT payments_cash_evidence CHECK (method <> 'CASH' OR NOT "isManual" OR (evidence IS NOT NULL AND "confirmedBy" IS NOT NULL AND "confirmedAt" IS NOT NULL)) NOT VALID;
CREATE UNIQUE INDEX payments_provider_order_key ON payments (provider, "providerOrderId") WHERE "providerOrderId" IS NOT NULL;
CREATE INDEX payments_inflight_idx ON payments ("orgId", "invoiceId", status);

-- Lifecycle transitions (mirrors src/server/payments/payment-state.ts).
CREATE FUNCTION guard_payment() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE o TEXT := OLD.status::text; n TEXT := NEW.status::text;
BEGIN
  IF NEW."amountPaise" IS DISTINCT FROM OLD."amountPaise" OR NEW."invoiceId" IS DISTINCT FROM OLD."invoiceId" OR NEW."orgId" IS DISTINCT FROM OLD."orgId"
     OR NEW.method IS DISTINCT FROM OLD.method OR NEW.direction IS DISTINCT FROM OLD.direction OR NEW.currency IS DISTINCT FROM OLD.currency
     OR NEW.provider IS DISTINCT FROM OLD.provider OR (OLD."providerOrderId" IS NOT NULL AND NEW."providerOrderId" IS DISTINCT FROM OLD."providerOrderId")
     OR (o IN ('CAPTURED', 'REFUNDED', 'REVERSED') AND NEW."providerPaymentId" IS DISTINCT FROM OLD."providerPaymentId") THEN
    RAISE EXCEPTION 'payment amount, invoice, method and provider references are immutable' USING ERRCODE = '42501';
  END IF;
  IF o <> n AND NOT (
       (o = 'PENDING' AND n IN ('AUTHORIZED', 'CAPTURED', 'FAILED', 'EXPIRED'))
    OR (o = 'AUTHORIZED' AND n IN ('CAPTURED', 'FAILED', 'EXPIRED'))
    OR (o IN ('FAILED', 'EXPIRED') AND n IN ('AUTHORIZED', 'CAPTURED') AND NEW.provider IS NOT NULL) -- retry / late capture on the same provider order
    OR (o = 'CAPTURED' AND n IN ('REFUNDED', 'REVERSED'))
    OR (o = 'MANUALLY_RECORDED' AND n = 'REVERSED')) THEN
    RAISE EXCEPTION 'invalid payment transition % -> %', o, n USING ERRCODE = '23514';
  END IF;
  IF n = 'CAPTURED' AND o <> 'CAPTURED' AND NEW."settledAt" IS NULL THEN RAISE EXCEPTION 'a captured payment needs a settlement time' USING ERRCODE = '23514'; END IF;
  IF n = 'FAILED' AND o <> 'FAILED' AND NEW."failureCode" IS NULL THEN RAISE EXCEPTION 'a failed payment needs a failure code' USING ERRCODE = '23514'; END IF;
  NEW."updatedAt" := now();
  RETURN NEW;
END $$;
CREATE TRIGGER payments_guard BEFORE UPDATE ON payments FOR EACH ROW EXECUTE FUNCTION guard_payment();
CREATE TRIGGER payments_no_delete BEFORE DELETE ON payments FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- The payer (buyer org) may read the payment it initiated on the seller's invoice.
CREATE POLICY payer_select ON payments FOR SELECT USING ("payerOrgId" = app_org_id());

-- Provider order -> org lookup for verified webhooks (no tenant context exists when they arrive). No app grants.
CREATE TABLE payment_order_index (
  provider          TEXT NOT NULL,
  "providerOrderId" TEXT NOT NULL,
  "orgId"           UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  "paymentId"       UUID NOT NULL UNIQUE,
  status            TEXT NOT NULL,
  "expiresAt"       TIMESTAMPTZ(6),
  "updatedAt"       TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, "providerOrderId")
);
REVOKE ALL ON payment_order_index FROM PUBLIC;
CREATE FUNCTION sync_payment_order_index() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.provider IS NOT NULL AND NEW."providerOrderId" IS NOT NULL THEN
    INSERT INTO payment_order_index (provider, "providerOrderId", "orgId", "paymentId", status, "expiresAt")
    VALUES (NEW.provider, NEW."providerOrderId", NEW."orgId", NEW.id, NEW.status::text, NEW."expiresAt")
    ON CONFLICT (provider, "providerOrderId") DO UPDATE SET status = EXCLUDED.status, "expiresAt" = EXCLUDED."expiresAt", "updatedAt" = now();
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER payments_order_index AFTER INSERT OR UPDATE ON payments FOR EACH ROW EXECUTE FUNCTION sync_payment_order_index();

-- Verified provider webhooks (inbox). Idempotent on (provider, providerEventId). RLS enabled, not forced (see header).
CREATE TABLE provider_webhook_events (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider            TEXT NOT NULL,
  "providerEventId"   TEXT NOT NULL,
  "eventType"         TEXT NOT NULL,
  "signatureVerified" BOOLEAN NOT NULL CHECK ("signatureVerified"), -- unverified requests are rejected before storage
  "providerOrderId"   TEXT,
  "providerPaymentId" TEXT,
  "amountPaise"       BIGINT,
  currency            TEXT,
  "orgId"             UUID REFERENCES organizations(id) ON DELETE SET NULL,
  "paymentId"         UUID,
  payload             JSONB NOT NULL,   -- allow-listed fields only (no card, VPA, contact or bank details)
  status              TEXT NOT NULL DEFAULT 'RECEIVED' CHECK (status IN ('RECEIVED', 'PROCESSING', 'PROCESSED', 'IGNORED', 'NEEDS_REVIEW', 'FAILED')),
  attempts            INTEGER NOT NULL DEFAULT 0,
  "lastError"         TEXT,
  "nextAttemptAt"     TIMESTAMPTZ(6),
  "claimedAt"         TIMESTAMPTZ(6),
  "receivedAt"        TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "processedAt"       TIMESTAMPTZ(6),
  UNIQUE (provider, "providerEventId")
);
CREATE INDEX provider_webhook_events_retry_idx ON provider_webhook_events (status, "nextAttemptAt");
CREATE INDEX provider_webhook_events_org_idx ON provider_webhook_events ("orgId", status);
ALTER TABLE provider_webhook_events ENABLE ROW LEVEL SECURITY; -- NOT forced: owner-run functions scan across orgs
CREATE POLICY tenant_select ON provider_webhook_events FOR SELECT USING ("orgId" = app_org_id());
REVOKE ALL ON provider_webhook_events FROM acculedger_app;
GRANT SELECT ON provider_webhook_events TO acculedger_app;

/* Records a signature-verified provider event exactly once and resolves its organization by provider order id. */
CREATE FUNCTION webhook_receive(p_provider TEXT, p_event_id TEXT, p_type TEXT, p_order_id TEXT, p_payment_id TEXT, p_amount BIGINT, p_currency TEXT, p_payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE ix payment_order_index; e provider_webhook_events; fresh BOOLEAN := true;
BEGIN
  IF p_provider IS NULL OR p_event_id IS NULL OR length(p_event_id) > 200 THEN RAISE EXCEPTION 'provider event id required' USING ERRCODE = '22023'; END IF;
  SELECT * INTO ix FROM payment_order_index WHERE provider = p_provider AND "providerOrderId" = p_order_id;
  INSERT INTO provider_webhook_events (provider, "providerEventId", "eventType", "signatureVerified", "providerOrderId", "providerPaymentId", "amountPaise", currency, "orgId", "paymentId", payload, status, "lastError")
  VALUES (p_provider, p_event_id, p_type, true, p_order_id, p_payment_id, p_amount, p_currency, ix."orgId", ix."paymentId", COALESCE(p_payload, '{}'),
          CASE WHEN ix IS NULL THEN 'NEEDS_REVIEW' ELSE 'RECEIVED' END, CASE WHEN ix IS NULL THEN 'UNKNOWN_ORDER' END)
  ON CONFLICT (provider, "providerEventId") DO NOTHING
  RETURNING * INTO e;
  IF e IS NULL THEN
    fresh := false;
    SELECT * INTO e FROM provider_webhook_events WHERE provider = p_provider AND "providerEventId" = p_event_id;
  END IF;
  RETURN jsonb_build_object('id', e.id, 'duplicate', NOT fresh, 'status', e.status, 'orgId', e."orgId", 'paymentId', e."paymentId");
END $$;

/* Claims one inbox event for processing (or reports why not). Reclaims stale PROCESSING claims after 5 minutes. */
CREATE FUNCTION webhook_claim(p_id UUID) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE e provider_webhook_events;
BEGIN
  UPDATE provider_webhook_events SET status = 'PROCESSING', "claimedAt" = now(), attempts = attempts + 1
  WHERE id = p_id AND (status IN ('RECEIVED', 'FAILED') OR (status = 'PROCESSING' AND "claimedAt" < now() - interval '5 minutes'))
  RETURNING * INTO e;
  IF e IS NULL THEN RETURN NULL; END IF;
  RETURN to_jsonb(e);
END $$;
CREATE FUNCTION webhook_mark(p_id UUID, p_status TEXT, p_error TEXT DEFAULT NULL) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF p_status NOT IN ('PROCESSED', 'IGNORED', 'NEEDS_REVIEW', 'FAILED') THEN RAISE EXCEPTION 'bad status' USING ERRCODE = '22023'; END IF;
  UPDATE provider_webhook_events SET status = CASE WHEN p_status = 'FAILED' AND attempts >= 5 THEN 'NEEDS_REVIEW' ELSE p_status END,
    "lastError" = left(p_error, 500), "processedAt" = CASE WHEN p_status IN ('PROCESSED', 'IGNORED') THEN now() END,
    "nextAttemptAt" = CASE WHEN p_status = 'FAILED' THEN now() + (interval '1 minute' * power(4, LEAST(attempts, 5))) END
  WHERE id = p_id;
END $$;
/* Events due for (re)processing, oldest first. */
CREATE FUNCTION webhook_due(p_limit INTEGER DEFAULT 50) RETURNS SETOF UUID LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT id FROM provider_webhook_events
  WHERE (status = 'RECEIVED' OR (status = 'FAILED' AND COALESCE("nextAttemptAt", now()) <= now()) OR (status = 'PROCESSING' AND "claimedAt" < now() - interval '5 minutes'))
  ORDER BY "receivedAt" LIMIT least(greatest(p_limit, 1), 500) $$;
/* Provider orders that may need reconciliation with the provider API: unfinished past expiry, or failed recently. */
CREATE FUNCTION payments_needing_sync(p_limit INTEGER DEFAULT 50) RETURNS TABLE ("orgId" UUID, "paymentId" UUID, provider TEXT, "providerOrderId" TEXT, status TEXT)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT "orgId", "paymentId", provider, "providerOrderId", status FROM payment_order_index
  WHERE status IN ('PENDING', 'AUTHORIZED') AND COALESCE("expiresAt", now()) <= now()
  ORDER BY "updatedAt" LIMIT least(greatest(p_limit, 1), 500) $$;
REVOKE ALL ON FUNCTION webhook_receive(TEXT, TEXT, TEXT, TEXT, TEXT, BIGINT, TEXT, jsonb), webhook_claim(UUID), webhook_mark(UUID, TEXT, TEXT), webhook_due(INTEGER), payments_needing_sync(INTEGER), sync_payment_order_index() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION webhook_receive(TEXT, TEXT, TEXT, TEXT, TEXT, BIGINT, TEXT, jsonb), webhook_claim(UUID), webhook_mark(UUID, TEXT, TEXT), webhook_due(INTEGER), payments_needing_sync(INTEGER) TO acculedger_app;

/*
 * Buyer-initiated checkout. The caller (buyer org OWNER/ACCOUNTANT, or the consumer buyer) must be the buyer on an
 * ACCEPTED shared transaction. Locks the SELLER's invoice and refuses amounts above outstanding minus in-flight
 * (unexpired PENDING/AUTHORIZED) payments, then creates the PENDING payment in the seller's books.
 */
CREATE FUNCTION create_payment_intent(p_shared UUID, p_amount BIGINT, p_method TEXT, p_provider TEXT, p_mode TEXT, p_ttl_minutes INTEGER DEFAULT 30) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c record; st shared_transactions; inv record; inflight BIGINT; open BIGINT; pid UUID;
  saved_org TEXT := current_setting('app.org_id', true); saved_mode TEXT := current_setting('app.access_mode', true);
BEGIN
  SELECT * INTO c FROM _caller();
  SELECT * INTO st FROM shared_transactions WHERE id = p_shared FOR UPDATE;
  IF st IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;
  IF _side(st, c.uid, c.oid, c.role, c.mode, c.persona) <> 'BUYER' THEN RAISE EXCEPTION 'only the buyer can pay this invoice' USING ERRCODE = '42501'; END IF;
  IF st.status <> 'ACCEPTED' THEN RAISE EXCEPTION 'accept the invoice before paying it' USING ERRCODE = '23514'; END IF;
  IF p_method NOT IN ('UPI', 'CARD', 'NETBANKING') THEN RAISE EXCEPTION 'online payments support UPI, card and netbanking' USING ERRCODE = '22023'; END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN RAISE EXCEPTION 'amount must be positive' USING ERRCODE = '22023'; END IF;
  PERFORM _set_ctx(st."sellerOrgId", 'member');
  SELECT * INTO inv FROM invoices WHERE id = st."sellerInvoiceId" FOR UPDATE;
  IF inv.status::text NOT IN ('ISSUED', 'PARTIALLY_PAID') THEN
    PERFORM set_config('app.org_id', COALESCE(saved_org, ''), true); PERFORM set_config('app.access_mode', COALESCE(saved_mode, ''), true);
    RAISE EXCEPTION 'this invoice is not open for payment' USING ERRCODE = '23514';
  END IF;
  SELECT COALESCE(sum("amountPaise"), 0) INTO inflight FROM payments
    WHERE "invoiceId" = inv.id AND status::text IN ('PENDING', 'AUTHORIZED') AND COALESCE("expiresAt", now() + interval '1 day') > now();
  open := inv."totalPaise" - inv."paidPaise" - inv."creditedPaise" - inflight;
  IF p_amount > open THEN
    PERFORM set_config('app.org_id', COALESCE(saved_org, ''), true); PERFORM set_config('app.access_mode', COALESCE(saved_mode, ''), true);
    RAISE EXCEPTION 'amount exceeds the payable balance (₹%)', to_char(GREATEST(open, 0) / 100.0, 'FM999999999990.00') USING ERRCODE = '23514';
  END IF;
  INSERT INTO payments ("orgId", "invoiceId", "transactionId", "payerUserId", "payerOrgId", "sharedTransactionId", "amountPaise", method, status, provider,
                        direction, currency, "expiresAt", "checkoutMode", "createdBy", "updatedAt")
  VALUES (st."sellerOrgId", inv.id, st."sellerTransactionId", c.uid, st."buyerOrgId", st.id, p_amount, p_method::"PaymentMethod", 'PENDING', p_provider,
          'IN', 'INR', now() + make_interval(mins => p_ttl_minutes), p_mode, c.uid, now())
  RETURNING id INTO pid;
  INSERT INTO payment_events ("orgId", "paymentId", source, "eventType", payload) VALUES (st."sellerOrgId", pid, 'system', 'intent.created', jsonb_build_object('amountPaise', p_amount, 'method', p_method));
  PERFORM _audit(st."sellerOrgId", 'payment.intent_created', 'payment', pid, jsonb_build_object('amountPaise', p_amount, 'method', p_method, 'provider', p_provider));
  PERFORM set_config('app.org_id', COALESCE(saved_org, ''), true); PERFORM set_config('app.access_mode', COALESCE(saved_mode, ''), true);
  PERFORM _audit(st."buyerOrgId", 'payment.initiated', 'shared_transaction', st.id, jsonb_build_object('amountPaise', p_amount, 'method', p_method));
  RETURN jsonb_build_object('paymentId', pid, 'sellerOrgId', st."sellerOrgId", 'invoiceNumber', inv.number, 'amountPaise', p_amount, 'expiresAt', now() + make_interval(mins => p_ttl_minutes));
END $$;

/* Buyer-side follow-ups on its own intent: attach the provider order, record a provider/timeout failure, or a verified checkout callback. */
CREATE FUNCTION payment_intent_update(p_payment UUID, p_action TEXT, p_data jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c record; p payments; saved_org TEXT := current_setting('app.org_id', true); saved_mode TEXT := current_setting('app.access_mode', true);
BEGIN
  SELECT * INTO c FROM _caller();
  SELECT * INTO p FROM payments WHERE id = p_payment; -- visible via payer_select / customer_self_select only
  IF p IS NULL OR p."createdBy" <> c.uid OR NOT (p."payerOrgId" IS NOT DISTINCT FROM c.oid OR (p."payerOrgId" IS NULL AND p."payerUserId" = c.uid)) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM _set_ctx(p."orgId", 'member');
  SELECT * INTO p FROM payments WHERE id = p_payment FOR UPDATE;
  IF p_action = 'ATTACH_ORDER' THEN
    IF p."providerOrderId" IS NOT NULL THEN RAISE EXCEPTION 'order already attached' USING ERRCODE = '23514'; END IF;
    IF (p_data->>'amountPaise')::bigint IS DISTINCT FROM p."amountPaise" OR p_data->>'currency' IS DISTINCT FROM 'INR' THEN
      RAISE EXCEPTION 'provider order amount/currency does not match the payment' USING ERRCODE = '23514';
    END IF;
    UPDATE payments SET "providerOrderId" = p_data->>'orderId' WHERE id = p.id;
    INSERT INTO payment_events ("orgId", "paymentId", source, "eventType", provider, payload) VALUES (p."orgId", p.id, 'system', 'order.created', p.provider, jsonb_build_object('orderId', p_data->>'orderId'));
  ELSIF p_action = 'PROVIDER_FAILED' THEN
    IF p.status::text <> 'PENDING' OR p."providerOrderId" IS NOT NULL THEN RAISE EXCEPTION 'only a payment without a provider order can fail here' USING ERRCODE = '23514'; END IF;
    UPDATE payments SET status = 'FAILED', "failureCode" = COALESCE(p_data->>'code', 'PROVIDER_ERROR'), "failureReason" = left(p_data->>'reason', 300) WHERE id = p.id;
    INSERT INTO payment_events ("orgId", "paymentId", source, "eventType", provider, payload) VALUES (p."orgId", p.id, 'system', 'order.failed', p.provider, jsonb_build_object('code', p_data->>'code'));
  ELSIF p_action = 'CALLBACK_VERIFIED' THEN
    -- A verified browser callback is recorded but does NOT change the payment status or the invoice.
    IF p."providerOrderId" IS DISTINCT FROM p_data->>'orderId' THEN RAISE EXCEPTION 'callback order does not match' USING ERRCODE = '23514'; END IF;
    UPDATE payments SET "callbackVerifiedAt" = now(), "providerPaymentId" = CASE WHEN status::text IN ('PENDING', 'AUTHORIZED', 'FAILED', 'EXPIRED') THEN p_data->>'paymentId' ELSE "providerPaymentId" END WHERE id = p.id;
    INSERT INTO payment_events ("orgId", "paymentId", source, "eventType", provider, "signatureVerified", payload) VALUES (p."orgId", p.id, 'callback', 'checkout.callback', p.provider, true, jsonb_build_object('paymentId', p_data->>'paymentId'));
  ELSE
    RAISE EXCEPTION 'unknown action' USING ERRCODE = '22023';
  END IF;
  PERFORM set_config('app.org_id', COALESCE(saved_org, ''), true); PERFORM set_config('app.access_mode', COALESCE(saved_mode, ''), true);
  RETURN jsonb_build_object('paymentId', p.id, 'orgId', p."orgId");
END $$;

/* Fixed-text payment notifications to the seller (OWNER/ACCOUNTANT) and the payer side. Caller must be in the payment's org. */
CREATE FUNCTION payment_notify(p_payment UUID, p_kind TEXT) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c record; p payments; inv_no TEXT; amt TEXT; t TEXT; b TEXT;
BEGIN
  SELECT * INTO c FROM _caller();
  SELECT * INTO p FROM payments WHERE id = p_payment;
  IF p IS NULL OR c.oid IS DISTINCT FROM p."orgId" OR c.mode <> 'member' THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;
  SELECT number INTO inv_no FROM invoices WHERE id = p."invoiceId";
  amt := '₹' || to_char(p."amountPaise" / 100.0, 'FM99,99,99,99,990.00');
  t := CASE p_kind WHEN 'payment.captured' THEN 'Payment received' WHEN 'payment.failed' THEN 'Payment failed' WHEN 'cheque.bounced' THEN 'Cheque bounced'
                   WHEN 'payment.needs_review' THEN 'Payment needs review' ELSE NULL END;
  IF t IS NULL THEN RAISE EXCEPTION 'unknown kind' USING ERRCODE = '22023'; END IF;
  b := format('%s for invoice %s: %s.', t, COALESCE(inv_no, '—'), amt);
  PERFORM _notify(p."orgId", ARRAY['OWNER', 'ACCOUNTANT'], NULL, p_kind, t, b, 'payment', p.id);
  IF p."payerOrgId" IS NOT NULL AND p_kind IN ('payment.captured', 'payment.failed') THEN
    PERFORM _notify(p."payerOrgId", ARRAY['OWNER', 'ACCOUNTANT'], NULL, p_kind, t, b, 'shared_transaction', p."sharedTransactionId");
  ELSIF p."payerOrgId" IS NULL AND p."payerUserId" IS NOT NULL AND p."sharedTransactionId" IS NOT NULL AND p_kind IN ('payment.captured', 'payment.failed') THEN
    PERFORM _notify(NULL, NULL, p."payerUserId", p_kind, t, b, 'shared_transaction', p."sharedTransactionId");
  END IF;
END $$;
REVOKE ALL ON FUNCTION create_payment_intent(UUID, BIGINT, TEXT, TEXT, TEXT, INTEGER), payment_intent_update(UUID, TEXT, jsonb), payment_notify(UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION create_payment_intent(UUID, BIGINT, TEXT, TEXT, TEXT, INTEGER), payment_intent_update(UUID, TEXT, jsonb), payment_notify(UUID, TEXT) TO acculedger_app;

-- ───────────── Cheques ─────────────
ALTER TABLE cheques
  ADD COLUMN "drawerName" TEXT,
  ADD COLUMN reference TEXT,
  ADD COLUMN "receivedOn" DATE,
  ADD COLUMN "clearedAt" TIMESTAMPTZ(6),
  ADD COLUMN "bouncedAt" TIMESTAMPTZ(6),
  ADD COLUMN "bounceReason" TEXT,
  ADD COLUMN "updatedBy" UUID,
  ADD COLUMN "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now();
CREATE FUNCTION guard_cheque() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."paymentId" IS DISTINCT FROM OLD."paymentId" OR NEW."chequeNumber" IS DISTINCT FROM OLD."chequeNumber" OR NEW."chequeDate" IS DISTINCT FROM OLD."chequeDate" OR NEW."bankName" IS DISTINCT FROM OLD."bankName" THEN
    RAISE EXCEPTION 'cheque details are immutable' USING ERRCODE = '42501';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'RECEIVED' AND NEW.status IN ('DEPOSITED', 'BOUNCED', 'CANCELLED'))
    OR (OLD.status = 'DEPOSITED' AND NEW.status IN ('CLEARED', 'BOUNCED'))
    OR (OLD.status = 'CLEARED' AND NEW.status = 'BOUNCED')) THEN
    RAISE EXCEPTION 'invalid cheque transition % -> %', OLD.status, NEW.status USING ERRCODE = '23514';
  END IF;
  IF NEW.status = 'BOUNCED' AND (NEW."bounceReason" IS NULL OR NEW."bouncedAt" IS NULL) THEN RAISE EXCEPTION 'a bounced cheque needs a reason and date' USING ERRCODE = '23514'; END IF;
  IF NEW.status = 'CLEARED' AND NEW."clearedAt" IS NULL THEN RAISE EXCEPTION 'a cleared cheque needs a clearance date' USING ERRCODE = '23514'; END IF;
  IF NEW.status = 'DEPOSITED' AND NEW."depositedAt" IS NULL THEN RAISE EXCEPTION 'a deposited cheque needs a deposit date' USING ERRCODE = '23514'; END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NEW."updatedBy" IS NULL THEN RAISE EXCEPTION 'record who changed the cheque' USING ERRCODE = '23514'; END IF;
  NEW."updatedAt" := now();
  RETURN NEW;
END $$;
CREATE TRIGGER cheques_guard BEFORE UPDATE ON cheques FOR EACH ROW EXECUTE FUNCTION guard_cheque();
CREATE TABLE cheque_events (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "orgId"       UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  "chequeId"    UUID NOT NULL REFERENCES cheques(id) ON DELETE RESTRICT,
  "fromStatus"  "ChequeStatus",
  "toStatus"    "ChequeStatus" NOT NULL,
  "actorUserId" UUID NOT NULL,
  "effectiveOn" DATE NOT NULL,
  note          TEXT,
  evidence      TEXT,
  "createdAt"   TIMESTAMPTZ(6) NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX cheque_events_cheque_idx ON cheque_events ("chequeId", "createdAt");
CREATE TRIGGER cheque_events_append_only BEFORE UPDATE OR DELETE ON cheque_events FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- ───────────── Reminders ─────────────
CREATE TABLE reminder_settings (
  "orgId"            UUID PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  enabled            BOOLEAN NOT NULL DEFAULT false,
  "daysBefore"       INTEGER[] NOT NULL DEFAULT '{7,1}',
  "onDueDate"        BOOLEAN NOT NULL DEFAULT true,
  "overdueEveryDays" INTEGER NOT NULL DEFAULT 7 CHECK ("overdueEveryDays" BETWEEN 1 AND 60),
  "overdueMaxCount"  INTEGER NOT NULL DEFAULT 3 CHECK ("overdueMaxCount" BETWEEN 0 AND 12),
  "emailEnabled"     BOOLEAN NOT NULL DEFAULT true,
  "inAppEnabled"     BOOLEAN NOT NULL DEFAULT true,
  "approvedBy"       UUID,           -- the Owner whose standing approval covers automatic reminders
  "approvedAt"       TIMESTAMPTZ(6),
  "updatedBy"        UUID NOT NULL,
  "updatedAt"        TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT reminder_settings_days CHECK (cardinality("daysBefore") <= 5 AND 0 < ALL ("daysBefore") AND 31 > ALL ("daysBefore")),
  CONSTRAINT reminder_settings_enabled_approved CHECK (NOT enabled OR ("approvedBy" IS NOT NULL AND "approvedAt" IS NOT NULL))
);
ALTER TABLE reminder_settings ENABLE ROW LEVEL SECURITY; -- NOT forced: the scheduler lists enabled orgs
CREATE POLICY tenant_select ON reminder_settings FOR SELECT USING ("orgId" = app_org_id());
CREATE POLICY tenant_insert ON reminder_settings FOR INSERT WITH CHECK ("orgId" = app_org_id() AND app_can_write());
CREATE POLICY tenant_update ON reminder_settings FOR UPDATE USING ("orgId" = app_org_id() AND app_can_write()) WITH CHECK ("orgId" = app_org_id() AND app_can_write());
GRANT SELECT, INSERT, UPDATE ON reminder_settings TO acculedger_app;
CREATE FUNCTION reminder_enabled_orgs() RETURNS SETOF UUID LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT "orgId" FROM reminder_settings WHERE enabled $$;
REVOKE ALL ON FUNCTION reminder_enabled_orgs() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION reminder_enabled_orgs() TO acculedger_app;

ALTER TABLE customers ADD COLUMN "reminderEmail" TEXT, ADD COLUMN "remindersOptOut" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE notification_preferences (
  "userId"         UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  "reminderEmails" BOOLEAN NOT NULL DEFAULT true,
  "updatedAt"      TIMESTAMPTZ(6) NOT NULL DEFAULT now()
);
ALTER TABLE notification_preferences ENABLE ROW LEVEL SECURITY; -- NOT forced: reminder_prepare() reads recipients' opt-outs
CREATE POLICY self_all ON notification_preferences FOR ALL USING ("userId" = app_user_id()) WITH CHECK ("userId" = app_user_id());
GRANT SELECT, INSERT, UPDATE ON notification_preferences TO acculedger_app;

ALTER TABLE payment_reminders
  ADD COLUMN kind TEXT,
  ADD COLUMN "dueDate" DATE,
  ADD COLUMN "outstandingPaise" BIGINT,
  ADD COLUMN "skippedReason" TEXT,
  ADD COLUMN "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now();
-- One reminder per invoice, rule and due date: re-running the scheduler never duplicates.
CREATE UNIQUE INDEX payment_reminders_once ON payment_reminders ("invoiceId", kind, "dueDate") WHERE kind IS NOT NULL;
ALTER TABLE payment_reminders ADD CONSTRAINT payment_reminders_kind_valid CHECK (kind IS NULL OR kind ~ '^(BEFORE_[0-9]{1,2}|DUE|OVERDUE_[0-9]{1,2})$');

CREATE TABLE reminder_deliveries (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "orgId"             UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  "reminderId"        UUID NOT NULL REFERENCES payment_reminders(id) ON DELETE CASCADE,
  channel             TEXT NOT NULL CHECK (channel IN ('EMAIL', 'IN_APP')),
  "recipientUserId"   UUID,
  "recipientEmail"    TEXT,
  "recipientKind"     TEXT NOT NULL CHECK ("recipientKind" IN ('BUYER_ORG_USER', 'CONSUMER', 'CUSTOMER_EMAIL')),
  status              TEXT NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED', 'SENT', 'FAILED', 'SKIPPED')),
  attempts            INTEGER NOT NULL DEFAULT 0,
  "lastError"         TEXT,
  "providerMessageId" TEXT,
  "nextAttemptAt"     TIMESTAMPTZ(6),
  "sentAt"            TIMESTAMPTZ(6),
  "createdAt"         TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT reminder_deliveries_recipient CHECK ("recipientUserId" IS NOT NULL OR "recipientEmail" IS NOT NULL)
);
CREATE UNIQUE INDEX reminder_deliveries_once ON reminder_deliveries ("reminderId", channel, COALESCE("recipientUserId"::text, lower("recipientEmail")));
CREATE INDEX reminder_deliveries_retry_idx ON reminder_deliveries ("orgId", status, "nextAttemptAt");

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['cheque_events', 'reminder_deliveries'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_select ON %I FOR SELECT USING ("orgId" = app_org_id())', t);
    EXECUTE format('CREATE POLICY tenant_insert ON %I FOR INSERT WITH CHECK ("orgId" = app_org_id() AND app_can_write())', t);
    EXECUTE format('CREATE POLICY tenant_update ON %I FOR UPDATE USING ("orgId" = app_org_id() AND app_can_write()) WITH CHECK ("orgId" = app_org_id() AND app_can_write())', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT ON cheque_events TO acculedger_app;
REVOKE UPDATE, DELETE ON cheque_events FROM acculedger_app;
GRANT SELECT, INSERT, UPDATE ON reminder_deliveries TO acculedger_app;

/*
 * Resolves who may receive a reminder for one of the caller org's invoices and creates the deliveries (idempotent):
 *  - B2B shared invoice  -> buyer org OWNER/ACCOUNTANT users (in-app always; email unless they opted out)
 *  - consumer invoice    -> the linked consumer user
 *  - otherwise           -> the customer's reminder email, only if set and the customer has not opted out
 * In-app deliveries are completed here (notification row). Email deliveries are returned QUEUED for the email adapter.
 */
CREATE FUNCTION reminder_prepare(p_reminder UUID, p_email BOOLEAN, p_in_app BOOLEAN) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c record; r payment_reminders; inv record; st shared_transactions; cust record; u record; did UUID; v_body TEXT; v_title TEXT; queued jsonb := '[]';
  saved_org TEXT := current_setting('app.org_id', true); saved_mode TEXT := current_setting('app.access_mode', true); n INT := 0;
BEGIN
  SELECT * INTO c FROM _caller();
  SELECT * INTO r FROM payment_reminders WHERE id = p_reminder FOR UPDATE;
  IF r IS NULL OR c.oid IS DISTINCT FROM r."orgId" OR c.mode <> 'member' OR NOT (c.uid = app_system_user() OR c.role IN ('OWNER', 'ACCOUNTANT')) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF r.status::text <> 'SCHEDULED' THEN RETURN jsonb_build_object('status', r.status, 'queued', '[]'::jsonb); END IF;
  SELECT * INTO inv FROM invoices WHERE id = r."invoiceId";
  SELECT * INTO st FROM shared_transactions WHERE "sellerInvoiceId" = inv.id AND status <> 'CANCELLED';
  v_title := CASE WHEN r.kind = 'DUE' THEN 'Invoice due today' WHEN r.kind LIKE 'OVERDUE_%' THEN 'Invoice overdue' ELSE 'Invoice due soon' END;
  v_body := format('%s: invoice %s from %s, ₹%s outstanding, due %s.', v_title, inv.number, COALESCE(inv."sellerName", 'your supplier'),
                 to_char(COALESCE(r."outstandingPaise", 0) / 100.0, 'FM99,99,99,99,990.00'), to_char(r."dueDate", 'DD Mon YYYY'));
  IF st."buyerOrgId" IS NOT NULL THEN
    PERFORM _set_ctx(st."buyerOrgId", 'member');
    FOR u IN SELECT m."userId", us.email, COALESCE(np."reminderEmails", true) AS email_ok FROM memberships m JOIN users us ON us.id = m."userId"
             LEFT JOIN notification_preferences np ON np."userId" = m."userId" WHERE m."orgId" = st."buyerOrgId" AND m.role IN ('OWNER', 'ACCOUNTANT') LOOP
      PERFORM _set_ctx(r."orgId", 'member');
      IF p_in_app THEN
        -- the delivery row is the dedupe key: only a newly created delivery produces a notification
        INSERT INTO reminder_deliveries ("orgId", "reminderId", channel, "recipientUserId", "recipientKind", status, attempts, "sentAt")
        VALUES (r."orgId", r.id, 'IN_APP', u."userId", 'BUYER_ORG_USER', 'SENT', 1, now()) ON CONFLICT DO NOTHING RETURNING id INTO did;
        IF did IS NOT NULL THEN
          INSERT INTO notifications ("orgId", "userId", kind, title, body, "entityType", "entityId")
          VALUES (st."buyerOrgId", u."userId", 'payment.reminder', v_title, v_body, 'shared_transaction', st.id);
        END IF;
        did := NULL;
      END IF;
      IF p_email THEN
        INSERT INTO reminder_deliveries ("orgId", "reminderId", channel, "recipientUserId", "recipientEmail", "recipientKind", status, "lastError")
        VALUES (r."orgId", r.id, 'EMAIL', u."userId", u.email, 'BUYER_ORG_USER', CASE WHEN u.email_ok THEN 'QUEUED' ELSE 'SKIPPED' END, CASE WHEN u.email_ok THEN NULL ELSE 'OPTED_OUT' END)
        ON CONFLICT DO NOTHING RETURNING id INTO did;
        IF did IS NOT NULL AND u.email_ok THEN queued := queued || jsonb_build_object('deliveryId', did, 'email', u.email); END IF;
        did := NULL;
      END IF;
      n := n + 1;
      PERFORM _set_ctx(st."buyerOrgId", 'member');
    END LOOP;
    PERFORM _set_ctx(r."orgId", 'member');
  ELSIF st."buyerUserId" IS NOT NULL THEN
    SELECT us.id, us.email, COALESCE(np."reminderEmails", true) AS email_ok INTO u FROM users us LEFT JOIN notification_preferences np ON np."userId" = us.id WHERE us.id = st."buyerUserId";
    IF p_in_app THEN
      INSERT INTO reminder_deliveries ("orgId", "reminderId", channel, "recipientUserId", "recipientKind", status, attempts, "sentAt")
      VALUES (r."orgId", r.id, 'IN_APP', u.id, 'CONSUMER', 'SENT', 1, now()) ON CONFLICT DO NOTHING RETURNING id INTO did;
      IF did IS NOT NULL THEN
        INSERT INTO notifications ("orgId", "userId", kind, title, body, "entityType", "entityId") VALUES (NULL, u.id, 'payment.reminder', v_title, v_body, 'shared_transaction', st.id);
      END IF;
      did := NULL;
    END IF;
    IF p_email THEN
      INSERT INTO reminder_deliveries ("orgId", "reminderId", channel, "recipientUserId", "recipientEmail", "recipientKind", status, "lastError")
      VALUES (r."orgId", r.id, 'EMAIL', u.id, u.email, 'CONSUMER', CASE WHEN u.email_ok THEN 'QUEUED' ELSE 'SKIPPED' END, CASE WHEN u.email_ok THEN NULL ELSE 'OPTED_OUT' END)
      ON CONFLICT DO NOTHING RETURNING id INTO did;
      IF did IS NOT NULL AND u.email_ok THEN queued := queued || jsonb_build_object('deliveryId', did, 'email', u.email); END IF;
    END IF;
    n := 1;
  ELSE
    SELECT * INTO cust FROM customers WHERE id = inv."customerId";
    IF p_email AND cust."reminderEmail" IS NOT NULL AND NOT cust."remindersOptOut" THEN
      INSERT INTO reminder_deliveries ("orgId", "reminderId", channel, "recipientEmail", "recipientKind", status)
      VALUES (r."orgId", r.id, 'EMAIL', lower(cust."reminderEmail"), 'CUSTOMER_EMAIL', 'QUEUED') ON CONFLICT DO NOTHING RETURNING id INTO did;
      IF did IS NOT NULL THEN queued := queued || jsonb_build_object('deliveryId', did, 'email', lower(cust."reminderEmail")); END IF;
      n := 1;
    END IF;
  END IF;
  PERFORM set_config('app.org_id', COALESCE(saved_org, ''), true); PERFORM set_config('app.access_mode', COALESCE(saved_mode, ''), true);
  IF n = 0 THEN
    UPDATE payment_reminders SET status = 'SKIPPED', "skippedReason" = 'NO_AUTHORIZED_RECIPIENT', "updatedAt" = now() WHERE id = r.id;
    RETURN jsonb_build_object('status', 'SKIPPED', 'queued', '[]'::jsonb);
  END IF;
  RETURN jsonb_build_object('status', 'SCHEDULED', 'queued', queued, 'subject', v_title, 'body', v_body);
END $$;
REVOKE ALL ON FUNCTION reminder_prepare(UUID, BOOLEAN, BOOLEAN) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION reminder_prepare(UUID, BOOLEAN, BOOLEAN) TO acculedger_app;
