-- Database-level tests for migration 0010: notify_members() guard, recipients, de-duplication, and the
-- scheduled_orgs list that only the scheduled-job system user can read.
\set ON_ERROR_STOP 1
\set QUIET 1
SET client_min_messages = notice;
\o /dev/null
BEGIN;
CREATE FUNCTION pg_temp.ctx(u uuid, o uuid, m text) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('app.user_id', u::text, true), set_config('app.org_id', COALESCE(o::text, ''), true), set_config('app.access_mode', m, true) $$;
CREATE FUNCTION pg_temp.ok(cond boolean, label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF NOT COALESCE(cond, false) THEN RAISE EXCEPTION 'FAIL: %', label; END IF; RAISE NOTICE 'ok   %', label; END $$;
CREATE FUNCTION pg_temp.err(q text, state text, label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN EXECUTE q;
  EXCEPTION WHEN OTHERS THEN
    IF state IS NOT NULL AND SQLSTATE <> state THEN RAISE EXCEPTION 'FAIL: % (expected %, got % %)', label, state, SQLSTATE, SQLERRM; END IF;
    RAISE NOTICE 'ok   % [%]', label, SQLSTATE; RETURN;
  END;
  RAISE EXCEPTION 'FAIL: % (expected an error, none raised)', label;
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.ctx(uuid, uuid, text), pg_temp.ok(boolean, text), pg_temp.err(text, text, text) TO PUBLIC;

SET ROLE acculedger_owner;
INSERT INTO users (id, name, email, persona, "updatedAt") VALUES
  ('00000000-0000-0000-0000-0000000000a1', 'A owner', 'a@t.in', 'SUPPLIER', now()),
  ('00000000-0000-0000-0000-0000000000a2', 'A accountant', 'aa@t.in', 'SUPPLIER', now()),
  ('00000000-0000-0000-0000-0000000000a3', 'A staff', 'as@t.in', 'SUPPLIER', now()),
  ('00000000-0000-0000-0000-0000000000b1', 'B owner', 'b@t.in', 'RETAILER', now()),
  ('00000000-0000-0000-0000-0000000000c1', 'Auditor', 'au@t.in', 'AUDITOR', now()),
  ('00000000-0000-0000-0000-000000000000', 'System', 'system@acculedger.internal', 'ADMIN', now());
CREATE FUNCTION pg_temp.seed_org(o uuid, owner uuid, nm text, t text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.ctx(owner, NULL, 'none');
  INSERT INTO organizations (id, name, "orgType", "createdBy", "updatedAt") VALUES (o, nm, t::"BusinessPersona", owner, now());
  PERFORM pg_temp.ctx(owner, o, 'member');
  INSERT INTO memberships ("orgId", "userId", role, "updatedAt") VALUES (o, owner, 'OWNER', now());
END $$;
SELECT pg_temp.seed_org('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000a1', 'Org A', 'SUPPLIER');
SELECT pg_temp.seed_org('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0000-0000000000b1', 'Org B', 'RETAILER');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-00000000000a', 'member');
INSERT INTO memberships ("orgId", "userId", role, "updatedAt") VALUES
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000a2', 'ACCOUNTANT', now()),
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000a3', 'STAFF', now());
INSERT INTO audit_engagements (id, "orgId", "auditorUserId", "periodStart", "periodEnd", scopes, status, "grantedBy") VALUES
  ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000c1', current_date - 365, current_date, '{sales}', 'ACTIVE', '00000000-0000-0000-0000-0000000000a1');
RESET ROLE;

-- counts below are read as the owner role with RLS lifted for the check only
CREATE FUNCTION pg_temp.count_for(u uuid, k text) RETURNS bigint LANGUAGE sql AS $$ SELECT count(*) FROM notifications WHERE "userId" = u AND kind = k $$;

SET ROLE acculedger_app;
\echo '== notify_members: recipients and de-duplication'
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-00000000000a', 'member');
SELECT pg_temp.ok(notify_members('00000000-0000-0000-0000-00000000000a', ARRAY['OWNER','ACCOUNTANT'], NULL, 'invoice.overdue', 'Overdue', 'INV-1 is overdue', 'invoice', NULL, 'overdue:1') = 2, 'owner and accountant notified, staff not');
SELECT pg_temp.ok(notify_members('00000000-0000-0000-0000-00000000000a', ARRAY['OWNER','ACCOUNTANT'], NULL, 'invoice.overdue', 'Overdue', 'INV-1 is overdue', 'invoice', NULL, 'overdue:1') = 0, 'same dedup key: nothing sent twice');
SELECT pg_temp.ok(notify_members('00000000-0000-0000-0000-00000000000a', ARRAY['OWNER'], NULL, 'summary.monthly', 'Summary', 'November', NULL, NULL, NULL) = 1, 'no dedup key: always sent');
SELECT pg_temp.ok(notify_members('00000000-0000-0000-0000-00000000000a', NULL, '00000000-0000-0000-0000-0000000000a3', 'ocr.ready', 'Bill ready', 'Check it', 'ocr_job', NULL, 'ocr:1') = 1, 'a single member can be targeted');
SELECT pg_temp.ok(notify_members('00000000-0000-0000-0000-00000000000a', NULL, '00000000-0000-0000-0000-0000000000c1', 'team.auditor_access', 'Access granted', 'You can review Org A', NULL, NULL, 'eng:1') = 1, 'an auditor engaged on the organization can be targeted');
SELECT pg_temp.ok(notify_members('00000000-0000-0000-0000-00000000000a', NULL, '00000000-0000-0000-0000-0000000000b1', 'ocr.ready', 'x', 'y', NULL, NULL, NULL) = 0, 'a user outside the organization receives nothing');
SELECT pg_temp.ok((SELECT count(*) = 1 FROM notifications WHERE kind = 'invoice.overdue'), 'recipients see only their own notification (RLS)');

\echo '== notify_members: guard'
SELECT pg_temp.err($$SELECT notify_members('00000000-0000-0000-0000-00000000000b', ARRAY['OWNER'], NULL, 'x.y', 'spam', 'spam', NULL, NULL, NULL)$$, '42501', 'cannot notify another organization');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-00000000000a', 'member');
SELECT pg_temp.err($$SELECT notify_members('00000000-0000-0000-0000-00000000000a', ARRAY['OWNER'], NULL, 'x.y', 'spam', 'spam', NULL, NULL, NULL)$$, '42501', 'a non-member cannot notify by setting the org context');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-00000000000a', 'auditor');
SELECT pg_temp.err($$SELECT notify_members('00000000-0000-0000-0000-00000000000a', ARRAY['OWNER'], NULL, 'x.y', 'a', 'b', NULL, NULL, NULL)$$, '42501', 'read-only (auditor) access cannot notify');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-00000000000a', 'member');
SELECT pg_temp.err($$SELECT notify_members('00000000-0000-0000-0000-00000000000a', ARRAY['OWNER'], NULL, 'Bad Kind', 'a', 'b', NULL, NULL, NULL)$$, '22023', 'malformed kind rejected');
SELECT pg_temp.err($$SELECT notify_members('00000000-0000-0000-0000-00000000000a', ARRAY['OWNER'], NULL, 'x.y', '', 'b', NULL, NULL, NULL)$$, '22023', 'empty title rejected');
SELECT pg_temp.err($$INSERT INTO notifications ("userId", kind, title, body) VALUES ('00000000-0000-0000-0000-0000000000a1', 'x.y', 'a', 'b')$$, '42501', 'app still cannot insert notifications directly');
SELECT pg_temp.err($$SELECT * FROM notification_dedup$$, '42501', 'app cannot read or forge dedup keys');

\echo '== system user and scheduled_orgs'
SELECT pg_temp.ctx('00000000-0000-0000-0000-000000000000', NULL, 'none');
SELECT pg_temp.ok((SELECT count(*) = 2 FROM scheduled_orgs), 'system user lists every organization (trigger-filled)');
SELECT pg_temp.ctx('00000000-0000-0000-0000-000000000000', '00000000-0000-0000-0000-00000000000b', 'member');
SELECT pg_temp.ok(notify_members('00000000-0000-0000-0000-00000000000b', ARRAY['OWNER'], NULL, 'gst.due_soon', 'GST due', 'GSTR-1 due on the 11th', NULL, NULL, 'gst:1') = 1, 'system user notifies within the selected organization');
SELECT pg_temp.err($$SELECT notify_members('00000000-0000-0000-0000-00000000000a', ARRAY['OWNER'], NULL, 'x.y', 'a', 'b', NULL, NULL, NULL)$$, '42501', 'system user is still bound to the selected organization');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-00000000000a', 'member');
SELECT pg_temp.ok((SELECT count(*) = 0 FROM scheduled_orgs), 'members cannot read the scheduler list');
SELECT pg_temp.err($$INSERT INTO scheduled_orgs ("orgId") VALUES ('00000000-0000-0000-0000-00000000000b')$$, '42501', 'members cannot change the scheduler list');
RESET ROLE;

SET ROLE acculedger_owner;
ALTER TABLE notifications NO FORCE ROW LEVEL SECURITY;
SELECT pg_temp.ok(pg_temp.count_for('00000000-0000-0000-0000-0000000000a3', 'invoice.overdue') = 0, 'staff did not get the overdue alert');
SELECT pg_temp.ok(pg_temp.count_for('00000000-0000-0000-0000-0000000000a2', 'invoice.overdue') = 1, 'accountant got exactly one overdue alert');
ALTER TABLE notifications FORCE ROW LEVEL SECURITY;
RESET ROLE;
ROLLBACK;
\o
\echo 'notifications: all checks passed'
