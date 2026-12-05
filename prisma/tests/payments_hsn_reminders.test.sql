-- Database-level tests for migration 0005 (HSN master/search, GSTIN history, payment lifecycle, webhook inbox,
-- cheques, reminders). Same harness as sync_ledger.test.sql: seed as the migration owner, act as acculedger_app.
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
CREATE FUNCTION pg_temp.dbg(t text) RETURNS boolean LANGUAGE plpgsql AS $$ BEGIN RAISE NOTICE $q$dbg %$q$, t; RETURN true; END $$;
GRANT EXECUTE ON FUNCTION pg_temp.ctx(uuid, uuid, text), pg_temp.ok(boolean, text), pg_temp.err(text, text, text) TO PUBLIC;

-- ── Seed ──
SET ROLE acculedger_owner;
INSERT INTO users (id, name, email, persona, "updatedAt") VALUES
  ('00000000-0000-0000-0000-0000000000a1', 'S owner', 's@t.in', 'SUPPLIER', now()),
  ('00000000-0000-0000-0000-0000000000a2', 'S staff', 'ss@t.in', 'SUPPLIER', now()),
  ('00000000-0000-0000-0000-0000000000a3', 'B owner', 'b@t.in', 'RETAILER', now()),
  ('00000000-0000-0000-0000-0000000000a4', 'B acct', 'ba@t.in', 'RETAILER', now()),
  ('00000000-0000-0000-0000-0000000000a5', 'B staff', 'bs@t.in', 'RETAILER', now()),
  ('00000000-0000-0000-0000-0000000000a6', 'X owner', 'x@t.in', 'RETAILER', now());
CREATE FUNCTION pg_temp.seed_org(o uuid, owner uuid, nm text, t "BusinessPersona", gstin text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.ctx(owner, NULL, 'none');
  INSERT INTO organizations (id, name, "orgType", "createdBy", "updatedAt") VALUES (o, nm, t, owner, now());
  PERFORM pg_temp.ctx(owner, o, 'member');
  INSERT INTO memberships ("orgId", "userId", role, "updatedAt") VALUES (o, owner, 'OWNER', now());
  INSERT INTO business_profiles ("orgId", "internalBusinessId", "legalName", "businessType", gstin, "addressLine1", city, "stateCode", pincode, "contactEmail", "contactPhone", "updatedAt")
  VALUES (o, 'ACL-' || substr(md5(o::text), 1, 8), nm, 'PRIVATE_LIMITED', gstin, '1 Road', 'Town', left(gstin, 2), '390001', 'x@t.in', '9876543210', now());
END $$;
SELECT pg_temp.seed_org('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000a1', 'Acme Supplies', 'SUPPLIER', '27AAAPL1234C1Z5');
SELECT pg_temp.seed_org('00000000-0000-0000-0000-0000000000b2', '00000000-0000-0000-0000-0000000000a3', 'Beta Retail', 'RETAILER', '24AAACB2230M1Z2');
SELECT pg_temp.seed_org('00000000-0000-0000-0000-0000000000b3', '00000000-0000-0000-0000-0000000000a6', 'Xeno Retail', 'RETAILER', '24AAACX9999M1Z1');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000b1', 'member');
INSERT INTO memberships ("orgId", "userId", role, "updatedAt") VALUES ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000a2', 'STAFF', now());
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a3', '00000000-0000-0000-0000-0000000000b2', 'member');
INSERT INTO memberships ("orgId", "userId", role, "updatedAt") VALUES
  ('00000000-0000-0000-0000-0000000000b2', '00000000-0000-0000-0000-0000000000a4', 'ACCOUNTANT', now()),
  ('00000000-0000-0000-0000-0000000000b2', '00000000-0000-0000-0000-0000000000a5', 'STAFF', now());
-- S: invoice INV-1 (₹5,900) shared with B, plus INV-2 for an off-platform customer.
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000b1', 'member');
INSERT INTO customers (id, "orgId", name, "reminderEmail", "updatedAt") VALUES ('00000000-0000-0000-0000-0000000000c2', '00000000-0000-0000-0000-0000000000b1', 'Offline Co', 'Accounts@Offline.example', now());
INSERT INTO invoices (id, "orgId", kind, number, "sellerName", "sellerGstin", "buyerName", "buyerGstin", status, "issueDate", "dueDate", "subtotalPaise", "igstPaise", "taxPaise", "totalPaise", "createdBy", "updatedAt") VALUES
  ('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000b1', 'SALES', 'INV-1', 'Acme Supplies', '27AAAPL1234C1Z5', 'Beta Retail', '24AAACB2230M1Z2', 'ISSUED', '2026-11-01', '2026-11-28', 500000, 90000, 90000, 590000, '00000000-0000-0000-0000-0000000000a1', now());
INSERT INTO invoices (id, "orgId", kind, number, "sellerName", "sellerGstin", "buyerName", status, "issueDate", "dueDate", "customerId", "subtotalPaise", "taxPaise", "totalPaise", "createdBy", "updatedAt") VALUES
  ('00000000-0000-0000-0000-0000000000d2', '00000000-0000-0000-0000-0000000000b1', 'SALES', 'INV-2', 'Acme Supplies', '27AAAPL1234C1Z5', 'Offline Co', 'ISSUED', '2026-11-01', '2026-11-28', '00000000-0000-0000-0000-0000000000c2', 10000, 0, 10000, '00000000-0000-0000-0000-0000000000a1', now());
INSERT INTO transactions (id, "orgId", type, status, "occurredAt", "amountPaise", "invoiceId", "txnNumber", relationship, "createdBy", "updatedAt") VALUES
  ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000b1', 'SALE', 'PENDING', '2026-11-01', 590000, '00000000-0000-0000-0000-0000000000d1', 'TXN-P-1', 'SUPPLIER_TO_RETAILER', '00000000-0000-0000-0000-0000000000a1', now());
INSERT INTO shared_transactions (id, "canonicalNumber", relationship, "sellerOrgId", "sellerInvoiceId", "sellerTransactionId", "buyerOrgId", "matchMethod", snapshot, "snapshotHash", "sharedBy")
VALUES ('00000000-0000-0000-0000-0000000000f1', 'TXN-P-1', 'SUPPLIER_TO_RETAILER', '00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000e1',
        '00000000-0000-0000-0000-0000000000b2', 'GSTIN_EXACT+DIRECTORY_LINK', '{"invoiceNumber":"INV-1"}', 'h', '00000000-0000-0000-0000-0000000000a1');
-- HSN master: a tiny staged sample (NOT authoritative data; for tests only).
INSERT INTO hsn_import_batches (id, source, "versionLabel", "fileSha256", "effectiveFrom", "isSample", "importedBy") VALUES
  ('00000000-0000-0000-0000-000000000901', 'test fixture', 'sample-1', 'sha-1', '2026-01-01', true, 'test');
INSERT INTO hsn_import_staging ("batchId", code, description, kind) VALUES
  ('00000000-0000-0000-0000-000000000901', '7214', 'Other bars and rods of iron or non-alloy steel, not further worked than forged, hot-rolled', 'HSN'),
  ('00000000-0000-0000-0000-000000000901', '7213', 'Bars and rods, hot-rolled, in irregularly wound coils, of iron or non-alloy steel', 'HSN'),
  ('00000000-0000-0000-0000-000000000901', '0901', 'Coffee, whether or not roasted or decaffeinated', 'HSN'),
  ('00000000-0000-0000-0000-000000000901', '6109', 'T-shirts, singlets and other vests, knitted or crocheted', 'HSN'),
  ('00000000-0000-0000-0000-000000000901', '998314', 'Information technology design and development services', 'SAC');
RESET ROLE;

\echo '== HSN master import'
SET ROLE acculedger_owner;
SELECT pg_temp.ok((hsn_apply_import('00000000-0000-0000-0000-000000000901')->>'inserted')::int = 5, 'first import adds 5 codes');
SELECT pg_temp.err($$SELECT hsn_apply_import('00000000-0000-0000-0000-000000000901')$$, NULL, 'a batch cannot be applied twice');
SELECT pg_temp.err($$INSERT INTO hsn_import_batches (source, "versionLabel", "fileSha256", "importedBy") VALUES ('x', 'y', 'sha-1', 't')$$, '23505', 'the same file cannot be imported twice');
INSERT INTO hsn_import_batches (id, source, "versionLabel", "fileSha256", "effectiveFrom", "importedBy") VALUES ('00000000-0000-0000-0000-000000000902', 'test fixture', 'sample-2', 'sha-2', '2026-06-01', 'test');
INSERT INTO hsn_import_staging ("batchId", code, description, kind) VALUES
  ('00000000-0000-0000-0000-000000000902', '7214', 'Other bars and rods of iron or non-alloy steel, not further worked than forged, hot-rolled, hot-drawn or hot-extruded', 'HSN'),
  ('00000000-0000-0000-0000-000000000902', '7213', 'Bars and rods, hot-rolled, in irregularly wound coils, of iron or non-alloy steel', 'HSN'),
  ('00000000-0000-0000-0000-000000000902', '0901', 'Coffee, whether or not roasted or decaffeinated', 'HSN'),
  ('00000000-0000-0000-0000-000000000902', '998314', 'Information technology design and development services', 'SAC');
CREATE TEMP TABLE imp2 AS SELECT hsn_apply_import('00000000-0000-0000-0000-000000000902', true) AS r;
SELECT pg_temp.ok((SELECT (r->>'updated')::int = 1 AND (r->>'retired')::int = 1 AND (r->>'unchanged')::int = 3 FROM imp2), 'update: 1 changed, 1 retired, 3 unchanged');
SELECT pg_temp.ok((SELECT status = 'RETIRED' AND "effectiveTo" = '2026-05-31' FROM hsn_codes WHERE code = '6109'), 'missing code retired (not deleted) with effective end date');
SELECT pg_temp.ok((SELECT count(*) FROM hsn_code_changes WHERE code IN ('7214', '6109') AND "batchId" = '00000000-0000-0000-0000-000000000902') = 2, 'change history recorded');
RESET ROLE; SET ROLE acculedger_app;
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000b1', 'member');
SELECT pg_temp.err($$INSERT INTO hsn_codes (code, description) VALUES ('1234', 'x')$$, '42501', 'app role cannot write the master');
SELECT pg_temp.err($$SELECT hsn_apply_import('00000000-0000-0000-0000-000000000902')$$, '42501', 'app role cannot run imports');

\echo '== HSN search'
SELECT pg_temp.ok((SELECT code FROM hsn_search('steel rods', 5) LIMIT 1) IN ('7214', '7213'), 'full-text finds steel rods');
SELECT pg_temp.ok((SELECT count(*) FROM hsn_search('steel rods', 5) WHERE code IN ('7214', '7213')) = 2, 'both rod headings are candidates');
SELECT pg_temp.ok((SELECT code FROM hsn_search('cofee roasted', 5) LIMIT 1) = '0901', 'trigram tolerates a typo');
SELECT pg_temp.ok((SELECT bool_and("codeMatch") FROM hsn_search('721', 5)), 'numeric query matches code prefix');
SELECT pg_temp.ok((SELECT count(*) FROM hsn_search('t-shirts knitted', 5) WHERE code = '6109') = 0, 'retired code is not a candidate');
SELECT pg_temp.ok((SELECT count(*) FROM hsn_search('zzqx', 5)) = 0, 'nonsense returns no candidates');
SELECT pg_temp.ok((SELECT count(*) FROM hsn_search('steel', 500)) <= 25, 'result size capped');

\echo '== HSN suggestions must come from candidates'
SELECT pg_temp.err(format($$INSERT INTO hsn_suggestions ("orgId", description, "hsnCodeId", source, candidates) VALUES ('00000000-0000-0000-0000-0000000000b1', 'steel rod', %L, 'ai', %L)$$,
  (SELECT id FROM hsn_codes WHERE code = '0901'), jsonb_build_array(jsonb_build_object('id', (SELECT id FROM hsn_codes WHERE code = '7214')::text))), '23514', 'a code outside the candidate list is rejected');
INSERT INTO hsn_suggestions (id, "orgId", description, "hsnCodeId", source, candidates, confidence)
SELECT '00000000-0000-0000-0000-000000000911', '00000000-0000-0000-0000-0000000000b1', 'steel rod', id, 'ai', jsonb_build_array(jsonb_build_object('id', id::text, 'code', code)), 0.8 FROM hsn_codes WHERE code = '7214';
SELECT pg_temp.ok(true, 'candidate suggestion stored');
SELECT pg_temp.err($$UPDATE hsn_suggestions SET confidence = 0.99 WHERE id = '00000000-0000-0000-0000-000000000911'$$, '42501', 'evidence is immutable');
SELECT pg_temp.err($$UPDATE hsn_suggestions SET status = 'ACCEPTED' WHERE id = '00000000-0000-0000-0000-000000000911'$$, '23514', 'confirmation needs the chosen code and a person');
UPDATE hsn_suggestions SET status = 'ACCEPTED', "confirmedCodeId" = "hsnCodeId", "decidedBy" = '00000000-0000-0000-0000-0000000000a1', "decidedAt" = now() WHERE id = '00000000-0000-0000-0000-000000000911';
SELECT pg_temp.err($$UPDATE hsn_suggestions SET status = 'REJECTED' WHERE id = '00000000-0000-0000-0000-000000000911'$$, '23514', 'a decision cannot be changed afterwards');

\echo '== GSTIN verification history'
SELECT pg_temp.err($$INSERT INTO gstin_verifications ("orgId", gstin, provider, "isMock", outcome, "requestedBy") VALUES ('00000000-0000-0000-0000-0000000000b1', '24AAACB2230M1Z2', 'mock', true, 'PROVIDER_VERIFIED', '00000000-0000-0000-0000-0000000000a1')$$, '23514', 'mock can never be PROVIDER_VERIFIED');
SELECT pg_temp.err($$INSERT INTO gstin_verifications ("orgId", gstin, provider, "isMock", outcome, "requestedBy") VALUES ('00000000-0000-0000-0000-0000000000b1', '24AAACB2230M1Z2', 'mock', false, 'MOCK_CHECKED', '00000000-0000-0000-0000-0000000000a1')$$, '23514', 'provider "mock" must be flagged as mock');
SELECT pg_temp.err($$INSERT INTO gstin_verifications ("orgId", gstin, provider, "isMock", outcome, "requestedBy") VALUES ('00000000-0000-0000-0000-0000000000b1', '24AAACB2230M1Z2', 'gsp-x', false, 'PROVIDER_VERIFIED', '00000000-0000-0000-0000-0000000000a1')$$, '23514', 'official result needs a provider reference');
INSERT INTO gstin_verifications (id, "orgId", gstin, provider, "isMock", outcome, "requestedBy", "providerReference", "expiresAt") VALUES
  ('00000000-0000-0000-0000-000000000921', '00000000-0000-0000-0000-0000000000b1', '24AAACB2230M1Z2', 'gsp-x', false, 'PROVIDER_VERIFIED', '00000000-0000-0000-0000-0000000000a1', 'REF-1', now() + interval '30 days');
SELECT pg_temp.err($$UPDATE gstin_verifications SET outcome = 'FAILED'$$, '42501', 'verification history is append-only');

\echo '== payment intents (buyer-initiated checkout)'
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a3', '00000000-0000-0000-0000-0000000000b2', 'member');
SELECT pg_temp.err($$SELECT create_payment_intent('00000000-0000-0000-0000-0000000000f1', 100000, 'UPI', 'mock', 'SIMULATED')$$, '23514', 'cannot pay before accepting');
RESET ROLE; SET ROLE acculedger_owner; SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000b1', 'member');
UPDATE shared_transactions SET status = 'ACCEPTED', "acceptedBy" = '00000000-0000-0000-0000-0000000000a3', "acceptedAt" = now() WHERE id = '00000000-0000-0000-0000-0000000000f1';
RESET ROLE; SET ROLE acculedger_app;
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a5', '00000000-0000-0000-0000-0000000000b2', 'member');
SELECT pg_temp.err($$SELECT create_payment_intent('00000000-0000-0000-0000-0000000000f1', 100000, 'UPI', 'mock', 'SIMULATED')$$, '42501', 'buyer STAFF cannot pay');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000b1', 'member');
SELECT pg_temp.err($$SELECT create_payment_intent('00000000-0000-0000-0000-0000000000f1', 100000, 'UPI', 'mock', 'SIMULATED')$$, '42501', 'the seller cannot pay its own invoice');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a6', '00000000-0000-0000-0000-0000000000b3', 'member');
SELECT pg_temp.err($$SELECT create_payment_intent('00000000-0000-0000-0000-0000000000f1', 100000, 'UPI', 'mock', 'SIMULATED')$$, 'P0002', 'an unrelated org cannot see it');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a4', '00000000-0000-0000-0000-0000000000b2', 'member');
SELECT pg_temp.err($$SELECT create_payment_intent('00000000-0000-0000-0000-0000000000f1', 590001, 'UPI', 'mock', 'SIMULATED')$$, '23514', 'overpayment refused');
SELECT pg_temp.err($$SELECT create_payment_intent('00000000-0000-0000-0000-0000000000f1', 1000, 'CASH', 'mock', 'SIMULATED')$$, '22023', 'cash is not an online method');
CREATE TEMP TABLE pi1 AS SELECT create_payment_intent('00000000-0000-0000-0000-0000000000f1', 400000, 'UPI', 'mock', 'SIMULATED') AS r;
GRANT SELECT ON pi1 TO PUBLIC;
SELECT pg_temp.err($$SELECT create_payment_intent('00000000-0000-0000-0000-0000000000f1', 200000, 'CARD', 'mock', 'SIMULATED')$$, '23514', 'in-flight payments reserve the balance (no parallel overpayment)');
SELECT pg_temp.ok((create_payment_intent('00000000-0000-0000-0000-0000000000f1', 190000, 'CARD', 'mock', 'SIMULATED')->>'paymentId') IS NOT NULL, 'remaining balance can be paid');
SELECT pg_temp.ok((SELECT count(*) FROM payments WHERE "payerOrgId" = '00000000-0000-0000-0000-0000000000b2') = 2, 'buyer sees its own payments on the seller invoice');
SELECT pg_temp.ok((SELECT count(*) FROM invoices WHERE "orgId" = '00000000-0000-0000-0000-0000000000b1') = 0, 'buyer still cannot read seller invoices');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a3', '00000000-0000-0000-0000-0000000000b2', 'member');
SELECT pg_temp.err(format($$SELECT payment_intent_update(%L, 'ATTACH_ORDER', '{"orderId":"order_1","amountPaise":400000,"currency":"INR"}')$$, (SELECT r->>'paymentId' FROM pi1)), 'P0002', 'only the user who started checkout may attach the order');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a4', '00000000-0000-0000-0000-0000000000b2', 'member');
SELECT pg_temp.err(format($$SELECT payment_intent_update(%L, 'ATTACH_ORDER', '{"orderId":"order_1","amountPaise":400001,"currency":"INR"}')$$, (SELECT r->>'paymentId' FROM pi1)), '23514', 'provider order amount must match');
SELECT payment_intent_update((SELECT (r->>'paymentId')::uuid FROM pi1), 'ATTACH_ORDER', '{"orderId":"order_1","amountPaise":400000,"currency":"INR"}');
SELECT pg_temp.err(format($$SELECT payment_intent_update(%L, 'CALLBACK_VERIFIED', '{"orderId":"order_other","paymentId":"pay_1"}')$$, (SELECT r->>'paymentId' FROM pi1)), '23514', 'callback for another order refused');
SELECT payment_intent_update((SELECT (r->>'paymentId')::uuid FROM pi1), 'CALLBACK_VERIFIED', '{"orderId":"order_1","paymentId":"pay_1"}');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000b1', 'member');
SELECT pg_temp.ok((SELECT status::text = 'PENDING' AND "callbackVerifiedAt" IS NOT NULL FROM payments WHERE "providerOrderId" = 'order_1'), 'a verified browser callback does not mark the payment captured');
SELECT pg_temp.ok((SELECT "paidPaise" FROM invoices WHERE id = '00000000-0000-0000-0000-0000000000d1') = 0, '... and does not touch the invoice');

\echo '== webhook inbox'
SELECT pg_temp.ctx('00000000-0000-0000-0000-000000000000', NULL, 'none');
CREATE TEMP TABLE w1 AS SELECT webhook_receive('mock', 'evt_1', 'payment.captured', 'order_1', 'pay_1', 400000, 'INR', '{}') AS r;
GRANT SELECT ON w1 TO PUBLIC;
SELECT pg_temp.ok((SELECT r->>'orgId' = '00000000-0000-0000-0000-0000000000b1' AND (r->>'duplicate')::boolean = false FROM w1), 'event resolved to the seller org by provider order');
SELECT pg_temp.ok((webhook_receive('mock', 'evt_1', 'payment.captured', 'order_1', 'pay_1', 400000, 'INR', '{}')->>'duplicate')::boolean, 'duplicate event detected by provider event id');
SELECT pg_temp.ok(webhook_receive('mock', 'evt_2', 'payment.captured', 'order_unknown', 'pay_9', 100, 'INR', '{}')->>'status' = 'NEEDS_REVIEW', 'unknown order goes to review, not to any org');
SELECT pg_temp.ok(webhook_claim((SELECT (r->>'id')::uuid FROM w1)) IS NOT NULL, 'first claim succeeds');
SELECT pg_temp.ok(webhook_claim((SELECT (r->>'id')::uuid FROM w1)) IS NULL, 'concurrent second claim gets nothing');
SELECT pg_temp.err($$INSERT INTO provider_webhook_events (provider, "providerEventId", "eventType", "signatureVerified", payload) VALUES ('mock', 'x', 'x', true, '{}')$$, '42501', 'app role cannot write the inbox directly');
SELECT pg_temp.err($$SELECT * FROM payment_order_index$$, '42501', 'order index is not readable by the app role');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a6', '00000000-0000-0000-0000-0000000000b3', 'member');
SELECT pg_temp.ok((SELECT count(*) FROM provider_webhook_events) = 0, 'another org sees none of the inbox');

\echo '== payment state machine'
SELECT pg_temp.ctx('00000000-0000-0000-0000-000000000000', '00000000-0000-0000-0000-0000000000b1', 'member');
SELECT pg_temp.err($$UPDATE payments SET status = 'CAPTURED' WHERE "providerOrderId" = 'order_1'$$, '23514', 'capture needs a settlement time');
SELECT pg_temp.err($$UPDATE payments SET status = 'FAILED' WHERE "providerOrderId" = 'order_1'$$, '23514', 'failure needs a code');
SELECT pg_temp.err($$UPDATE payments SET "amountPaise" = 1 WHERE "providerOrderId" = 'order_1'$$, '42501', 'amount is immutable');
UPDATE payments SET status = 'AUTHORIZED' WHERE "providerOrderId" = 'order_1';
UPDATE payments SET status = 'CAPTURED', "settledAt" = now(), "providerPaymentId" = 'pay_1' WHERE "providerOrderId" = 'order_1';
SELECT pg_temp.ok(true, 'PENDING -> AUTHORIZED -> CAPTURED');
SELECT pg_temp.err($$UPDATE payments SET status = 'PENDING' WHERE "providerOrderId" = 'order_1'$$, '23514', 'captured cannot go back to pending');
SELECT pg_temp.err($$UPDATE payments SET "providerPaymentId" = 'pay_other' WHERE "providerOrderId" = 'order_1'$$, '42501', 'captured provider payment id is fixed');
SELECT pg_temp.err($$DELETE FROM payments$$, '42501', 'payments cannot be deleted');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000b1', 'member');
SELECT pg_temp.err($$INSERT INTO payments ("orgId", "invoiceId", "amountPaise", method, status, "isManual", "createdBy", "updatedAt") VALUES ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000d2', 100, 'CARD', 'MANUALLY_RECORDED', true, '00000000-0000-0000-0000-0000000000a1', now())$$, '23514', 'cards only through hosted provider checkout');
SELECT pg_temp.err($$INSERT INTO payments ("orgId", "invoiceId", "amountPaise", method, status, "isManual", "createdBy", "updatedAt") VALUES ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000d2', 100, 'CASH', 'MANUALLY_RECORDED', true, '00000000-0000-0000-0000-0000000000a1', now())$$, '23514', 'cash needs evidence and the confirming person');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a6', '00000000-0000-0000-0000-0000000000b3', 'member');
SELECT pg_temp.err(format($$SELECT payment_notify(%L, 'payment.captured')$$, (SELECT r->>'paymentId' FROM pi1)), 'P0002', 'cannot trigger notifications for another org''s payment');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000b1', 'member');
SELECT payment_notify((SELECT (r->>'paymentId')::uuid FROM pi1), 'payment.captured');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a4', '00000000-0000-0000-0000-0000000000b2', 'member');
SELECT pg_temp.ok((SELECT count(*) FROM notifications WHERE kind = 'payment.captured') = 1, 'payer accountant notified');

\echo '== cheques'
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000b1', 'member');
INSERT INTO payments (id, "orgId", "invoiceId", "amountPaise", method, status, "isManual", "createdBy", "updatedAt") VALUES
  ('00000000-0000-0000-0000-000000000931', '00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000d2', 10000, 'CHEQUE', 'PENDING', true, '00000000-0000-0000-0000-0000000000a1', now());
INSERT INTO cheques (id, "orgId", "paymentId", "chequeNumber", "bankName", "chequeDate") VALUES ('00000000-0000-0000-0000-000000000932', '00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-000000000931', '000123', 'Test Bank', '2026-11-20');
SELECT pg_temp.err($$UPDATE cheques SET status = 'CLEARED', "clearedAt" = now(), "updatedBy" = '00000000-0000-0000-0000-0000000000a1' WHERE id = '00000000-0000-0000-0000-000000000932'$$, '23514', 'cannot clear before deposit');
SELECT pg_temp.err($$UPDATE cheques SET status = 'DEPOSITED', "updatedBy" = '00000000-0000-0000-0000-0000000000a1' WHERE id = '00000000-0000-0000-0000-000000000932'$$, '23514', 'deposit needs a date');
SELECT pg_temp.err($$UPDATE cheques SET status = 'DEPOSITED', "depositedAt" = now() WHERE id = '00000000-0000-0000-0000-000000000932'$$, '23514', 'status change records who');
SELECT pg_temp.err($$UPDATE cheques SET "chequeNumber" = '999' WHERE id = '00000000-0000-0000-0000-000000000932'$$, '42501', 'cheque details are immutable');
UPDATE cheques SET status = 'DEPOSITED', "depositedAt" = now(), "updatedBy" = '00000000-0000-0000-0000-0000000000a1' WHERE id = '00000000-0000-0000-0000-000000000932';
SELECT pg_temp.err($$UPDATE cheques SET status = 'BOUNCED', "bouncedAt" = now(), "updatedBy" = '00000000-0000-0000-0000-0000000000a1' WHERE id = '00000000-0000-0000-0000-000000000932'$$, '23514', 'bounce needs a reason');
UPDATE cheques SET status = 'CLEARED', "clearedAt" = now(), "updatedBy" = '00000000-0000-0000-0000-0000000000a1' WHERE id = '00000000-0000-0000-0000-000000000932';
UPDATE cheques SET status = 'BOUNCED', "bouncedAt" = now(), "bounceReason" = 'Insufficient funds', "updatedBy" = '00000000-0000-0000-0000-0000000000a1' WHERE id = '00000000-0000-0000-0000-000000000932';
SELECT pg_temp.ok(true, 'RECEIVED -> DEPOSITED -> CLEARED -> BOUNCED (bank return after clearance)');
SELECT pg_temp.err($$UPDATE cheques SET status = 'CLEARED', "clearedAt" = now(), "updatedBy" = '00000000-0000-0000-0000-0000000000a1' WHERE id = '00000000-0000-0000-0000-000000000932'$$, '23514', 'bounced is final');
INSERT INTO cheque_events ("orgId", "chequeId", "toStatus", "actorUserId", "effectiveOn") VALUES ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-000000000932', 'RECEIVED', '00000000-0000-0000-0000-0000000000a1', '2026-11-20');
SELECT pg_temp.err($$UPDATE cheque_events SET note = 'x'$$, '42501', 'cheque history is append-only');

\echo '== reminders'
SELECT pg_temp.err($$INSERT INTO reminder_settings ("orgId", enabled, "updatedBy") VALUES ('00000000-0000-0000-0000-0000000000b1', true, '00000000-0000-0000-0000-0000000000a1')$$, '23514', 'automatic reminders need a standing approval');
SELECT pg_temp.err($$INSERT INTO reminder_settings ("orgId", "daysBefore", "updatedBy") VALUES ('00000000-0000-0000-0000-0000000000b1', '{7,40}', '00000000-0000-0000-0000-0000000000a1')$$, '23514', 'offsets are bounded');
INSERT INTO reminder_settings ("orgId", enabled, "approvedBy", "approvedAt", "updatedBy") VALUES ('00000000-0000-0000-0000-0000000000b1', true, '00000000-0000-0000-0000-0000000000a1', now(), '00000000-0000-0000-0000-0000000000a1');
SELECT pg_temp.ok((SELECT array_agg(o) FROM reminder_enabled_orgs() o) = ARRAY['00000000-0000-0000-0000-0000000000b1'::uuid], 'scheduler lists enabled orgs');
INSERT INTO payment_reminders (id, "orgId", "invoiceId", status, kind, "dueDate", "outstandingPaise", "draftBody") VALUES
  ('00000000-0000-0000-0000-000000000941', '00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000d1', 'SCHEDULED', 'BEFORE_7', '2026-11-28', 190000, '-'),
  ('00000000-0000-0000-0000-000000000942', '00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000d2', 'SCHEDULED', 'BEFORE_7', '2026-11-28', 10000, '-');
SELECT pg_temp.err($$INSERT INTO payment_reminders ("orgId", "invoiceId", status, kind, "dueDate", "draftBody") VALUES ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000d1', 'SCHEDULED', 'BEFORE_7', '2026-11-28', '-')$$, '23505', 'the same reminder cannot be scheduled twice');
-- B accountant opts out of reminder emails
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a4', NULL, 'none');
INSERT INTO notification_preferences ("userId", "reminderEmails") VALUES ('00000000-0000-0000-0000-0000000000a4', false);
SELECT pg_temp.err($$INSERT INTO notification_preferences ("userId", "reminderEmails") VALUES ('00000000-0000-0000-0000-0000000000a3', false)$$, '42501', 'users set only their own preferences');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a2', '00000000-0000-0000-0000-0000000000b1', 'member');
SELECT pg_temp.err($$SELECT reminder_prepare('00000000-0000-0000-0000-000000000941', true, true)$$, 'P0002', 'seller STAFF cannot dispatch reminders');
SELECT pg_temp.ctx('00000000-0000-0000-0000-000000000000', '00000000-0000-0000-0000-0000000000b1', 'member');
CREATE TEMP TABLE rp AS SELECT reminder_prepare('00000000-0000-0000-0000-000000000941', true, true) AS r;
GRANT SELECT ON rp TO PUBLIC;
SELECT pg_temp.ok((SELECT jsonb_array_length(r->'queued') FROM rp) = 1, 'email queued for B owner only (accountant opted out)');
SELECT pg_temp.ok((SELECT count(*) FROM reminder_deliveries WHERE "reminderId" = '00000000-0000-0000-0000-000000000941' AND channel = 'IN_APP') = 2, 'in-app for both authorized buyer users');
SELECT pg_temp.ok((SELECT count(*) FROM reminder_deliveries WHERE "reminderId" = '00000000-0000-0000-0000-000000000941' AND status = 'SKIPPED' AND "lastError" = 'OPTED_OUT') = 1, 'opt-out recorded as skipped');
SELECT pg_temp.ok(jsonb_array_length(reminder_prepare('00000000-0000-0000-0000-000000000941', true, true)->'queued') = 0, 're-running queues nothing new');
SELECT pg_temp.ok(jsonb_array_length(reminder_prepare('00000000-0000-0000-0000-000000000942', true, true)->'queued') = 1, 'off-platform customer: reminder email only if configured');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a3', '00000000-0000-0000-0000-0000000000b2', 'member');
SELECT pg_temp.ok((SELECT count(*) FROM notifications WHERE kind = 'payment.reminder') = 1, 'buyer owner has exactly one reminder notification');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a5', '00000000-0000-0000-0000-0000000000b2', 'member');
SELECT pg_temp.ok((SELECT count(*) FROM notifications) = 0, 'buyer STAFF is not a reminder recipient');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a6', '00000000-0000-0000-0000-0000000000b3', 'member');
SELECT pg_temp.ok((SELECT count(*) FROM reminder_deliveries) + (SELECT count(*) FROM reminder_settings) + (SELECT count(*) FROM notifications) = 0, 'other org sees no reminders');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000b1', 'member');
UPDATE customers SET "remindersOptOut" = true WHERE id = '00000000-0000-0000-0000-0000000000c2';
INSERT INTO payment_reminders (id, "orgId", "invoiceId", status, kind, "dueDate", "outstandingPaise", "draftBody") VALUES
  ('00000000-0000-0000-0000-000000000943', '00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000d2', 'SCHEDULED', 'BEFORE_1', '2026-11-28', 10000, '-');
SELECT pg_temp.ok(reminder_prepare('00000000-0000-0000-0000-000000000943', true, true)->>'status' = 'SKIPPED', 'opted-out customer: reminder skipped with reason');
SELECT pg_temp.ok((SELECT "skippedReason" FROM payment_reminders WHERE id = '00000000-0000-0000-0000-000000000943') = 'NO_AUTHORIZED_RECIPIENT', 'skip reason stored');

\echo 'ALL SQL TESTS PASSED'
ROLLBACK;
