-- Day 7: explainable audit alerts + investigation trail, AI explanations, hash-chained audit log, invoice integrity
-- snapshots, lifecycle audit triggers, simulated funding / investment prototypes.
-- New enum values are added here but not used inside this migration (PostgreSQL requires a commit first).

ALTER TYPE "RiskSeverity" ADD VALUE IF NOT EXISTS 'CRITICAL';
ALTER TYPE "RiskSeverity" ADD VALUE IF NOT EXISTS 'INFO';
ALTER TYPE "AlertStatus" ADD VALUE IF NOT EXISTS 'INVESTIGATING';

-- ───────────── Auditor helper ─────────────
-- True when the request runs in auditor mode for an org where the user holds an ACTIVE, in-period engagement
-- that includes the given scope. Used by policies that let auditors record investigation work (never business data).
CREATE FUNCTION app_is_engaged_auditor(p_scope text) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT coalesce(current_setting('app.access_mode', true), '') = 'auditor' AND EXISTS (
    SELECT 1 FROM audit_engagements e
    WHERE e."orgId" = app_org_id() AND e."auditorUserId" = app_user_id() AND e.status = 'ACTIVE'
      AND p_scope = ANY (e.scopes) AND current_date BETWEEN e."periodStart" AND e."periodEnd")
$$;

-- ───────────── Risk alerts: explainable, rule-based ─────────────
ALTER TABLE risk_alerts
  ADD COLUMN "ruleId" text,
  ADD COLUMN "ruleVersion" int,
  ADD COLUMN detection text NOT NULL DEFAULT 'DETERMINISTIC' CHECK (detection IN ('DETERMINISTIC', 'STATISTICAL', 'EXTERNAL')),
  ADD COLUMN evidence jsonb NOT NULL DEFAULT '{}',
  ADD COLUMN affected jsonb NOT NULL DEFAULT '[]',
  ADD COLUMN fingerprint text,
  ADD COLUMN "detectedAt" timestamptz(6) NOT NULL DEFAULT now(),
  ADD COLUMN "lastSeenAt" timestamptz(6),
  ADD COLUMN "stillDetected" boolean NOT NULL DEFAULT true,
  ADD COLUMN "assigneeUserId" uuid,
  ADD COLUMN "resolutionCode" text CHECK ("resolutionCode" IS NULL OR "resolutionCode" IN ('CORRECTED', 'EXPLAINED_BENIGN', 'CONFIRMED_ISSUE', 'FALSE_POSITIVE', 'DUPLICATE_ALERT', 'OTHER')),
  ADD COLUMN "resolutionNote" text CHECK ("resolutionNote" IS NULL OR length("resolutionNote") <= 4000),
  ADD COLUMN "resolvedAt" timestamptz(6),
  ADD COLUMN "updatedAt" timestamptz(6) NOT NULL DEFAULT now();
UPDATE risk_alerts SET "ruleId" = 'LEGACY.' || kind, "ruleVersion" = 1, fingerprint = 'legacy:' || id::text, "detectedAt" = "createdAt";
CREATE UNIQUE INDEX risk_alerts_fingerprint ON risk_alerts ("orgId", fingerprint) WHERE fingerprint IS NOT NULL;
CREATE INDEX risk_alerts_entity ON risk_alerts ("orgId", "entityType", "entityId");
CREATE INDEX risk_alerts_rule ON risk_alerts ("orgId", "ruleId", "detectedAt" DESC);
-- A closed alert records who closed it, when, why.
ALTER TABLE risk_alerts ADD CONSTRAINT risk_alerts_closed_has_resolution CHECK (
  status::text NOT IN ('RESOLVED', 'DISMISSED') OR ("resolvedBy" IS NOT NULL AND "resolvedAt" IS NOT NULL AND "resolutionCode" IS NOT NULL AND "resolutionNote" IS NOT NULL));

-- Identity, rule and detection facts of an alert never change; only workflow fields and re-detection data do.
CREATE FUNCTION risk_alert_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."orgId" <> OLD."orgId" OR NEW.kind <> OLD.kind OR NEW."ruleId" IS DISTINCT FROM OLD."ruleId" OR NEW.fingerprint IS DISTINCT FROM OLD.fingerprint
     OR NEW."entityType" IS DISTINCT FROM OLD."entityType" OR NEW."entityId" IS DISTINCT FROM OLD."entityId"
     OR NEW."detectedAt" <> OLD."detectedAt" OR NEW."createdAt" <> OLD."createdAt" OR NEW.detection <> OLD.detection THEN
    RAISE EXCEPTION 'alert identity and detection facts are immutable' USING ERRCODE = '42501';
  END IF;
  IF NOT app_can_write() THEN -- auditors: workflow fields only
    IF NEW.severity <> OLD.severity OR NEW.title <> OLD.title OR NEW.detail <> OLD.detail OR NEW.evidence <> OLD.evidence OR NEW.affected <> OLD.affected
       OR NEW."stillDetected" <> OLD."stillDetected" OR NEW."lastSeenAt" IS DISTINCT FROM OLD."lastSeenAt" OR NEW."ruleVersion" IS DISTINCT FROM OLD."ruleVersion" THEN
      RAISE EXCEPTION 'auditors may only change alert workflow fields' USING ERRCODE = '42501';
    END IF;
  END IF;
  NEW."updatedAt" := now();
  RETURN NEW;
END $$;
CREATE TRIGGER risk_alerts_guard BEFORE UPDATE ON risk_alerts FOR EACH ROW EXECUTE FUNCTION risk_alert_guard();
CREATE POLICY ra_auditor_update ON risk_alerts FOR UPDATE
  USING ("orgId" = app_org_id() AND app_is_engaged_auditor('risk')) WITH CHECK ("orgId" = app_org_id() AND app_is_engaged_auditor('risk'));
DROP POLICY tenant_delete ON risk_alerts; -- alerts are closed with a resolution, never deleted
REVOKE DELETE ON risk_alerts FROM acculedger_app;

-- Investigation trail (append-only): detection, re-detection, comments, status changes, assignment, AI explanations.
CREATE TABLE risk_alert_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "orgId" uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  "alertId" uuid NOT NULL REFERENCES risk_alerts(id) ON DELETE RESTRICT,
  "actorUserId" uuid,
  "actorPersona" text,
  kind text NOT NULL CHECK (kind IN ('DETECTED', 'REDETECTED', 'NO_LONGER_DETECTED', 'COMMENT', 'STATUS_CHANGED', 'ASSIGNED', 'AI_EXPLANATION', 'EVIDENCE_LINKED')),
  "fromStatus" text, "toStatus" text,
  body text CHECK (body IS NULL OR length(body) <= 4000),
  data jsonb NOT NULL DEFAULT '{}',
  "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX risk_alert_events_alert ON risk_alert_events ("alertId", "createdAt");
CREATE FUNCTION risk_alert_event_matches() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM risk_alerts a WHERE a.id = NEW."alertId" AND a."orgId" = NEW."orgId") THEN
    RAISE EXCEPTION 'alert not found in this organization' USING ERRCODE = '23503';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER risk_alert_events_matches BEFORE INSERT ON risk_alert_events FOR EACH ROW EXECUTE FUNCTION risk_alert_event_matches();
CREATE TRIGGER risk_alert_events_append_only BEFORE UPDATE OR DELETE ON risk_alert_events FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- AI explanations: advisory text linked to an alert. They cannot change the alert or any financial record.
CREATE TABLE ai_alert_explanations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "orgId" uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  "alertId" uuid NOT NULL REFERENCES risk_alerts(id) ON DELETE RESTRICT,
  provider text NOT NULL, model text NOT NULL, "promptVersion" text NOT NULL, "inputHash" text NOT NULL,
  status text NOT NULL CHECK (status IN ('OK', 'INVALID_RESPONSE', 'ERROR', 'NOT_CONFIGURED')),
  explanation jsonb,
  "errorCode" text,
  "createdBy" uuid NOT NULL,
  "createdAt" timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  CHECK ((status = 'OK') = (explanation IS NOT NULL))
);
CREATE INDEX ai_alert_explanations_alert ON ai_alert_explanations ("alertId", "createdAt" DESC);
CREATE TRIGGER ai_alert_explanations_matches BEFORE INSERT ON ai_alert_explanations FOR EACH ROW EXECUTE FUNCTION risk_alert_event_matches();
CREATE TRIGGER ai_alert_explanations_append_only BEFORE UPDATE OR DELETE ON ai_alert_explanations FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- Per-organization rule configuration (enable/disable, severity override, thresholds).
CREATE TABLE audit_rule_settings (
  "orgId" uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  "ruleId" text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  severity text CHECK (severity IS NULL OR severity IN ('CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO')),
  params jsonb NOT NULL DEFAULT '{}',
  "updatedBy" uuid NOT NULL,
  "updatedAt" timestamptz(6) NOT NULL DEFAULT now(),
  PRIMARY KEY ("orgId", "ruleId")
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['risk_alert_events', 'ai_alert_explanations', 'audit_rule_settings'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_select ON %I FOR SELECT USING ("orgId" = app_org_id())', t);
  END LOOP;
END $$;
CREATE POLICY rae_insert ON risk_alert_events FOR INSERT WITH CHECK ("orgId" = app_org_id() AND (app_can_write() OR app_is_engaged_auditor('risk')));
CREATE POLICY aae_insert ON ai_alert_explanations FOR INSERT WITH CHECK ("orgId" = app_org_id() AND (app_can_write() OR app_is_engaged_auditor('risk')));
CREATE POLICY ars_insert ON audit_rule_settings FOR INSERT WITH CHECK ("orgId" = app_org_id() AND app_can_write());
CREATE POLICY ars_update ON audit_rule_settings FOR UPDATE USING ("orgId" = app_org_id() AND app_can_write()) WITH CHECK ("orgId" = app_org_id() AND app_can_write());
CREATE POLICY ars_delete ON audit_rule_settings FOR DELETE USING ("orgId" = app_org_id() AND app_can_write());
REVOKE ALL ON risk_alert_events, ai_alert_explanations, audit_rule_settings FROM acculedger_app;
GRANT SELECT, INSERT ON risk_alert_events, ai_alert_explanations TO acculedger_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON audit_rule_settings TO acculedger_app;

-- ───────────── Tamper-evident audit log (hash chain) ─────────────
-- Each organization (and the platform, for orgId NULL) has one chain. Every row stores seq, prevHash and
-- hash = sha256(canonical(row)), where canonical(row) is the JSON array below (it embeds prevHash, so editing or
-- deleting any earlier row breaks every later hash). Rows are never updated; corrections are new events.
ALTER TABLE audit_logs ADD COLUMN seq bigint, ADD COLUMN "prevHash" text, ADD COLUMN hash text;

CREATE TABLE audit_chain_heads (
  "chainKey" text PRIMARY KEY, -- 'org:<uuid>' or 'platform'
  seq bigint NOT NULL,
  hash text NOT NULL,
  "updatedAt" timestamptz(6) NOT NULL DEFAULT now()
);
REVOKE ALL ON audit_chain_heads FROM PUBLIC, acculedger_app; -- only the definer functions below touch it

CREATE FUNCTION audit_canonical(r audit_logs) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_array('acculedger-audit-v1', r.seq, r."prevHash", r.id, r."orgId", r."actorUserId", r."actorPersona",
    r.action, r."entityType", r."entityId", r.before, r.after,
    to_char(r."createdAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))::text
$$;
CREATE FUNCTION audit_row_hash(r audit_logs) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT encode(sha256(convert_to(audit_canonical(r), 'UTF8')), 'hex')
$$;

CREATE FUNCTION audit_chain_link() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE k text := CASE WHEN NEW."orgId" IS NULL THEN 'platform' ELSE 'org:' || NEW."orgId" END; h record;
BEGIN
  INSERT INTO audit_chain_heads ("chainKey", seq, hash) VALUES (k, 0, repeat('0', 64)) ON CONFLICT DO NOTHING;
  SELECT * INTO h FROM audit_chain_heads WHERE "chainKey" = k FOR UPDATE; -- serializes writers per chain
  NEW."createdAt" := date_trunc('microseconds', COALESCE(NEW."createdAt", clock_timestamp()));
  NEW.seq := h.seq + 1;
  NEW."prevHash" := h.hash;
  NEW.hash := audit_row_hash(NEW);
  UPDATE audit_chain_heads SET seq = NEW.seq, hash = NEW.hash, "updatedAt" = now() WHERE "chainKey" = k;
  RETURN NEW;
END $$;

-- Backfill existing rows in chain order, then enforce.
ALTER TABLE audit_logs DISABLE TRIGGER audit_logs_append_only;
DO $$
DECLARE r audit_logs; k text; prev_k text := NULL; s bigint := 0; ph text := repeat('0', 64);
BEGIN
  FOR r IN SELECT * FROM audit_logs ORDER BY ("orgId" IS NULL), "orgId", "createdAt", id LOOP
    k := CASE WHEN r."orgId" IS NULL THEN 'platform' ELSE 'org:' || r."orgId" END;
    IF k IS DISTINCT FROM prev_k THEN s := 0; ph := repeat('0', 64); prev_k := k; END IF;
    r."createdAt" := date_trunc('microseconds', r."createdAt");
    s := s + 1; r.seq := s; r."prevHash" := ph; r.hash := audit_row_hash(r); ph := r.hash;
    UPDATE audit_logs SET seq = r.seq, "prevHash" = r."prevHash", hash = r.hash, "createdAt" = r."createdAt" WHERE id = r.id;
    INSERT INTO audit_chain_heads ("chainKey", seq, hash) VALUES (k, s, ph) ON CONFLICT ("chainKey") DO UPDATE SET seq = EXCLUDED.seq, hash = EXCLUDED.hash;
  END LOOP;
END $$;
ALTER TABLE audit_logs ENABLE TRIGGER audit_logs_append_only;
ALTER TABLE audit_logs ALTER COLUMN seq SET NOT NULL, ALTER COLUMN "prevHash" SET NOT NULL, ALTER COLUMN hash SET NOT NULL;
CREATE UNIQUE INDEX audit_logs_chain_seq ON audit_logs ((COALESCE("orgId"::text, 'platform')), seq);
CREATE TRIGGER audit_logs_chain BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION audit_chain_link();
-- Guard against oversized or secret-looking payloads (defence in depth; the app also redacts).
ALTER TABLE audit_logs ADD CONSTRAINT audit_logs_payload_size CHECK (pg_column_size(before) <= 16384 AND pg_column_size(after) <= 16384) NOT VALID;

-- Head of the caller's org chain (definer: the heads table is not readable by the app).
CREATE FUNCTION audit_chain_head() RETURNS TABLE (seq bigint, hash text) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT h.seq, h.hash FROM audit_chain_heads h WHERE app_org_id() IS NOT NULL AND h."chainKey" = 'org:' || app_org_id()
$$;

-- Verifies the caller's org chain (RLS limits rows to that org): contiguous seq, prevHash links, recomputed hashes,
-- and that the last row matches the stored head (detects removed tail rows).
CREATE FUNCTION audit_chain_verify(p_from bigint DEFAULT 1, p_to bigint DEFAULT NULL)
RETURNS TABLE (ok boolean, checked bigint, "firstBadSeq" bigint, reason text, "headSeq" bigint, "headHash" text) LANGUAGE plpgsql STABLE AS $$
DECLARE r audit_logs; expect_seq bigint := NULL; prev text := NULL; n bigint := 0; hd record;
BEGIN
  SELECT * INTO hd FROM audit_chain_head();
  "headSeq" := hd.seq; "headHash" := hd.hash;
  IF app_org_id() IS NULL THEN ok := false; checked := 0; reason := 'no organization context'; RETURN NEXT; RETURN; END IF;
  IF p_from > 1 THEN SELECT a.hash INTO prev FROM audit_logs a WHERE a."orgId" = app_org_id() AND a.seq = p_from - 1; END IF;
  FOR r IN SELECT * FROM audit_logs a WHERE a."orgId" = app_org_id() AND a.seq >= p_from AND (p_to IS NULL OR a.seq <= p_to) ORDER BY a.seq LOOP
    n := n + 1;
    IF expect_seq IS NULL THEN expect_seq := p_from; END IF;
    IF r.seq <> expect_seq THEN ok := false; checked := n; "firstBadSeq" := expect_seq; reason := 'missing entry'; RETURN NEXT; RETURN; END IF;
    IF r."prevHash" <> COALESCE(prev, CASE WHEN r.seq = 1 THEN repeat('0', 64) ELSE r."prevHash" END) THEN
      ok := false; checked := n; "firstBadSeq" := r.seq; reason := 'broken link to previous entry'; RETURN NEXT; RETURN; END IF;
    IF r.hash <> audit_row_hash(r) THEN ok := false; checked := n; "firstBadSeq" := r.seq; reason := 'content does not match its hash'; RETURN NEXT; RETURN; END IF;
    prev := r.hash; expect_seq := r.seq + 1;
  END LOOP;
  IF p_to IS NULL AND hd.seq IS NOT NULL AND (COALESCE(expect_seq, p_from) - 1 <> hd.seq OR (prev IS NOT NULL AND prev <> hd.hash)) AND p_from <= hd.seq THEN
    ok := false; checked := n; "firstBadSeq" := COALESCE(expect_seq, p_from); reason := 'chain head does not match the last entry'; RETURN NEXT; RETURN;
  END IF;
  ok := true; checked := n; RETURN NEXT;
END $$;

-- ───────────── Integrity batches (Merkle roots over chain ranges) ─────────────
ALTER TABLE integrity_batches
  ADD COLUMN "fromSeq" bigint, ADD COLUMN "toSeq" bigint, ADD COLUMN algorithm text NOT NULL DEFAULT 'sha256-merkle-v1',
  ADD COLUMN "createdBy" uuid, ADD COLUMN "anchorProof" jsonb;
ALTER TABLE integrity_batches ADD CONSTRAINT integrity_batches_range CHECK ("fromSeq" IS NULL OR ("fromSeq" >= 1 AND "toSeq" >= "fromSeq" AND "entryCount" = "toSeq" - "fromSeq" + 1));
CREATE TRIGGER integrity_batches_append_only BEFORE UPDATE OR DELETE ON integrity_batches FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
REVOKE UPDATE, DELETE ON integrity_batches FROM acculedger_app;

-- ───────────── Invoice integrity snapshots ─────────────
-- Covered fields (version invoice-v1). Any committed change creates a NEW audit event with the new hash; earlier
-- events are never changed. record_fingerprints keeps the latest hash per invoice (definer-only table).
CREATE TABLE record_fingerprints (
  "entityType" text NOT NULL, "entityId" uuid NOT NULL, "orgId" uuid NOT NULL,
  version int NOT NULL, hash text NOT NULL, canonical jsonb NOT NULL, "updatedAt" timestamptz(6) NOT NULL DEFAULT now(),
  PRIMARY KEY ("entityType", "entityId")
);
REVOKE ALL ON record_fingerprints FROM PUBLIC, acculedger_app;

CREATE FUNCTION invoice_canonical(p_invoice uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'v', 'invoice-v1', 'id', v.id, 'orgId', v."orgId", 'kind', v.kind, 'number', v.number, 'status', v.status,
    'sellerGstin', v."sellerGstin", 'buyerGstin', v."buyerGstin", 'sellerName', v."sellerName", 'buyerName', v."buyerName",
    'issueDate', v."issueDate", 'dueDate', v."dueDate", 'placeOfSupplyState', v."placeOfSupplyState", 'supplyType', v."supplyType",
    'subtotalPaise', v."subtotalPaise"::text, 'cgstPaise', v."cgstPaise"::text, 'sgstPaise', v."sgstPaise"::text, 'igstPaise', v."igstPaise"::text,
    'otherChargesPaise', v."otherChargesPaise"::text, 'taxPaise', v."taxPaise"::text, 'totalPaise', v."totalPaise"::text,
    'paidPaise', v."paidPaise"::text, 'creditedPaise', v."creditedPaise"::text,
    'items', COALESCE((SELECT jsonb_agg(jsonb_build_object('lineNo', i."lineNo", 'description', i.description, 'hsnCode', i."hsnCode",
        'quantity', i.quantity::text, 'unitPricePaise', i."unitPricePaise"::text, 'discountPaise', i."discountPaise"::text, 'taxRateBp', i."taxRateBp",
        'taxablePaise', i."taxablePaise"::text, 'taxPaise', i."taxPaise"::text, 'totalPaise', i."totalPaise"::text) ORDER BY i."lineNo")
      FROM invoice_items i WHERE i."invoiceId" = v.id), '[]'::jsonb))
  FROM invoices v WHERE v.id = p_invoice
$$;
CREATE FUNCTION _jsonb_sha256(j jsonb) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT encode(sha256(convert_to(j::text, 'UTF8')), 'hex') $$;

CREATE FUNCTION invoice_integrity_snapshot(p_invoice uuid, o uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE saved_org text := current_setting('app.org_id', true); saved_mode text := current_setting('app.access_mode', true);
        c jsonb; h text; f record; changed jsonb := '{}'; k text; persona text;
BEGIN
  IF o IS NULL THEN RETURN; END IF;
  -- FORCE RLS applies to the definer too: read the invoice in its own org (cross-org sync may have restored another context)
  PERFORM _set_ctx(o, 'member');
  c := invoice_canonical(p_invoice);
  IF c IS NULL THEN PERFORM set_config('app.org_id', COALESCE(saved_org, ''), true); PERFORM set_config('app.access_mode', COALESCE(saved_mode, ''), true); RETURN; END IF;
  h := _jsonb_sha256(c);
  SELECT * INTO f FROM record_fingerprints WHERE "entityType" = 'invoice' AND "entityId" = p_invoice FOR UPDATE;
  IF f IS NULL OR f.hash <> h THEN
    IF f IS NOT NULL THEN -- minimized diff: amounts/dates/status values; identities only flagged as changed
      FOREACH k IN ARRAY ARRAY['status', 'number', 'issueDate', 'dueDate', 'placeOfSupplyState', 'supplyType', 'subtotalPaise', 'cgstPaise', 'sgstPaise', 'igstPaise', 'otherChargesPaise', 'taxPaise', 'totalPaise', 'paidPaise', 'creditedPaise'] LOOP
        IF f.canonical -> k IS DISTINCT FROM c -> k THEN changed := changed || jsonb_build_object(k, jsonb_build_array(f.canonical -> k, c -> k)); END IF;
      END LOOP;
      FOREACH k IN ARRAY ARRAY['sellerGstin', 'buyerGstin', 'sellerName', 'buyerName', 'items'] LOOP
        IF f.canonical -> k IS DISTINCT FROM c -> k THEN changed := changed || jsonb_build_object(k, 'changed'); END IF;
      END LOOP;
    END IF;
    INSERT INTO record_fingerprints ("entityType", "entityId", "orgId", version, hash, canonical) VALUES ('invoice', p_invoice, o, 1, h, c)
      ON CONFLICT ("entityType", "entityId") DO UPDATE SET version = record_fingerprints.version + 1, hash = EXCLUDED.hash, canonical = EXCLUDED.canonical, "updatedAt" = now();
    SELECT u.persona::text INTO persona FROM users u WHERE u.id = app_user_id();
    INSERT INTO audit_logs ("orgId", "actorUserId", "actorPersona", action, "entityType", "entityId", before, after)
      VALUES (o, app_user_id(), persona::"Persona", 'integrity.invoice_snapshot', 'invoice', p_invoice::text,
        CASE WHEN f IS NULL THEN NULL ELSE jsonb_build_object('hash', f.hash, 'version', f.version) END,
        jsonb_build_object('hash', h, 'version', COALESCE(f.version, 0) + 1, 'covered', 'invoice-v1', 'changed', changed));
  END IF;
  PERFORM set_config('app.org_id', COALESCE(saved_org, ''), true); PERFORM set_config('app.access_mode', COALESCE(saved_mode, ''), true);
END $$;
CREATE FUNCTION invoice_integrity_trigger() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'invoices' THEN PERFORM invoice_integrity_snapshot(NEW.id, NEW."orgId");
  ELSIF TG_OP = 'DELETE' THEN PERFORM invoice_integrity_snapshot(OLD."invoiceId", OLD."orgId");
  ELSE PERFORM invoice_integrity_snapshot(NEW."invoiceId", NEW."orgId"); END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER invoices_integrity AFTER INSERT OR UPDATE ON invoices DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION invoice_integrity_trigger();
CREATE CONSTRAINT TRIGGER invoice_items_integrity AFTER INSERT OR UPDATE OR DELETE ON invoice_items DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION invoice_integrity_trigger();

-- Integrity status of one invoice for the caller's org: current hash vs the latest recorded snapshot.
CREATE FUNCTION invoice_integrity_status(p_invoice uuid)
RETURNS TABLE ("currentHash" text, "recordedHash" text, "recordedVersion" int, matches boolean) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE o uuid := app_org_id(); c jsonb;
BEGIN
  IF o IS NULL OR NOT EXISTS (SELECT 1 FROM record_fingerprints f WHERE f."entityType" = 'invoice' AND f."entityId" = p_invoice AND f."orgId" = o)
     AND NOT EXISTS (SELECT 1 FROM invoices v WHERE v.id = p_invoice AND v."orgId" = o) THEN RETURN; END IF;
  c := invoice_canonical(p_invoice); -- FORCE RLS still applies to the definer: only visible in the caller's org
  RETURN QUERY SELECT CASE WHEN c IS NULL THEN NULL ELSE _jsonb_sha256(c) END, f.hash, f.version, (c IS NOT NULL AND f.hash = _jsonb_sha256(c))
    FROM (SELECT 1) x LEFT JOIN record_fingerprints f ON f."entityType" = 'invoice' AND f."entityId" = p_invoice AND f."orgId" = o;
END $$;
-- Backfill a first snapshot for existing invoices (no audit row: they predate the integrity feature).
INSERT INTO record_fingerprints ("entityType", "entityId", "orgId", version, hash, canonical)
  SELECT 'invoice', v.id, v."orgId", 1, _jsonb_sha256(invoice_canonical(v.id)), invoice_canonical(v.id) FROM invoices v
  WHERE invoice_canonical(v.id) IS NOT NULL;

-- ───────────── Lifecycle audit triggers ─────────────
-- Guarantees that state changes are logged even when a code path forgets to. Minimized payloads: ids, statuses,
-- amounts and roles only — no names, contact data, bank details or document text.
CREATE FUNCTION _lifecycle_audit(p_org uuid, p_action text, p_etype text, p_eid text, p_before jsonb, p_after jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE saved_org text := current_setting('app.org_id', true); saved_mode text := current_setting('app.access_mode', true); persona text;
BEGIN
  IF p_org IS NULL THEN RETURN; END IF;
  SELECT u.persona::text INTO persona FROM users u WHERE u.id = app_user_id();
  PERFORM set_config('app.org_id', p_org::text, true); -- insert policy only checks the org; mode is preserved semantics-wise
  INSERT INTO audit_logs ("orgId", "actorUserId", "actorPersona", action, "entityType", "entityId", before, after)
    VALUES (p_org, app_user_id(), persona::"Persona", p_action, p_etype, p_eid, p_before, p_after);
  PERFORM set_config('app.org_id', COALESCE(saved_org, ''), true); PERFORM set_config('app.access_mode', COALESCE(saved_mode, ''), true);
END $$;

CREATE FUNCTION lifecycle_audit_trigger() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  CASE TG_TABLE_NAME
  WHEN 'payments' THEN
    IF TG_OP = 'INSERT' THEN
      PERFORM _lifecycle_audit(NEW."orgId", 'lifecycle.payment.created', 'payment', NEW.id::text, NULL,
        jsonb_build_object('invoiceId', NEW."invoiceId", 'direction', NEW.direction, 'method', NEW.method, 'status', NEW.status, 'amountPaise', NEW."amountPaise"::text));
    ELSIF NEW.status IS DISTINCT FROM OLD.status OR NEW."reversedAt" IS DISTINCT FROM OLD."reversedAt" THEN
      PERFORM _lifecycle_audit(NEW."orgId", CASE WHEN NEW."reversedAt" IS NOT NULL AND OLD."reversedAt" IS NULL THEN 'lifecycle.payment.reversed' ELSE 'lifecycle.payment.status_changed' END,
        'payment', NEW.id::text, jsonb_build_object('status', OLD.status), jsonb_build_object('status', NEW.status, 'reversed', NEW."reversedAt" IS NOT NULL));
    END IF;
  WHEN 'cheques' THEN
    IF TG_OP = 'UPDATE' AND NEW.status IS DISTINCT FROM OLD.status THEN
      PERFORM _lifecycle_audit(NEW."orgId", 'lifecycle.cheque.status_changed', 'cheque', NEW.id::text, jsonb_build_object('status', OLD.status), jsonb_build_object('status', NEW.status));
    END IF;
  WHEN 'ocr_jobs' THEN
    IF TG_OP = 'UPDATE' AND NEW.status IS DISTINCT FROM OLD.status THEN
      PERFORM _lifecycle_audit(NEW."orgId", 'lifecycle.ocr_job.status_changed', 'ocr_job', NEW.id::text, jsonb_build_object('status', OLD.status), jsonb_build_object('status', NEW.status, 'documentId', NEW."documentId"));
    END IF;
  WHEN 'memberships' THEN
    IF TG_OP = 'INSERT' THEN
      PERFORM _lifecycle_audit(NEW."orgId", 'lifecycle.membership.added', 'membership', NEW."userId"::text, NULL, jsonb_build_object('role', NEW.role));
    ELSIF TG_OP = 'UPDATE' AND NEW.role IS DISTINCT FROM OLD.role THEN
      PERFORM _lifecycle_audit(NEW."orgId", 'lifecycle.membership.role_changed', 'membership', NEW."userId"::text, jsonb_build_object('role', OLD.role), jsonb_build_object('role', NEW.role));
    ELSIF TG_OP = 'DELETE' THEN
      PERFORM _lifecycle_audit(OLD."orgId", 'lifecycle.membership.removed', 'membership', OLD."userId"::text, jsonb_build_object('role', OLD.role), NULL);
    END IF;
  WHEN 'audit_engagements' THEN
    IF TG_OP = 'INSERT' THEN
      PERFORM _lifecycle_audit(NEW."orgId", 'lifecycle.engagement.created', 'audit_engagement', NEW.id::text, NULL,
        jsonb_build_object('auditorUserId', NEW."auditorUserId", 'status', NEW.status, 'scopes', NEW.scopes, 'periodStart', NEW."periodStart", 'periodEnd', NEW."periodEnd"));
    ELSIF NEW.status IS DISTINCT FROM OLD.status OR NEW.scopes IS DISTINCT FROM OLD.scopes OR NEW."periodEnd" IS DISTINCT FROM OLD."periodEnd" OR NEW."periodStart" IS DISTINCT FROM OLD."periodStart" THEN
      PERFORM _lifecycle_audit(NEW."orgId", 'lifecycle.engagement.changed', 'audit_engagement', NEW.id::text,
        jsonb_build_object('status', OLD.status, 'scopes', OLD.scopes, 'periodEnd', OLD."periodEnd"), jsonb_build_object('status', NEW.status, 'scopes', NEW.scopes, 'periodEnd', NEW."periodEnd"));
    END IF;
  WHEN 'risk_alerts' THEN
    IF TG_OP = 'INSERT' THEN
      PERFORM _lifecycle_audit(NEW."orgId", 'lifecycle.risk_alert.created', 'risk_alert', NEW.id::text, NULL,
        jsonb_build_object('ruleId', NEW."ruleId", 'severity', NEW.severity, 'detection', NEW.detection, 'entityType', NEW."entityType", 'entityId', NEW."entityId"));
    ELSIF NEW.status IS DISTINCT FROM OLD.status OR NEW."assigneeUserId" IS DISTINCT FROM OLD."assigneeUserId" THEN
      PERFORM _lifecycle_audit(NEW."orgId", 'lifecycle.risk_alert.status_changed', 'risk_alert', NEW.id::text,
        jsonb_build_object('status', OLD.status, 'assignee', OLD."assigneeUserId"), jsonb_build_object('status', NEW.status, 'assignee', NEW."assigneeUserId", 'resolutionCode', NEW."resolutionCode"));
    END IF;
  WHEN 'funding_requests', 'investment_opportunities' THEN
    IF TG_OP = 'INSERT' OR NEW.status IS DISTINCT FROM OLD.status THEN
      PERFORM _lifecycle_audit(NEW."orgId", 'lifecycle.' || TG_TABLE_NAME || CASE WHEN TG_OP = 'INSERT' THEN '.created' ELSE '.status_changed' END,
        TG_TABLE_NAME, NEW.id::text, CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE jsonb_build_object('status', OLD.status) END,
        jsonb_build_object('status', NEW.status, 'simulated', true));
    END IF;
  ELSE NULL;
  END CASE;
  RETURN NULL;
END $$;
CREATE TRIGGER payments_lifecycle AFTER INSERT OR UPDATE ON payments FOR EACH ROW EXECUTE FUNCTION lifecycle_audit_trigger();
CREATE TRIGGER cheques_lifecycle AFTER UPDATE ON cheques FOR EACH ROW EXECUTE FUNCTION lifecycle_audit_trigger();
CREATE TRIGGER ocr_jobs_lifecycle AFTER UPDATE ON ocr_jobs FOR EACH ROW EXECUTE FUNCTION lifecycle_audit_trigger();
CREATE TRIGGER memberships_lifecycle AFTER INSERT OR UPDATE OR DELETE ON memberships FOR EACH ROW EXECUTE FUNCTION lifecycle_audit_trigger();
CREATE TRIGGER audit_engagements_lifecycle AFTER INSERT OR UPDATE ON audit_engagements FOR EACH ROW EXECUTE FUNCTION lifecycle_audit_trigger();
CREATE TRIGGER risk_alerts_lifecycle AFTER INSERT OR UPDATE ON risk_alerts FOR EACH ROW EXECUTE FUNCTION lifecycle_audit_trigger();
CREATE TRIGGER funding_requests_lifecycle AFTER INSERT OR UPDATE ON funding_requests FOR EACH ROW EXECUTE FUNCTION lifecycle_audit_trigger();
CREATE TRIGGER investment_opportunities_lifecycle AFTER INSERT OR UPDATE ON investment_opportunities FOR EACH ROW EXECUTE FUNCTION lifecycle_audit_trigger();

-- ───────────── Supplier ratings (transparent, append-only history) ─────────────
ALTER TABLE supplier_ratings
  ADD COLUMN method text NOT NULL DEFAULT 'supplier-rating-v1',
  ADD COLUMN inputs jsonb NOT NULL DEFAULT '{}',
  ADD COLUMN "dataSource" text NOT NULL DEFAULT 'acculedger_records',
  ADD COLUMN "periodStart" date, ADD COLUMN "periodEnd" date,
  ADD COLUMN "createdBy" uuid;
CREATE TRIGGER supplier_ratings_append_only BEFORE UPDATE OR DELETE ON supplier_ratings FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
REVOKE UPDATE, DELETE ON supplier_ratings FROM acculedger_app;

-- ───────────── Funding requests (simulated) ─────────────
ALTER TABLE funding_requests
  ADD COLUMN title text NOT NULL DEFAULT 'Funding request',
  ADD COLUMN "createdBy" uuid,
  ADD COLUMN "reviewNote" text CHECK ("reviewNote" IS NULL OR length("reviewNote") <= 2000),
  ADD COLUMN "reviewedBy" uuid, ADD COLUMN "reviewedAt" timestamptz(6),
  ADD COLUMN "submittedAt" timestamptz(6),
  ADD COLUMN "updatedAt" timestamptz(6) NOT NULL DEFAULT now();
ALTER TABLE funding_requests ADD CONSTRAINT funding_requests_valid CHECK (
  "isSimulated" AND "amountPaise" > 0 AND "amountPaise" <= 100000000000 AND length(purpose) BETWEEN 10 AND 2000
  AND (status::text NOT IN ('SIM_APPROVED', 'SIM_REJECTED') OR ("reviewedBy" IS NOT NULL AND "reviewedAt" IS NOT NULL AND "reviewNote" IS NOT NULL)));

-- ───────────── Investment listings (simulated) ─────────────
ALTER TABLE investment_opportunities
  ADD COLUMN "riskDisclosure" text NOT NULL DEFAULT '',
  ADD COLUMN "minCommitmentPaise" bigint NOT NULL DEFAULT 100000,
  ADD COLUMN "publishedAt" timestamptz(6),
  ADD COLUMN "closesOn" date,
  ADD COLUMN "kybStatus" text NOT NULL DEFAULT 'NOT_CHECKED' CHECK ("kybStatus" IN ('NOT_CHECKED', 'MOCK_PASSED', 'MOCK_FAILED')),
  ADD COLUMN "kybCheckedAt" timestamptz(6),
  ADD COLUMN "createdBy" uuid,
  ADD COLUMN "updatedAt" timestamptz(6) NOT NULL DEFAULT now();
ALTER TABLE investment_opportunities ADD CONSTRAINT investment_opportunities_valid CHECK (
  "isSimulated" AND "targetAmountPaise" > 0 AND "minCommitmentPaise" > 0 AND "minCommitmentPaise" <= "targetAmountPaise"
  AND ("publishedAt" IS NULL OR (length("riskDisclosure") >= 80 AND "kybStatus" = 'MOCK_PASSED')));
-- Published listings are visible to any signed-in business user (simulation), never drafts.
CREATE POLICY io_published_select ON investment_opportunities FOR SELECT USING ("publishedAt" IS NOT NULL AND status::text IN ('SUBMITTED', 'CLOSED') AND app_user_id() IS NOT NULL);

ALTER TABLE investments
  ADD COLUMN kind text NOT NULL DEFAULT 'COMMITMENT' CHECK (kind IN ('INTEREST', 'COMMITMENT')),
  ADD COLUMN "investorOrgId" uuid REFERENCES organizations(id) ON DELETE RESTRICT,
  ADD COLUMN "idempotencyKey" text,
  ADD COLUMN "riskAcknowledgedAt" timestamptz(6);
ALTER TABLE investments ADD CONSTRAINT investments_valid CHECK ("isSimulated" AND "amountPaise" >= 0 AND (kind = 'INTEREST' OR ("amountPaise" > 0 AND "riskAcknowledgedAt" IS NOT NULL)));
CREATE UNIQUE INDEX investments_idempotency ON investments ("investorUserId", "idempotencyKey") WHERE "idempotencyKey" IS NOT NULL;
CREATE POLICY inv_investor_select ON investments FOR SELECT USING ("investorUserId" = app_user_id());

-- ───────────── Simulated double-entry ledger ─────────────
CREATE TABLE sim_journals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "orgId" uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('SIM_COMMITMENT', 'SIM_COMMITMENT_CANCELLED', 'SIM_FUNDING_APPROVED')),
  "idempotencyKey" text NOT NULL,
  memo text NOT NULL DEFAULT 'SIMULATION — no real money moved',
  "createdBy" uuid,
  "createdAt" timestamptz(6) NOT NULL DEFAULT now(),
  UNIQUE ("orgId", "idempotencyKey")
);
ALTER TABLE simulated_ledger_entries
  ADD COLUMN "journalId" uuid REFERENCES sim_journals(id) ON DELETE CASCADE,
  ADD COLUMN account text CHECK (account IS NULL OR account IN ('SIM_COMMITMENTS_RECEIVABLE', 'SIM_COMMITTED_CAPITAL', 'SIM_FUNDING_RECEIVABLE', 'SIM_FUNDING_PAYABLE'));
ALTER TABLE simulated_ledger_entries ADD CONSTRAINT sim_entries_one_sided CHECK ("debitPaise" >= 0 AND "creditPaise" >= 0 AND (("debitPaise" = 0) <> ("creditPaise" = 0))) NOT VALID;
CREATE FUNCTION sim_journal_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE j uuid := COALESCE(NEW."journalId", OLD."journalId"); d bigint; c bigint;
BEGIN
  IF j IS NULL THEN RETURN NULL; END IF;
  SELECT COALESCE(sum("debitPaise"), 0), COALESCE(sum("creditPaise"), 0) INTO d, c FROM simulated_ledger_entries WHERE "journalId" = j;
  IF d <> c THEN RAISE EXCEPTION 'simulated journal % is not balanced (% vs %)', j, d, c USING ERRCODE = '23514'; END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER sim_entries_balanced AFTER INSERT OR UPDATE OR DELETE ON simulated_ledger_entries DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sim_journal_balanced();
CREATE TRIGGER sim_entries_append_only BEFORE UPDATE OR DELETE ON simulated_ledger_entries FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
ALTER TABLE sim_journals ENABLE ROW LEVEL SECURITY; ALTER TABLE sim_journals FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_select ON sim_journals FOR SELECT USING ("orgId" = app_org_id());
CREATE POLICY tenant_insert ON sim_journals FOR INSERT WITH CHECK ("orgId" = app_org_id() AND app_can_write());
REVOKE ALL ON sim_journals FROM acculedger_app; GRANT SELECT, INSERT ON sim_journals TO acculedger_app;
REVOKE UPDATE, DELETE ON simulated_ledger_entries FROM acculedger_app;

-- Records a simulated commitment/interest from a user of ANOTHER business into a published listing, with a balanced
-- simulated journal in the listing org. Idempotent per (investor, key). No money moves; nothing is a security.
CREATE FUNCTION sim_commit(p_opportunity uuid, p_kind text, p_amount bigint, p_key text, p_risk_ack boolean)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c record; o record; existing uuid; inv uuid; jid uuid; saved_org text := current_setting('app.org_id', true); saved_mode text := current_setting('app.access_mode', true);
BEGIN
  SELECT * INTO c FROM _caller();
  IF c.mode <> 'member' OR c.role IS NULL THEN RAISE EXCEPTION 'only business members may record interest' USING ERRCODE = '42501'; END IF;
  IF p_kind NOT IN ('INTEREST', 'COMMITMENT') OR p_key IS NULL OR length(p_key) NOT BETWEEN 8 AND 80 THEN RAISE EXCEPTION 'invalid request' USING ERRCODE = '22023'; END IF;
  SELECT id INTO existing FROM investments WHERE "investorUserId" = c.uid AND "idempotencyKey" = p_key; -- investor policy makes it visible
  IF existing IS NOT NULL THEN RETURN existing; END IF;
  SELECT * INTO o FROM investment_opportunities WHERE id = p_opportunity; -- published listings are visible to members
  IF o IS NULL OR o."publishedAt" IS NULL OR o.status::text <> 'SUBMITTED' OR (o."closesOn" IS NOT NULL AND o."closesOn" < current_date) THEN
    RAISE EXCEPTION 'listing is not open' USING ERRCODE = 'P0002'; END IF;
  IF o."orgId" = c.oid THEN RAISE EXCEPTION 'a business cannot commit to its own listing' USING ERRCODE = '42501'; END IF;
  IF p_kind = 'COMMITMENT' AND (p_amount IS NULL OR p_amount < o."minCommitmentPaise" OR p_amount > o."targetAmountPaise" OR NOT COALESCE(p_risk_ack, false)) THEN
    RAISE EXCEPTION 'commitment must be within limits and acknowledge the risk disclosure' USING ERRCODE = '23514'; END IF;
  PERFORM _set_ctx(o."orgId", 'member');
  INSERT INTO investments ("orgId", "opportunityId", "investorUserId", "investorOrgId", "amountPaise", status, kind, "idempotencyKey", "riskAcknowledgedAt")
    VALUES (o."orgId", o.id, c.uid, c.oid, CASE WHEN p_kind = 'INTEREST' THEN 0 ELSE p_amount END, 'SUBMITTED', p_kind, p_key, CASE WHEN p_risk_ack THEN now() END)
    RETURNING id INTO inv;
  IF p_kind = 'COMMITMENT' THEN
    INSERT INTO sim_journals ("orgId", kind, "idempotencyKey", "createdBy") VALUES (o."orgId", 'SIM_COMMITMENT', 'commit:' || inv, c.uid) RETURNING id INTO jid;
    INSERT INTO simulated_ledger_entries ("orgId", "investmentId", "journalId", account, "debitPaise", "creditPaise", memo) VALUES
      (o."orgId", inv, jid, 'SIM_COMMITMENTS_RECEIVABLE', p_amount, 0, 'SIMULATION — pledged, not received'),
      (o."orgId", inv, jid, 'SIM_COMMITTED_CAPITAL', 0, p_amount, 'SIMULATION — not a security, no money moved');
  END IF;
  PERFORM _lifecycle_audit(o."orgId", 'sim.investment.' || lower(p_kind), 'investment', inv::text, NULL, jsonb_build_object('amountPaise', p_amount::text, 'simulated', true));
  PERFORM _lifecycle_audit(c.oid, 'sim.investment.' || lower(p_kind) || '_made', 'investment', inv::text, NULL, jsonb_build_object('opportunityId', o.id, 'simulated', true));
  PERFORM set_config('app.org_id', COALESCE(saved_org, ''), true); PERFORM set_config('app.access_mode', COALESCE(saved_mode, ''), true);
  RETURN inv;
END $$;

-- Simulated progress of a published listing (sum of simulated commitments). Visible to anyone who can see the listing.
CREATE FUNCTION sim_listing_progress(p_opportunity uuid) RETURNS TABLE ("committedPaise" bigint, commitments bigint, interests bigint)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE o record; saved_org text := current_setting('app.org_id', true); saved_mode text := current_setting('app.access_mode', true);
BEGIN
  SELECT * INTO o FROM investment_opportunities WHERE id = p_opportunity; -- RLS: own listing or published
  IF o IS NULL THEN RETURN; END IF;
  PERFORM _set_ctx(o."orgId", 'auditor'); -- read-only switch to aggregate
  RETURN QUERY SELECT COALESCE(sum("amountPaise") FILTER (WHERE kind = 'COMMITMENT' AND status::text = 'SUBMITTED'), 0)::bigint,
                      count(*) FILTER (WHERE kind = 'COMMITMENT' AND status::text = 'SUBMITTED'), count(*) FILTER (WHERE kind = 'INTEREST')
    FROM investments WHERE "opportunityId" = p_opportunity;
  PERFORM set_config('app.org_id', COALESCE(saved_org, ''), true); PERFORM set_config('app.access_mode', COALESCE(saved_mode, ''), true);
END $$;
REVOKE EXECUTE ON FUNCTION sim_commit(uuid, text, bigint, text, boolean), sim_listing_progress(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sim_commit(uuid, text, bigint, text, boolean), sim_listing_progress(uuid) TO acculedger_app;
GRANT EXECUTE ON FUNCTION audit_chain_verify(bigint, bigint), audit_chain_head(), invoice_integrity_status(uuid) TO acculedger_app;
