-- Phase 3: a link a seller sends a buyer (often on WhatsApp) to see a bill without an account.
-- The link carries a random token; only its SHA-256 is stored. The bill is shown from a snapshot taken when the link was
-- made (no PAN, no bank details), so later edits never change what was sent. A buyer can answer once: "This is right"
-- or "Something's wrong" with a note. Neither answer changes the bill, a payment or the books: the seller decides.
CREATE TABLE bill_links (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "orgId"          UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  "invoiceId"      UUID NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  "tokenHash"      TEXT NOT NULL UNIQUE,
  snapshot         JSONB NOT NULL,
  "snapshotHash"   TEXT NOT NULL,
  "createdBy"      UUID NOT NULL,
  "createdAt"      TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "expiresAt"      TIMESTAMPTZ(6) NOT NULL,
  "revokedAt"      TIMESTAMPTZ(6),
  "revokedBy"      UUID,
  "firstViewedAt"  TIMESTAMPTZ(6),
  "viewCount"      INTEGER NOT NULL DEFAULT 0,
  response         TEXT,
  "responseNote"   TEXT,
  "respondedAt"    TIMESTAMPTZ(6),
  "joinStartedAt"  TIMESTAMPTZ(6),
  CONSTRAINT bill_links_hash CHECK ("tokenHash" ~ '^[0-9a-f]{64}$' AND "snapshotHash" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT bill_links_expiry CHECK ("expiresAt" > "createdAt" AND "expiresAt" <= "createdAt" + interval '366 days'),
  CONSTRAINT bill_links_response CHECK (response IS NULL OR response IN ('ACCEPTED', 'PROBLEM')),
  CONSTRAINT bill_links_note CHECK ("responseNote" IS NULL OR length("responseNote") BETWEEN 1 AND 500),
  CONSTRAINT bill_links_answered CHECK ((response IS NULL) = ("respondedAt" IS NULL)),
  CONSTRAINT bill_links_note_only_problem CHECK (response = 'PROBLEM' OR "responseNote" IS NULL)
);
CREATE INDEX bill_links_invoice ON bill_links ("orgId", "invoiceId", "createdAt" DESC);
-- RLS is enabled but not forced (as for automation_settings): the app role is always filtered by organization, while
-- the two SECURITY DEFINER functions below, which run as the owner, can find a link by its token hash alone.
ALTER TABLE bill_links ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_select ON bill_links FOR SELECT USING ("orgId" = app_org_id());
CREATE POLICY tenant_insert ON bill_links FOR INSERT WITH CHECK ("orgId" = app_org_id() AND app_can_write());
CREATE POLICY tenant_update ON bill_links FOR UPDATE USING ("orgId" = app_org_id() AND app_can_write()) WITH CHECK ("orgId" = app_org_id() AND app_can_write());
GRANT SELECT, INSERT ON bill_links TO acculedger_app;
-- Members may only revoke. Views and answers are written by the functions below, never directly.
GRANT UPDATE ("revokedAt", "revokedBy") ON bill_links TO acculedger_app;

-- Immutable once made: only revoking (once), and the counters/answer the functions set, may change.
CREATE FUNCTION bill_links_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."orgId" <> OLD."orgId" OR NEW."invoiceId" <> OLD."invoiceId" OR NEW."tokenHash" <> OLD."tokenHash" OR NEW.snapshot <> OLD.snapshot
     OR NEW."snapshotHash" <> OLD."snapshotHash" OR NEW."createdBy" <> OLD."createdBy" OR NEW."createdAt" <> OLD."createdAt" OR NEW."expiresAt" <> OLD."expiresAt" THEN
    RAISE EXCEPTION 'bill link contents cannot change' USING ERRCODE = '42501';
  END IF;
  IF OLD."revokedAt" IS NOT NULL AND NEW."revokedAt" IS DISTINCT FROM OLD."revokedAt" THEN RAISE EXCEPTION 'bill link already revoked' USING ERRCODE = '23514'; END IF;
  IF OLD.response IS NOT NULL AND (NEW.response IS DISTINCT FROM OLD.response OR NEW."responseNote" IS DISTINCT FROM OLD."responseNote" OR NEW."respondedAt" IS DISTINCT FROM OLD."respondedAt") THEN
    RAISE EXCEPTION 'the buyer already answered' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER bill_links_guard BEFORE UPDATE ON bill_links FOR EACH ROW EXECUTE FUNCTION bill_links_guard();
CREATE TRIGGER bill_links_no_delete BEFORE DELETE ON bill_links FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- Public view by token hash. Returns NULL for an unknown, revoked or expired link (one answer for all three).
-- p_count: count this as a view (the page) or not (the join redirect).
CREATE FUNCTION bill_link_view(p_hash TEXT, p_count BOOLEAN DEFAULT true) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE l bill_links; st TEXT; open_paise BIGINT;
BEGIN
  IF p_hash IS NULL OR p_hash !~ '^[0-9a-f]{64}$' THEN RETURN NULL; END IF;
  PERFORM _set_ctx(NULL, 'none');
  SELECT * INTO l FROM bill_links WHERE "tokenHash" = p_hash;
  IF NOT FOUND THEN RETURN NULL; END IF;
  PERFORM _set_ctx(l."orgId", 'member');
  IF l."revokedAt" IS NOT NULL OR l."expiresAt" <= now() THEN PERFORM _set_ctx(NULL, 'none'); RETURN NULL; END IF;
  SELECT status::text, "totalPaise" - "paidPaise" - "creditedPaise" INTO st, open_paise FROM invoices WHERE id = l."invoiceId";
  IF p_count THEN
    UPDATE bill_links SET "viewCount" = "viewCount" + 1, "firstViewedAt" = COALESCE("firstViewedAt", now()) WHERE id = l.id;
  ELSE
    UPDATE bill_links SET "joinStartedAt" = COALESCE("joinStartedAt", now()) WHERE id = l.id;
  END IF;
  PERFORM _set_ctx(NULL, 'none');
  RETURN jsonb_build_object('id', l.id, 'snapshot', l.snapshot, 'snapshotHash', l."snapshotHash", 'status', st,
    'paid', st = 'PAID', 'cancelled', st IN ('CANCELLED', 'VOID'), 'openPaise', GREATEST(open_paise, 0),
    'response', l.response, 'respondedAt', l."respondedAt", 'expiresAt', l."expiresAt");
END $$;

-- Public answer, once per link. Notifies the seller's Owners and Accountants and writes the seller's audit trail.
CREATE FUNCTION bill_link_respond(p_hash TEXT, p_response TEXT, p_note TEXT) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE l bill_links; num TEXT; st TEXT; note TEXT := NULLIF(btrim(COALESCE(p_note, '')), '');
BEGIN
  IF p_hash IS NULL OR p_hash !~ '^[0-9a-f]{64}$' THEN RETURN jsonb_build_object('ok', false, 'reason', 'not_found'); END IF;
  IF p_response NOT IN ('ACCEPTED', 'PROBLEM') THEN RETURN jsonb_build_object('ok', false, 'reason', 'bad_input'); END IF;
  IF p_response = 'PROBLEM' AND (note IS NULL OR length(note) > 500) THEN RETURN jsonb_build_object('ok', false, 'reason', 'note'); END IF;
  IF p_response = 'ACCEPTED' THEN note := NULL; END IF;
  PERFORM _set_ctx(NULL, 'none');
  SELECT * INTO l FROM bill_links WHERE "tokenHash" = p_hash;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'reason', 'not_found'); END IF;
  PERFORM _set_ctx(l."orgId", 'member');
  IF l."revokedAt" IS NOT NULL OR l."expiresAt" <= now() THEN PERFORM _set_ctx(NULL, 'none'); RETURN jsonb_build_object('ok', false, 'reason', 'not_found'); END IF;
  IF l.response IS NOT NULL THEN PERFORM _set_ctx(NULL, 'none'); RETURN jsonb_build_object('ok', false, 'reason', 'answered', 'response', l.response); END IF;
  SELECT number, status::text INTO num, st FROM invoices WHERE id = l."invoiceId";
  IF st IN ('CANCELLED', 'VOID') THEN PERFORM _set_ctx(NULL, 'none'); RETURN jsonb_build_object('ok', false, 'reason', 'cancelled'); END IF;
  UPDATE bill_links SET response = p_response, "responseNote" = note, "respondedAt" = now() WHERE id = l.id;
  -- The buyer has no account: the change log records the answer as made through the link, by the system user.
  PERFORM set_config('app.user_id', app_system_user()::text, true);
  PERFORM _audit(l."orgId", CASE WHEN p_response = 'ACCEPTED' THEN 'bill_link.buyer_accepted' ELSE 'bill_link.buyer_problem' END, 'invoice', l."invoiceId",
                 jsonb_build_object('linkId', l.id, 'snapshotHash', l."snapshotHash", 'hasNote', note IS NOT NULL));
  PERFORM _notify(l."orgId", ARRAY['OWNER', 'ACCOUNTANT'], NULL,
    CASE WHEN p_response = 'ACCEPTED' THEN 'bill_link.accepted' ELSE 'bill_link.problem' END,
    CASE WHEN p_response = 'ACCEPTED' THEN 'The buyer says bill ' || num || ' is right' ELSE 'The buyer says something is wrong with bill ' || num END,
    CASE WHEN p_response = 'ACCEPTED' THEN 'They answered on the bill link you sent. Nothing in your books changed.'
         ELSE 'Their note: ' || note || ' — nothing in your books changed; open the bill to decide what to do.' END,
    'invoice', l."invoiceId");
  PERFORM set_config('app.user_id', '', true);
  PERFORM _set_ctx(NULL, 'none');
  RETURN jsonb_build_object('ok', true, 'response', p_response);
END $$;
REVOKE ALL ON FUNCTION bill_link_view(TEXT, BOOLEAN), bill_link_respond(TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION bill_link_view(TEXT, BOOLEAN), bill_link_respond(TEXT, TEXT, TEXT) TO acculedger_app;
