-- Database-level tests for migration 0011: automation settings (tenant isolation, inbox lookup by the system user
-- only) and bank statement lines (isolation, column grants, decided lines are final).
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

SET ROLE acculedger_app;
\echo '== automation_settings'
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-00000000000a', 'member');
INSERT INTO automation_settings ("orgId", "autoConfirmEnabled", "inboxEnabled", "inboxToken", "inboxUserId", "updatedBy")
  VALUES ('00000000-0000-0000-0000-00000000000a', true, true, 'abcdefghij0123456789abcd', '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000a1');
SELECT pg_temp.ok((SELECT count(*) = 1 FROM automation_settings), 'owner sees own settings');
SELECT pg_temp.err($q$INSERT INTO automation_settings ("orgId", "updatedBy") VALUES ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0000-0000000000a1')$q$, '42501', 'cannot write settings for another organization');
SELECT pg_temp.err($q$UPDATE automation_settings SET "inboxToken" = NULL$q$, '23514', 'an enabled inbox needs a token and a user');
SELECT pg_temp.err($q$UPDATE automation_settings SET "autoConfirmMinConfidence" = 0.2$q$, '23514', 'minimum confidence below 50% refused');
SELECT pg_temp.err($q$UPDATE automation_settings SET "inboxToken" = 'Has Spaces And CAPS!!!!!'$q$, '23514', 'token format enforced');
SELECT pg_temp.err($q$DELETE FROM automation_settings$q$, '42501', 'app role cannot delete settings');
SELECT pg_temp.err($q$UPDATE automation_settings SET "autoAcceptShared" = true$q$, '23514', 'shared auto-accept needs the person who stands behind it');
SELECT pg_temp.err($q$UPDATE automation_settings SET "autoAcceptMinHistory" = 0$q$, '23514', 'auto-accept needs at least one earlier invoice');
UPDATE automation_settings SET "autoAcceptShared" = true, "autoAcceptUserId" = '00000000-0000-0000-0000-0000000000a1';
SELECT pg_temp.ok((SELECT "autoAcceptShared" FROM automation_settings), 'owner switches shared auto-accept on');
SELECT pg_temp.err($q$SELECT * FROM inbox_lookup('abcdefghij0123456789abcd')$q$, '42501', 'inbox_lookup refused for a member');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-00000000000b', 'member');
SELECT pg_temp.ok((SELECT count(*) = 0 FROM automation_settings), 'another organization sees nothing');
WITH u AS (UPDATE automation_settings SET "autoConfirmEnabled" = false RETURNING 1) SELECT pg_temp.ok(count(*) = 0, 'another organization cannot change it') FROM u;
SELECT pg_temp.ctx('00000000-0000-0000-0000-000000000000', NULL, 'none');
SELECT pg_temp.ok((SELECT "orgId" = '00000000-0000-0000-0000-00000000000a' AND "userId" = '00000000-0000-0000-0000-0000000000a1' FROM inbox_lookup('abcdefghij0123456789abcd')), 'system user resolves an enabled inbox');
SELECT pg_temp.ok((SELECT count(*) = 0 FROM inbox_lookup('zzzzzzzzzzzzzzzzzzzzzzzz')), 'unknown token: no row');
SELECT pg_temp.ok((SELECT count(*) = 0 FROM inbox_lookup('x'' OR 1=1 --')), 'malformed token: no row');
SELECT pg_temp.ok((SELECT count(*) = 0 FROM automation_settings), 'system user cannot read the table directly');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-00000000000a', 'member');
UPDATE automation_settings SET "inboxEnabled" = false;
SELECT pg_temp.ctx('00000000-0000-0000-0000-000000000000', NULL, 'none');
SELECT pg_temp.ok((SELECT count(*) = 0 FROM inbox_lookup('abcdefghij0123456789abcd')), 'disabled inbox: no row');

\echo '== bank statements'
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-00000000000a', 'member');
INSERT INTO bank_statement_imports (id, "orgId", "fileName", sha256, "lineCount", "importedBy")
  VALUES ('00000000-0000-0000-0000-0000000001f1', '00000000-0000-0000-0000-00000000000a', 's.csv', 'h1', 2, '00000000-0000-0000-0000-0000000000a1');
INSERT INTO bank_statement_lines (id, "orgId", "importId", "lineNo", "txnDate", description, "amountPaise") VALUES
  ('00000000-0000-0000-0000-0000000001a1', '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000001f1', 4, current_date, 'NEFT CR', 10000),
  ('00000000-0000-0000-0000-0000000001a2', '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000001f1', 5, current_date, 'UPI DR', -5000);
SELECT pg_temp.err($q$INSERT INTO bank_statement_imports ("orgId", "fileName", sha256, "lineCount", "importedBy") VALUES ('00000000-0000-0000-0000-00000000000a', 's2.csv', 'h1', 1, '00000000-0000-0000-0000-0000000000a1')$q$, '23505', 'the same file is imported once');
SELECT pg_temp.err($q$INSERT INTO bank_statement_lines ("orgId", "importId", "lineNo", "txnDate", description, "amountPaise") VALUES ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000001f1', 6, current_date, 'zero', 0)$q$, '23514', 'zero amount refused');
SELECT pg_temp.err($q$UPDATE bank_statement_lines SET status = 'MATCHED' WHERE id = '00000000-0000-0000-0000-0000000001a1'$q$, '23514', 'matched needs a payment and a decider');
SELECT pg_temp.err($q$UPDATE bank_statement_lines SET "amountPaise" = 1 WHERE id = '00000000-0000-0000-0000-0000000001a1'$q$, '42501', 'imported amount cannot be edited');
SELECT pg_temp.err($q$UPDATE bank_statement_lines SET description = 'x'$q$, '42501', 'imported narration cannot be edited');
SELECT pg_temp.err($q$DELETE FROM bank_statement_lines$q$, '42501', 'statement lines cannot be deleted');
UPDATE bank_statement_lines SET status = 'IGNORED', "decidedBy" = '00000000-0000-0000-0000-0000000000a1', "decidedAt" = now() WHERE id = '00000000-0000-0000-0000-0000000001a2';
SELECT pg_temp.err($q$UPDATE bank_statement_lines SET status = 'UNMATCHED' WHERE id = '00000000-0000-0000-0000-0000000001a2'$q$, '23514', 'a decided line cannot be reopened');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-00000000000b', 'member');
SELECT pg_temp.ok((SELECT count(*) = 0 FROM bank_statement_lines) AND (SELECT count(*) = 0 FROM bank_statement_imports), 'another organization sees no statements');
SELECT pg_temp.err($q$INSERT INTO bank_statement_lines ("orgId", "importId", "lineNo", "txnDate", description, "amountPaise") VALUES ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000001f1', 9, current_date, 'x', 1)$q$, '42501', 'cannot add lines to another organization');
\echo '== WhatsApp'
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-00000000000a', 'member');
INSERT INTO customers (id, "orgId", name, phone, "updatedAt") VALUES ('00000000-0000-0000-0000-0000000002c1', '00000000-0000-0000-0000-00000000000a', 'Walk-in', '9876543210', now());
SELECT pg_temp.err($q$UPDATE customers SET "whatsappOptInAt" = now() WHERE id = '00000000-0000-0000-0000-0000000002c1'$q$, '23514', 'opt-in needs its source and who recorded it');
UPDATE customers SET "whatsappOptInAt" = now(), "whatsappOptInSource" = 'order form', "whatsappOptInBy" = '00000000-0000-0000-0000-0000000000a1' WHERE id = '00000000-0000-0000-0000-0000000002c1';
SELECT pg_temp.ok((SELECT "whatsappOptInAt" IS NOT NULL FROM customers WHERE id = '00000000-0000-0000-0000-0000000002c1'), 'opt-in recorded with its source');
SELECT pg_temp.err($q$INSERT INTO whatsapp_messages ("orgId", "reminderId", "customerId", "toLast4", template, provider, status) VALUES ('00000000-0000-0000-0000-00000000000a', gen_random_uuid(), '00000000-0000-0000-0000-0000000002c1', '+919876543210', 't', 'log', 'SENT')$q$, NULL, 'only the last four digits can be stored');
SELECT pg_temp.err($q$DELETE FROM whatsapp_messages$q$, '42501', 'message log cannot be deleted');
SELECT pg_temp.err($q$UPDATE whatsapp_messages SET status = 'SENT'$q$, '42501', 'message log cannot be edited');
\echo '== bank connections and passbook reconciliation'
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-00000000000a', 'member');
INSERT INTO bank_connections (id, "orgId", provider, "consentId", "maskedAccount", "createdBy") VALUES ('00000000-0000-0000-0000-0000000003b1', '00000000-0000-0000-0000-00000000000a', 'mock', 'MOCK-1', 'XXXXXX4373', '00000000-0000-0000-0000-0000000000a1');
SELECT pg_temp.err($q$INSERT INTO bank_connections ("orgId", provider, "consentId", "maskedAccount", "createdBy") VALUES ('00000000-0000-0000-0000-00000000000a', 'mock', 'MOCK-2', '50100123456789', '00000000-0000-0000-0000-0000000000a1')$q$, '23514', 'a full account number cannot be stored');
SELECT pg_temp.err($q$UPDATE bank_connections SET "consentId" = 'other'$q$, '42501', 'the consent reference cannot be changed');
SELECT pg_temp.err($q$UPDATE bank_connections SET status = 'CONNECTED'$q$, '23514', 'unknown connection status refused');
INSERT INTO payments (id, "orgId", "amountPaise", method, status, direction, "createdBy", "updatedAt") VALUES
  ('00000000-0000-0000-0000-0000000004a1', '00000000-0000-0000-0000-00000000000a', 10000, 'BANK_TRANSFER', 'MANUALLY_RECORDED', 'IN', '00000000-0000-0000-0000-0000000000a1', now());
INSERT INTO bank_statement_lines (id, "orgId", "importId", "lineNo", "txnDate", description, "amountPaise", "connectionId", "externalId") VALUES
  ('00000000-0000-0000-0000-0000000001a3', '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000001f1', 10, current_date, 'NEFT CR', 10000, '00000000-0000-0000-0000-0000000003b1', 'TXN-1'),
  ('00000000-0000-0000-0000-0000000001a4', '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000001f1', 11, current_date, 'NEFT CR', 10000, '00000000-0000-0000-0000-0000000003b1', 'TXN-2');
SELECT pg_temp.err($q$INSERT INTO bank_statement_lines ("orgId", "importId", "lineNo", "txnDate", description, "amountPaise", "connectionId", "externalId") VALUES ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000001f1', 12, current_date, 'again', 10000, '00000000-0000-0000-0000-0000000003b1', 'TXN-1')$q$, '23505', 'the same bank transaction is stored once');
SELECT pg_temp.err($q$UPDATE bank_statement_lines SET status = 'RECONCILED', "decidedBy" = '00000000-0000-0000-0000-000000000000' WHERE id = '00000000-0000-0000-0000-0000000001a3'$q$, '23514', 'an automatic match needs a payment');
UPDATE bank_statement_lines SET status = 'RECONCILED', "paymentId" = '00000000-0000-0000-0000-0000000004a1', "decidedBy" = '00000000-0000-0000-0000-000000000000', "decidedAt" = now() WHERE id = '00000000-0000-0000-0000-0000000001a3';
SELECT pg_temp.err($q$UPDATE bank_statement_lines SET status = 'RECONCILED', "paymentId" = '00000000-0000-0000-0000-0000000004a1', "decidedBy" = '00000000-0000-0000-0000-000000000000' WHERE id = '00000000-0000-0000-0000-0000000001a4'$q$, '23505', 'a payment is linked to one bank line only');
SELECT pg_temp.err($q$UPDATE bank_statement_lines SET status = 'MATCHED' WHERE id = '00000000-0000-0000-0000-0000000001a3'$q$, '23514', 'an automatic match cannot be turned into something else');
SELECT pg_temp.err($q$UPDATE bank_statement_lines SET status = 'UNMATCHED' WHERE id = '00000000-0000-0000-0000-0000000001a3'$q$, '23514', 'undoing must also remove the link');
UPDATE bank_statement_lines SET status = 'UNMATCHED', "paymentId" = NULL, "decidedBy" = NULL, "decidedAt" = NULL, "matchReason" = 'Unlinked by a person' WHERE id = '00000000-0000-0000-0000-0000000001a3';
SELECT pg_temp.ok((SELECT status = 'UNMATCHED' AND "paymentId" IS NULL FROM bank_statement_lines WHERE id = '00000000-0000-0000-0000-0000000001a3'), 'a person can undo an automatic match');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-00000000000b', 'member');
SELECT pg_temp.ok((SELECT count(*) = 0 FROM bank_connections), 'another organization sees no bank connection');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-00000000000a', 'auditor');
SELECT pg_temp.err($q$INSERT INTO bank_statement_imports ("orgId", "fileName", sha256, "lineCount", "importedBy") VALUES ('00000000-0000-0000-0000-00000000000a', 'a.csv', 'h9', 1, '00000000-0000-0000-0000-0000000000c1')$q$, '42501', 'auditor mode cannot import');
RESET ROLE;
ROLLBACK;
\o
\echo 'automation: all checks passed'
