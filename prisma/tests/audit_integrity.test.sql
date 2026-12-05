-- Database-level tests for migration 0007: hash-chained audit log, invoice integrity snapshots, lifecycle audit,
-- alert investigation permissions (members vs engaged auditors), simulated investment ledger and listing visibility.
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
  ('00000000-0000-0000-0000-0000000000a1', 'A owner', 'a@t.in', 'RETAILER', now()),
  ('00000000-0000-0000-0000-0000000000a2', 'A staff', 'as@t.in', 'RETAILER', now()),
  ('00000000-0000-0000-0000-0000000000b1', 'B owner', 'b@t.in', 'RETAILER', now()),
  ('00000000-0000-0000-0000-0000000000c1', 'Auditor full', 'au@t.in', 'AUDITOR', now()),
  ('00000000-0000-0000-0000-0000000000c2', 'Auditor no-risk', 'au2@t.in', 'AUDITOR', now());
CREATE FUNCTION pg_temp.seed_org(o uuid, owner uuid, nm text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.ctx(owner, NULL, 'none');
  INSERT INTO organizations (id, name, "orgType", "createdBy", "updatedAt") VALUES (o, nm, 'RETAILER', owner, now());
  PERFORM pg_temp.ctx(owner, o, 'member');
  INSERT INTO memberships ("orgId", "userId", role, "updatedAt") VALUES (o, owner, 'OWNER', now());
END $$;
SELECT pg_temp.seed_org('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000a1', 'Org A');
SELECT pg_temp.seed_org('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0000-0000000000b1', 'Org B');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-00000000000a', 'member');
INSERT INTO memberships ("orgId", "userId", role, "updatedAt") VALUES ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000a2', 'STAFF', now());
INSERT INTO audit_engagements (id, "orgId", "auditorUserId", "periodStart", "periodEnd", scopes, status, "grantedBy") VALUES
  ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000c1', current_date - 365, current_date + 30, '{sales,risk,audit_log}', 'ACTIVE', '00000000-0000-0000-0000-0000000000a1'),
  ('00000000-0000-0000-0000-0000000000e2', '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000c2', current_date - 365, current_date + 30, '{sales}', 'ACTIVE', '00000000-0000-0000-0000-0000000000a1');
RESET ROLE;

SET ROLE acculedger_app;
\echo '== hash-chained audit log'
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-00000000000a', 'member');
INSERT INTO audit_logs ("orgId", "actorUserId", action, "entityType", after) VALUES
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000a1', 'test.one', 'test', '{"n": 1}'),
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000a1', 'test.two', 'test', '{"n": 2.50}');
SELECT pg_temp.ok((SELECT bool_and(seq IS NOT NULL AND length(hash) = 64) FROM audit_logs), 'every row is sequenced and hashed');
SELECT pg_temp.ok((SELECT count(*) = 0 FROM (SELECT seq, "prevHash", lag(hash) OVER (ORDER BY seq) AS p FROM audit_logs) x WHERE seq > 1 AND "prevHash" <> p), 'each row links to the previous hash');
SELECT pg_temp.ok((SELECT "prevHash" = repeat('0', 64) FROM audit_logs WHERE seq = 1), 'chain starts from the genesis hash');
SELECT pg_temp.ok((SELECT ok AND checked >= 5 FROM audit_chain_verify()), 'untampered chain verifies (including lifecycle rows)');
SELECT pg_temp.ok((SELECT seq FROM audit_chain_head()) = (SELECT max(seq) FROM audit_logs), 'head matches the last entry');
SELECT pg_temp.err($$UPDATE audit_logs SET action = 'x'$$, '42501', 'app cannot edit audit rows');
SELECT pg_temp.err($$DELETE FROM audit_logs$$, '42501', 'app cannot delete audit rows');
SELECT pg_temp.err($$SELECT * FROM audit_chain_heads$$, '42501', 'app cannot read or move chain heads');
SELECT pg_temp.err($$SELECT _lifecycle_audit('00000000-0000-0000-0000-00000000000b', 'forged', 'x', NULL, NULL, NULL)$$, '42501', 'app cannot call the internal audit writer (0008)');
SELECT pg_temp.err($$SELECT invoice_integrity_snapshot(gen_random_uuid(), '00000000-0000-0000-0000-00000000000a')$$, '42501', 'app cannot call the snapshot writer directly (0008)');
INSERT INTO audit_logs ("orgId", action, "entityType", seq, "prevHash", hash) VALUES ('00000000-0000-0000-0000-00000000000a', 'forged', 'x', 1, 'f', 'f');
SELECT pg_temp.ok((SELECT seq = (SELECT seq FROM audit_chain_head()) AND hash <> 'f' AND "prevHash" <> 'f' FROM audit_logs WHERE action = 'forged'), 'client-supplied seq/hash are ignored and recomputed');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-00000000000b', 'member');
SELECT pg_temp.ok((SELECT ok FROM audit_chain_verify()) AND (SELECT count(*) FROM audit_logs WHERE action LIKE 'test.%') = 0, 'org B has its own chain and cannot see A''s');
RESET ROLE;
-- tamper as a superuser/owner who bypasses the append-only trigger
SET ROLE acculedger_owner;
ALTER TABLE audit_logs DISABLE TRIGGER audit_logs_append_only; ALTER TABLE audit_logs NO FORCE ROW LEVEL SECURITY;
UPDATE audit_logs SET after = '{"n": 3}' WHERE action = 'test.two';
ALTER TABLE audit_logs ENABLE TRIGGER audit_logs_append_only; ALTER TABLE audit_logs FORCE ROW LEVEL SECURITY;
RESET ROLE;
SET ROLE acculedger_app;
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-00000000000a', 'member');
SELECT pg_temp.ok((SELECT NOT ok AND reason = 'content does not match its hash' AND "firstBadSeq" = (SELECT seq FROM audit_logs WHERE action = 'test.two') FROM audit_chain_verify()), 'edited entry is detected at its sequence number');
RESET ROLE;
SET ROLE acculedger_owner;
ALTER TABLE audit_logs DISABLE TRIGGER audit_logs_append_only; ALTER TABLE audit_logs NO FORCE ROW LEVEL SECURITY;
UPDATE audit_logs SET after = '{"n": 2.50}' WHERE action = 'test.two';
DELETE FROM audit_logs WHERE action = 'test.one';
ALTER TABLE audit_logs ENABLE TRIGGER audit_logs_append_only; ALTER TABLE audit_logs FORCE ROW LEVEL SECURITY;
RESET ROLE;
SET ROLE acculedger_app;
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-00000000000a', 'member');
SELECT pg_temp.ok((SELECT NOT ok AND reason = 'missing entry' FROM audit_chain_verify()), 'deleted entry is detected');

\echo '== invoice integrity snapshots'
INSERT INTO invoices (id, "orgId", kind, number, "sellerGstin", status, "issueDate", "subtotalPaise", "cgstPaise", "sgstPaise", "taxPaise", "totalPaise", "createdBy", "updatedAt") VALUES
  ('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-00000000000a', 'SALES', 'INT-1', '24AAACA1234A1Z1', 'ISSUED', current_date, 100000, 9000, 9000, 18000, 118000, '00000000-0000-0000-0000-0000000000a1', now());
INSERT INTO invoice_items ("orgId", "invoiceId", "lineNo", description, quantity, "unitPricePaise", "taxRateBp", "taxablePaise", "taxPaise", "totalPaise") VALUES
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000d1', 1, 'Steel rod', 10, 10000, 1800, 100000, 18000, 118000);
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;
SELECT pg_temp.ok((SELECT count(*) FROM audit_logs WHERE action = 'integrity.invoice_snapshot' AND "entityId" = '00000000-0000-0000-0000-0000000000d1') = 1, 'one snapshot per committed change (invoice + items together)');
SELECT pg_temp.ok((SELECT matches AND "recordedVersion" = 1 FROM invoice_integrity_status('00000000-0000-0000-0000-0000000000d1')), 'current invoice matches its recorded fingerprint');
UPDATE invoices SET "paidPaise" = 50000, status = 'PARTIALLY_PAID' WHERE id = '00000000-0000-0000-0000-0000000000d1';
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;
SELECT pg_temp.ok((SELECT after->'changed' ? 'paidPaise' AND after->'changed' ? 'status' AND after->>'version' = '2' AND before ? 'hash' FROM audit_logs WHERE action = 'integrity.invoice_snapshot' ORDER BY seq DESC LIMIT 1), 'an update appends a new event with a minimized diff');
SELECT pg_temp.ok((SELECT count(*) FROM audit_logs WHERE action = 'integrity.invoice_snapshot') = 2 AND (SELECT matches FROM invoice_integrity_status('00000000-0000-0000-0000-0000000000d1')), 'prior proof events are kept unchanged');
UPDATE invoices SET "updatedAt" = now(), version = version + 1 WHERE id = '00000000-0000-0000-0000-0000000000d1';
SET CONSTRAINTS ALL IMMEDIATE;
SET CONSTRAINTS ALL DEFERRED;
SELECT pg_temp.ok((SELECT count(*) FROM audit_logs WHERE action = 'integrity.invoice_snapshot') = 2, 'changes to uncovered fields do not create events');
RESET ROLE;
SET ROLE acculedger_owner;
ALTER TABLE invoices NO FORCE ROW LEVEL SECURITY; ALTER TABLE invoices DISABLE TRIGGER invoices_integrity; -- simulates a direct database edit
UPDATE invoices SET "totalPaise" = 128000, "taxPaise" = 28000, "cgstPaise" = 14000, "sgstPaise" = 14000 WHERE id = '00000000-0000-0000-0000-0000000000d1';
ALTER TABLE invoices ENABLE TRIGGER invoices_integrity; ALTER TABLE invoices FORCE ROW LEVEL SECURITY;
RESET ROLE;
SET ROLE acculedger_app;
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-00000000000a', 'member');
SELECT pg_temp.ok((SELECT NOT matches FROM invoice_integrity_status('00000000-0000-0000-0000-0000000000d1')), 'an untracked edit is detected as a fingerprint mismatch');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-00000000000b', 'member');
SELECT pg_temp.ok((SELECT count(*) FROM invoice_integrity_status('00000000-0000-0000-0000-0000000000d1')) = 0, 'another org cannot read integrity status');

\echo '== lifecycle audit triggers'
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-00000000000a', 'member');
SELECT pg_temp.ok((SELECT count(*) FROM audit_logs WHERE action = 'lifecycle.membership.added') = 2 AND (SELECT count(*) FROM audit_logs WHERE action = 'lifecycle.engagement.created') = 2, 'membership and engagement grants are logged');
UPDATE memberships SET role = 'ACCOUNTANT' WHERE "userId" = '00000000-0000-0000-0000-0000000000a2';
SELECT pg_temp.ok((SELECT before->>'role' = 'STAFF' AND after->>'role' = 'ACCOUNTANT' FROM audit_logs WHERE action = 'lifecycle.membership.role_changed'), 'permission change logged with before/after role only');
INSERT INTO payments (id, "orgId", "invoiceId", direction, method, status, "amountPaise", "createdBy", "updatedAt") VALUES
  ('00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000d1', 'IN', 'CASH', 'MANUALLY_RECORDED', 50000, '00000000-0000-0000-0000-0000000000a1', now());
SELECT pg_temp.ok((SELECT after->>'amountPaise' = '50000' AND NOT (after ? 'reference') FROM audit_logs WHERE action = 'lifecycle.payment.created'), 'payment recording logged with minimized fields');

\echo '== alert investigation permissions'
INSERT INTO risk_alerts (id, "orgId", kind, severity, title, detail, "entityType", "entityId", "ruleId", "ruleVersion", detection, evidence, fingerprint) VALUES
  ('00000000-0000-0000-0000-0000000000a9', '00000000-0000-0000-0000-00000000000a', 'GST_ARITHMETIC', 'HIGH', 'GST heads do not add up', 'x', 'invoice', '00000000-0000-0000-0000-0000000000d1', 'GST.HEADS_SUM', 1, 'DETERMINISTIC', '{"facts":[]}', 'GST.HEADS_SUM:d1');
SELECT pg_temp.err($$INSERT INTO risk_alerts ("orgId", kind, severity, title, detail, fingerprint) VALUES ('00000000-0000-0000-0000-00000000000a', 'x', 'LOW', 'x', 'x', 'GST.HEADS_SUM:d1')$$, '23505', 'one alert per fingerprint');
SELECT pg_temp.ok((SELECT count(*) FROM audit_logs WHERE action = 'lifecycle.risk_alert.created') = 1, 'alert creation is logged');
SELECT pg_temp.err($$UPDATE risk_alerts SET status = 'RESOLVED' WHERE id = '00000000-0000-0000-0000-0000000000a9'$$, '23514', 'closing requires who/when/code/note');
SELECT pg_temp.err($$UPDATE risk_alerts SET "ruleId" = 'OTHER' WHERE id = '00000000-0000-0000-0000-0000000000a9'$$, '42501', 'rule and detection facts are immutable');
SELECT pg_temp.err($$DELETE FROM risk_alerts$$, '42501', 'alerts cannot be deleted');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-00000000000a', 'auditor');
SELECT pg_temp.ok((SELECT count(*) FROM risk_alerts) = 1, 'engaged auditor can read alerts of the engagement org');
INSERT INTO risk_alert_events ("orgId", "alertId", "actorUserId", "actorPersona", kind, body) VALUES ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000a9', '00000000-0000-0000-0000-0000000000c1', 'AUDITOR', 'COMMENT', 'Asked the accountant for the GST working.');
UPDATE risk_alerts SET status = 'RESOLVED', "resolvedBy" = '00000000-0000-0000-0000-0000000000c1', "resolvedAt" = now(), "resolutionCode" = 'CORRECTED', "resolutionNote" = 'Credit note issued' WHERE id = '00000000-0000-0000-0000-0000000000a9';
SELECT pg_temp.ok((SELECT status::text = 'RESOLVED' FROM risk_alerts), 'auditor with risk scope can resolve with a note');
SELECT pg_temp.err($$UPDATE risk_alerts SET severity = 'LOW'$$, '42501', 'auditor cannot change severity or evidence');
UPDATE invoices SET notes = 'x'; -- RLS: zero rows for a read-only auditor
SELECT pg_temp.ok((SELECT count(*) FROM invoices WHERE notes = 'x') = 0, 'auditor still cannot touch financial records (0 rows updated)');
SELECT pg_temp.err($$UPDATE risk_alert_events SET body = 'x'$$, '42501', 'investigation trail is append-only');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000c2', '00000000-0000-0000-0000-00000000000a', 'auditor');
SELECT pg_temp.err($$INSERT INTO risk_alert_events ("orgId", "alertId", kind, body) VALUES ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000a9', 'COMMENT', 'x')$$, '42501', 'auditor without risk scope cannot comment');
SELECT pg_temp.ok((SELECT count(*) FROM (SELECT 1 FROM risk_alerts WHERE status::text = 'OPEN') x) = 0, '... and sees no change');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-00000000000b', 'auditor');
SELECT pg_temp.err($$INSERT INTO risk_alert_events ("orgId", "alertId", kind, body) VALUES ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0000-0000000000a9', 'COMMENT', 'x')$$, NULL, 'auditor has no rights outside the engagement org');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a2', '00000000-0000-0000-0000-00000000000a', 'auditor');
SELECT pg_temp.err($$INSERT INTO ai_alert_explanations ("orgId", "alertId", provider, model, "promptVersion", "inputHash", status, explanation, "createdBy") VALUES ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000a9', 'p', 'm', 'v', 'h', 'OK', '{}', '00000000-0000-0000-0000-0000000000a2')$$, '42501', 'a member in read-only mode is not an auditor');

\echo '== simulated investments'
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-00000000000a', 'member');
INSERT INTO investment_opportunities (id, "orgId", title, description, "targetAmountPaise", status, "minCommitmentPaise") VALUES
  ('00000000-0000-0000-0000-000000000901', '00000000-0000-0000-0000-00000000000a', 'Cold storage', 'Expand capacity', 50000000, 'DRAFT', 100000);
SELECT pg_temp.err($$UPDATE investment_opportunities SET "publishedAt" = now(), status = 'SUBMITTED' WHERE id = '00000000-0000-0000-0000-000000000901'$$, '23514', 'cannot publish without a risk disclosure and mock KYB');
UPDATE investment_opportunities SET "riskDisclosure" = repeat('Simulation only. Not an offer of securities. You may lose everything. ', 2), "kybStatus" = 'MOCK_PASSED', "kybCheckedAt" = now() WHERE id = '00000000-0000-0000-0000-000000000901';
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-00000000000b', 'member');
SELECT pg_temp.ok((SELECT count(*) FROM investment_opportunities) = 0, 'draft listings are private');
SELECT pg_temp.err($$SELECT sim_commit('00000000-0000-0000-0000-000000000901', 'INTEREST', NULL, 'key-unpub-1', false)$$, 'P0002', 'cannot commit to an unpublished listing');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-00000000000a', 'member');
UPDATE investment_opportunities SET "publishedAt" = now(), status = 'SUBMITTED' WHERE id = '00000000-0000-0000-0000-000000000901';
SELECT pg_temp.err($$SELECT sim_commit('00000000-0000-0000-0000-000000000901', 'INTEREST', NULL, 'key-own-0001', false)$$, '42501', 'a business cannot commit to its own listing');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-00000000000b', 'member');
SELECT pg_temp.ok((SELECT count(*) FROM investment_opportunities) = 1, 'published listing is visible to other businesses');
SELECT pg_temp.err($$SELECT sim_commit('00000000-0000-0000-0000-000000000901', 'COMMITMENT', 500000, 'key-commit-01', false)$$, '23514', 'commitment requires risk acknowledgement');
CREATE TEMP TABLE c1 AS SELECT sim_commit('00000000-0000-0000-0000-000000000901', 'COMMITMENT', 500000, 'key-commit-01', true) AS id;
GRANT SELECT ON c1 TO PUBLIC;
SELECT pg_temp.ok((SELECT sim_commit('00000000-0000-0000-0000-000000000901', 'COMMITMENT', 500000, 'key-commit-01', true)) = (SELECT id FROM c1), 'retrying with the same key is idempotent');
SELECT pg_temp.ok((SELECT count(*) FROM investments) = 1, 'investor sees own commitment only');
SELECT pg_temp.ok((SELECT "committedPaise" = 500000 AND commitments = 1 FROM sim_listing_progress('00000000-0000-0000-0000-000000000901')), 'simulated progress aggregates commitments');
SELECT pg_temp.ok((SELECT count(*) FROM simulated_ledger_entries) = 0, 'investor cannot read the listing org''s simulated ledger');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-00000000000a', 'member');
SELECT pg_temp.ok((SELECT sum("debitPaise") = sum("creditPaise") AND count(*) = 2 FROM simulated_ledger_entries), 'simulated journal is balanced');
SELECT pg_temp.ok((SELECT count(*) FROM audit_logs WHERE action = 'sim.investment.commitment') = 1, 'listing org has an activity record');
INSERT INTO sim_journals (id, "orgId", kind, "idempotencyKey") VALUES ('00000000-0000-0000-0000-000000000902', '00000000-0000-0000-0000-00000000000a', 'SIM_COMMITMENT', 'manual-1');
INSERT INTO simulated_ledger_entries ("orgId", "journalId", account, "debitPaise", "creditPaise") VALUES ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-000000000902', 'SIM_COMMITMENTS_RECEIVABLE', 100, 0);
SELECT pg_temp.err($$SET CONSTRAINTS ALL IMMEDIATE$$, '23514', 'unbalanced simulated journal is rejected at commit');

\echo 'ALL SQL TESTS PASSED'
ROLLBACK;
