-- Database-level tests for migration 0004 (buyer/seller sync, disputes, journals).
-- Runs as a superuser session that switches between the migration owner (seeding, subject to FORCE RLS) and the
-- runtime role acculedger_app (every action under test). Everything happens in one transaction and is rolled back.
-- Run: scripts/test-sql.sh   (or psql -v ON_ERROR_STOP=1 -f prisma/tests/sync_ledger.test.sql "$TEST_DATABASE_URL")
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
GRANT EXECUTE ON FUNCTION pg_temp.ctx(uuid, uuid, text), pg_temp.ok(boolean, text), pg_temp.err(text, text, text) TO acculedger_app, PUBLIC;

-- ── Seed (as the migration owner, under FORCE RLS, one org context at a time) ──
SET ROLE acculedger_owner;
INSERT INTO users (id, name, email, persona, "updatedAt") VALUES
  ('00000000-0000-0000-0000-0000000000a1', 'S owner', 's-owner@t.in', 'SUPPLIER', now()),
  ('00000000-0000-0000-0000-0000000000a2', 'S staff', 's-staff@t.in', 'SUPPLIER', now()),
  ('00000000-0000-0000-0000-0000000000a3', 'B owner', 'b-owner@t.in', 'RETAILER', now()),
  ('00000000-0000-0000-0000-0000000000a4', 'B accountant', 'b-acct@t.in', 'RETAILER', now()),
  ('00000000-0000-0000-0000-0000000000a5', 'B staff', 'b-staff@t.in', 'RETAILER', now()),
  ('00000000-0000-0000-0000-0000000000a6', 'X owner', 'x-owner@t.in', 'RETAILER', now()),
  ('00000000-0000-0000-0000-0000000000a7', 'Consumer', 'consumer@t.in', 'CUSTOMER', now()),
  ('00000000-0000-0000-0000-0000000000a8', 'I owner', 'i-owner@t.in', 'INDUSTRY', now());

CREATE FUNCTION pg_temp.seed_org(o uuid, owner uuid, nm text, t "BusinessPersona", gstin text, st text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.ctx(owner, NULL, 'none');
  INSERT INTO organizations (id, name, "orgType", "createdBy", "updatedAt") VALUES (o, nm, t, owner, now());
  PERFORM pg_temp.ctx(owner, o, 'member');
  INSERT INTO memberships ("orgId", "userId", role, "updatedAt") VALUES (o, owner, 'OWNER', now());
  INSERT INTO business_profiles ("orgId", "internalBusinessId", "legalName", "businessType", gstin, "addressLine1", city, "stateCode", pincode, "contactEmail", "contactPhone", "updatedAt")
  VALUES (o, 'ACL-' || substr(md5(o::text), 1, 8), nm, 'PRIVATE_LIMITED', gstin, '1 Road', 'Town', st, '390001', 'x@t.in', '9876543210', now());
END $$;
SELECT pg_temp.seed_org('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000a1', 'Acme Supplies', 'SUPPLIER', '27AAAPL1234C1Z5', '27');
SELECT pg_temp.seed_org('00000000-0000-0000-0000-0000000000b2', '00000000-0000-0000-0000-0000000000a3', 'Beta Retail LLP', 'RETAILER', '24AAACB2230M1Z2', '24');
SELECT pg_temp.seed_org('00000000-0000-0000-0000-0000000000b3', '00000000-0000-0000-0000-0000000000a6', 'Beta Retail LLP', 'RETAILER', '24AAACX9999M1Z1', '24');
SELECT pg_temp.seed_org('00000000-0000-0000-0000-0000000000b4', '00000000-0000-0000-0000-0000000000a8', 'Mega Industries', 'INDUSTRY', '29LMNOP4321Q1Z9', '29');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000b1', 'member');
INSERT INTO memberships ("orgId", "userId", role, "updatedAt") VALUES ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000a2', 'STAFF', now());
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a3', '00000000-0000-0000-0000-0000000000b2', 'member');
INSERT INTO memberships ("orgId", "userId", role, "updatedAt") VALUES
  ('00000000-0000-0000-0000-0000000000b2', '00000000-0000-0000-0000-0000000000a4', 'ACCOUNTANT', now()),
  ('00000000-0000-0000-0000-0000000000b2', '00000000-0000-0000-0000-0000000000a5', 'STAFF', now());

-- Seller S's directory and four sales invoices (same shape as a confirmed OCR invoice).
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000b1', 'member');
INSERT INTO customers (id, "orgId", name, gstin, "linkedOrgId", "updatedAt") VALUES
  ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000b1', 'Beta Retail LLP', '24AAACB2230M1Z2', '00000000-0000-0000-0000-0000000000b2', now()),  -- correct link
  ('00000000-0000-0000-0000-0000000000c2', '00000000-0000-0000-0000-0000000000b1', 'Beta Retail', '24AAACB2230M1Z2', '00000000-0000-0000-0000-0000000000b3', now()),       -- wrong link (X)
  ('00000000-0000-0000-0000-0000000000c3', '00000000-0000-0000-0000-0000000000b1', 'Beta Retail LLP', '24AAAAA0000A1Z5', NULL, now()),                                     -- similar name, unknown GSTIN
  ('00000000-0000-0000-0000-0000000000c4', '00000000-0000-0000-0000-0000000000b1', 'Mega Industries', '29LMNOP4321Q1Z9', '00000000-0000-0000-0000-0000000000b4', now()); -- wrong org type
CREATE FUNCTION pg_temp.seed_sale(inv uuid, txn uuid, num text, cust uuid, bgstin text, bname text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO invoices (id, "orgId", kind, number, "sellerName", "sellerGstin", "buyerName", "buyerGstin", status, "issueDate", "dueDate", "customerId",
    "subtotalPaise", "cgstPaise", "sgstPaise", "igstPaise", "taxPaise", "totalPaise", "createdBy", "updatedAt", "placeOfSupplyState", "supplyType", "taxRuleVersion")
  VALUES (inv, '00000000-0000-0000-0000-0000000000b1', 'SALES', num, 'Acme Supplies', '27AAAPL1234C1Z5', bname, bgstin, 'ISSUED', '2026-05-12', '2026-06-11', cust,
    500000, 0, 0, 90000, 90000, 590000, '00000000-0000-0000-0000-0000000000a1', now(), '24', 'INTER_STATE', 'IN-GST-2025-09-22');
  INSERT INTO invoice_items ("orgId", "invoiceId", "lineNo", description, "hsnCode", quantity, "unitPricePaise", "taxRateBp", "taxablePaise", "taxPaise", "totalPaise")
  VALUES ('00000000-0000-0000-0000-0000000000b1', inv, 1, 'Steel Rod 10mm', '7214', 10, 50000, 1800, 500000, 90000, 590000);
  INSERT INTO transactions (id, "orgId", type, status, "occurredAt", "amountPaise", "invoiceId", reference, "txnNumber", relationship, "createdBy", "updatedAt")
  VALUES (txn, '00000000-0000-0000-0000-0000000000b1', 'SALE', 'PENDING', '2026-05-12', 590000, inv, num, 'TXN-T-' || num, 'SUPPLIER_TO_RETAILER', '00000000-0000-0000-0000-0000000000a1', now());
END $$;
SELECT pg_temp.seed_sale('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000e1', 'INV-1', '00000000-0000-0000-0000-0000000000c1', '24AAACB2230M1Z2', 'Beta Retail LLP');
SELECT pg_temp.seed_sale('00000000-0000-0000-0000-0000000000d2', '00000000-0000-0000-0000-0000000000e2', 'INV-2', '00000000-0000-0000-0000-0000000000c2', '24AAACB2230M1Z2', 'Beta Retail');
SELECT pg_temp.seed_sale('00000000-0000-0000-0000-0000000000d3', '00000000-0000-0000-0000-0000000000e3', 'INV-3', '00000000-0000-0000-0000-0000000000c3', '24AAAAA0000A1Z5', 'Beta Retail LLP');
SELECT pg_temp.seed_sale('00000000-0000-0000-0000-0000000000d4', '00000000-0000-0000-0000-0000000000e4', 'INV-4', '00000000-0000-0000-0000-0000000000c4', '29LMNOP4321Q1Z9', 'Mega Industries');
SELECT pg_temp.seed_sale('00000000-0000-0000-0000-0000000000d5', '00000000-0000-0000-0000-0000000000e5', 'INV-5', '00000000-0000-0000-0000-0000000000c1', '24AAACB2230M1Z2', 'Beta Retail LLP');
SELECT pg_temp.seed_sale('00000000-0000-0000-0000-0000000000d6', '00000000-0000-0000-0000-0000000000e6', 'INV-6', '00000000-0000-0000-0000-0000000000c1', '24AAACB2230M1Z2', 'Beta Retail LLP');
SELECT pg_temp.seed_sale('00000000-0000-0000-0000-0000000000d7', '00000000-0000-0000-0000-0000000000e7', 'INV-7', NULL, '24AAACB2230M1Z2', 'Beta Retail LLP'); -- not linked
SELECT pg_temp.seed_sale('00000000-0000-0000-0000-0000000000d8', '00000000-0000-0000-0000-0000000000e8', 'INV-8', '00000000-0000-0000-0000-0000000000c1', '24AAACB2230M1Z2', 'Beta Retail LLP');
-- B already recorded INV-8 from its own OCR upload: the sync must link to it, not create a second purchase.
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a3', '00000000-0000-0000-0000-0000000000b2', 'member');
INSERT INTO invoices (id, "orgId", kind, number, "sellerName", "sellerGstin", "buyerGstin", status, "issueDate", "subtotalPaise", "igstPaise", "taxPaise", "totalPaise", "createdBy", "updatedAt")
VALUES ('00000000-0000-0000-0000-0000000000f8', '00000000-0000-0000-0000-0000000000b2', 'PURCHASE', 'INV-8', 'Acme Supplies', '27AAAPL1234C1Z5', '24AAACB2230M1Z2', 'ISSUED', '2026-05-12', 500000, 90000, 90000, 590000, '00000000-0000-0000-0000-0000000000a3', now());
INSERT INTO transactions (id, "orgId", type, status, "occurredAt", "amountPaise", "invoiceId", reference, "txnNumber", relationship, "createdBy", "updatedAt")
VALUES ('00000000-0000-0000-0000-0000000000f9', '00000000-0000-0000-0000-0000000000b2', 'PURCHASE', 'PENDING', '2026-05-12', 590000, '00000000-0000-0000-0000-0000000000f8', 'INV-8', 'TXN-T-B-INV-8', 'SUPPLIER_TO_RETAILER', '00000000-0000-0000-0000-0000000000a3', now());
-- Consumer sale by retailer B (RETAILER_TO_CUSTOMER), customer linked to the consumer account.
INSERT INTO customers (id, "orgId", name, "linkedUserId", "updatedAt") VALUES ('00000000-0000-0000-0000-0000000000c9', '00000000-0000-0000-0000-0000000000b2', 'Walk-in Consumer', '00000000-0000-0000-0000-0000000000a7', now());
INSERT INTO invoices (id, "orgId", kind, number, "sellerName", "sellerGstin", "buyerName", status, "issueDate", "customerId", "subtotalPaise", "cgstPaise", "sgstPaise", "taxPaise", "totalPaise", "createdBy", "updatedAt")
VALUES ('00000000-0000-0000-0000-0000000000d9', '00000000-0000-0000-0000-0000000000b2', 'SALES', 'R-1', 'Beta Retail LLP', '24AAACB2230M1Z2', 'Walk-in Consumer', 'ISSUED', '2026-05-20', '00000000-0000-0000-0000-0000000000c9', 10000, 900, 900, 1800, 11800, '00000000-0000-0000-0000-0000000000a3', now());
INSERT INTO transactions (id, "orgId", type, status, "occurredAt", "amountPaise", "invoiceId", reference, "txnNumber", relationship, "createdBy", "updatedAt")
VALUES ('00000000-0000-0000-0000-0000000000e9', '00000000-0000-0000-0000-0000000000b2', 'SALE', 'PENDING', '2026-05-20', 11800, '00000000-0000-0000-0000-0000000000d9', 'R-1', 'TXN-T-R-1', 'RETAILER_TO_CUSTOMER', '00000000-0000-0000-0000-0000000000a3', now());
RESET ROLE;

-- ── Everything below runs as the runtime role ──
SET ROLE acculedger_app;
\echo '== business directory'
SELECT pg_temp.err($$SELECT * FROM business_directory$$, '42501', 'app role cannot read the GSTIN directory');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000b1', 'member');
SELECT pg_temp.ok(find_business_by_gstin('24AAACB2230M1Z2')->>'orgId' = '00000000-0000-0000-0000-0000000000b2', 'exact GSTIN finds the buyer');
SELECT pg_temp.ok(find_business_by_gstin('24AAAAA0000A1Z5') IS NULL, 'unknown GSTIN finds nothing');
SELECT pg_temp.ok(find_business_by_gstin('Beta Retail LLP') IS NULL, 'a business name is never a lookup key');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000b1', 'auditor');
SELECT pg_temp.err($$SELECT find_business_by_gstin('24AAACB2230M1Z2')$$, '42501', 'auditor mode cannot use the directory');

\echo '== buyer resolution'
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000b1', 'member');
SELECT pg_temp.ok(share_invoice('00000000-0000-0000-0000-0000000000d2')->>'status' = 'BUYER_MISMATCH', 'wrong buyer mapping: link points at a different org than the GSTIN holder');
SELECT pg_temp.ok(share_invoice('00000000-0000-0000-0000-0000000000d3')->>'status' = 'BUYER_NOT_ON_PLATFORM', 'same name, unknown GSTIN: nothing is shared with the similarly named org');
SELECT pg_temp.ok(share_invoice('00000000-0000-0000-0000-0000000000d4')->>'status' = 'RELATIONSHIP_MISMATCH', 'buyer org type must match the relationship');
SELECT pg_temp.ok(share_invoice('00000000-0000-0000-0000-0000000000d7')->>'status' = 'NEEDS_LINK', 'no explicit link: not shared');
SELECT pg_temp.ok(share_invoice('00000000-0000-0000-0000-0000000000d1', true)->>'status' = 'BUYER_NOT_VERIFIED', 'provider verification can be required');
SELECT pg_temp.ok((SELECT count(*) FROM shared_transactions) = 0, 'failed resolutions created nothing');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a6', '00000000-0000-0000-0000-0000000000b3', 'member');
SELECT pg_temp.ok((SELECT count(*) FROM transactions) = 0 AND (SELECT count(*) FROM notifications) = 0, 'similarly named org X received no data or notification');
SELECT pg_temp.err($$SELECT share_invoice('00000000-0000-0000-0000-0000000000d1')$$, 'P0002', 'another org cannot share S''s invoice');

\echo '== share INV-1 (staff may share a sale)'
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a2', '00000000-0000-0000-0000-0000000000b1', 'member');
CREATE TEMP TABLE r1 AS SELECT share_invoice('00000000-0000-0000-0000-0000000000d1') AS r;
SELECT pg_temp.ok((SELECT r->>'status' FROM r1) = 'SHARED', 'shared');
SELECT pg_temp.ok((SELECT jsonb_array_length(r->'recipients') FROM r1) = 2, 'notified buyer OWNER + ACCOUNTANT only (not STAFF)');
SELECT pg_temp.ok(share_invoice('00000000-0000-0000-0000-0000000000d1')->>'status' = 'ALREADY_SHARED', 'second share is idempotent');
SELECT pg_temp.ok((SELECT "sharedTransactionId" FROM transactions WHERE id = '00000000-0000-0000-0000-0000000000e1') IS NOT NULL, 'seller txn linked to canonical record');
SELECT pg_temp.ok((SELECT count(*) FROM notifications) = 0, 'seller staff sees none of the buyer''s notifications');

SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a3', '00000000-0000-0000-0000-0000000000b2', 'member');
SELECT pg_temp.ok((SELECT count(*) FROM shared_transactions WHERE status = 'PENDING_BUYER') = 1, 'buyer sees one pending shared invoice');
SELECT pg_temp.ok((SELECT snapshot->'supplier'->>'name' = 'Acme Supplies' AND snapshot->>'invoiceNumber' = 'INV-1' AND (snapshot->>'totalPaise')::bigint = 590000
                     AND jsonb_array_length(snapshot->'items') = 1 AND (snapshot->>'igstPaise')::bigint = 90000 FROM shared_transactions), 'buyer sees supplier, number, items, tax, total');
SELECT pg_temp.ok((SELECT count(*) FROM transactions WHERE type = 'PURCHASE' AND status = 'PENDING' AND "sharedTransactionId" IS NOT NULL AND "invoiceId" IS NULL) = 1, 'buyer-side pending purchase entry created');
SELECT pg_temp.ok((SELECT count(*) FROM invoices WHERE kind = 'SALES' AND "orgId" = '00000000-0000-0000-0000-0000000000b1') = 0, 'buyer still cannot read seller invoices');
SELECT pg_temp.ok((SELECT count(*) FROM notifications WHERE kind = 'invoice.awaiting_acceptance') = 1, 'buyer owner notified in-app');
SELECT pg_temp.err($$UPDATE shared_transactions SET status = 'ACCEPTED'$$, '42501', 'app role cannot update shared records directly');
SELECT pg_temp.err($$INSERT INTO notifications ("userId", kind, title, body) VALUES ('00000000-0000-0000-0000-0000000000a1', 'x', 'x', 'x')$$, '42501', 'app role cannot forge notifications');

\echo '== accept'
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a5', '00000000-0000-0000-0000-0000000000b2', 'member');
SELECT pg_temp.err(format($$SELECT respond_shared(%L, 'ACCEPT', %L)$$, (SELECT id FROM shared_transactions), (SELECT "snapshotHash" FROM shared_transactions)), '42501', 'buyer STAFF cannot accept');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000b1', 'member');
SELECT pg_temp.err(format($$SELECT respond_shared(%L, 'ACCEPT', %L)$$, (SELECT id FROM shared_transactions), (SELECT "snapshotHash" FROM shared_transactions)), '42501', 'seller cannot accept its own invoice');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a6', '00000000-0000-0000-0000-0000000000b3', 'member');
SELECT pg_temp.err($$SELECT respond_shared((SELECT id FROM shared_transactions LIMIT 1), 'ACCEPT', 'x')$$, 'P0002', 'unrelated org cannot even see it');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a4', '00000000-0000-0000-0000-0000000000b2', 'member');
SELECT pg_temp.err(format($$SELECT respond_shared(%L, 'ACCEPT', 'stale-hash')$$, (SELECT id FROM shared_transactions)), '40001', 'accept with a stale snapshot hash is refused');
CREATE TEMP TABLE a1 AS SELECT respond_shared(id, 'ACCEPT', "snapshotHash") AS r FROM shared_transactions;
SELECT pg_temp.ok((SELECT r->>'idempotent' FROM a1) = 'false' AND (SELECT r->>'acceptedBy' FROM a1) = '00000000-0000-0000-0000-0000000000a4', 'accepted, records who');
CREATE TEMP TABLE a2 AS SELECT respond_shared(id, 'ACCEPT', "snapshotHash") AS r FROM shared_transactions;
SELECT pg_temp.ok((SELECT r->>'idempotent' FROM a2) = 'true' AND (SELECT r->>'acceptedAt' FROM a2) = (SELECT r->>'acceptedAt' FROM a1), 'duplicate accept is idempotent and keeps the first acceptance');
SELECT pg_temp.ok((SELECT status::text FROM transactions WHERE "sharedTransactionId" IS NOT NULL) = 'CONFIRMED', 'buyer txn confirmed');
SELECT pg_temp.err(format($$SELECT respond_shared(%L, 'DISPUTE', %L, '{"category":"OTHER","reason":"late"}')$$, (SELECT id FROM shared_transactions), (SELECT "snapshotHash" FROM shared_transactions)), '23514', 'cannot dispute after acceptance');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000b1', 'member');
SELECT pg_temp.ok((SELECT status::text FROM transactions WHERE id = '00000000-0000-0000-0000-0000000000e1') = 'CONFIRMED', 'seller txn confirmed on the other side');
SELECT pg_temp.ok((SELECT count(*) FROM notifications WHERE kind = 'invoice.accepted') = 1, 'seller owner notified of acceptance');
SELECT pg_temp.ok((SELECT count(*) FROM audit_logs WHERE action LIKE 'shared_transaction.%') = 2, 'seller audit trail: shared + accepted_by_buyer');
RESET ROLE; SET ROLE acculedger_owner;
SELECT pg_temp.err($$UPDATE shared_transactions SET snapshot = '{}' WHERE "canonicalNumber" = 'TXN-T-INV-1'$$, '42501', 'even the owner cannot rewrite the shared snapshot');
SELECT pg_temp.err($$UPDATE shared_transactions SET status = 'PENDING_BUYER' WHERE "canonicalNumber" = 'TXN-T-INV-1'$$, '23514', 'ACCEPTED is final');
RESET ROLE; SET ROLE acculedger_app;

\echo '== existing buyer record is linked, not duplicated (INV-8)'
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000b1', 'member');
SELECT pg_temp.ok((share_invoice('00000000-0000-0000-0000-0000000000d8')->>'linkedExisting')::boolean, 'linked the buyer''s own OCR purchase');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a3', '00000000-0000-0000-0000-0000000000b2', 'member');
SELECT pg_temp.ok((SELECT count(*) FROM transactions WHERE reference = 'INV-8') = 1, 'still exactly one buyer purchase for INV-8');

\echo '== dispute (INV-5): both sides preserved, credit note, resolution'
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000b1', 'member');
SELECT share_invoice('00000000-0000-0000-0000-0000000000d5') IS NOT NULL;
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a3', '00000000-0000-0000-0000-0000000000b2', 'member');
SELECT pg_temp.err(format($$SELECT respond_shared(%L, 'DISPUTE', %L, '{"category":"NOT_A_CATEGORY","reason":"x y z"}')$$, (SELECT id FROM shared_transactions WHERE "canonicalNumber" = 'TXN-T-INV-5'), (SELECT "snapshotHash" FROM shared_transactions WHERE "canonicalNumber" = 'TXN-T-INV-5')), '22P02', 'unknown category rejected');
CREATE TEMP TABLE d1 AS SELECT respond_shared(id, 'DISPUTE', "snapshotHash",
  '{"category":"QUANTITY_MISMATCH","reason":"Only 8 rods were delivered","buyerClaimed":{"items":[{"lineNo":1,"quantity":"8"}],"totalPaise":472000},"evidence":[{"label":"Goods received note GRN-77","sha256":"ab12"}]}') AS r
  FROM shared_transactions WHERE "canonicalNumber" = 'TXN-T-INV-5';
SELECT pg_temp.ok((SELECT status::text FROM shared_transactions WHERE "canonicalNumber" = 'TXN-T-INV-5') = 'DISPUTED', 'shared status DISPUTED');
SELECT pg_temp.ok((SELECT "responsibleParty"::text = 'SELLER' AND status::text = 'OPEN' AND ("sellerValues"->>'totalPaise')::bigint = 590000 AND ("buyerClaimed"->>'totalPaise')::bigint = 472000
                     AND jsonb_array_length(evidence) = 1 FROM discrepancy_cases), 'case keeps seller values AND buyer claim, evidence, responsible party');
SELECT pg_temp.err(format($$SELECT respond_shared(%L, 'DISPUTE', %L, '{"category":"OTHER","reason":"again"}')$$, (SELECT id FROM shared_transactions WHERE "canonicalNumber" = 'TXN-T-INV-5'), (SELECT "snapshotHash" FROM shared_transactions WHERE "canonicalNumber" = 'TXN-T-INV-5')), '23514', 'one active case at a time');
SELECT pg_temp.err(format($$SELECT case_action(%L, 'BUYER_ACCEPT_RESOLUTION')$$, (SELECT id FROM discrepancy_cases)), '23514', 'buyer cannot accept before the seller responds');
SELECT pg_temp.err(format($$SELECT case_action(%L, 'SELLER_CREDIT_NOTE', '{"taxablePaise":100000}')$$, (SELECT id FROM discrepancy_cases)), '42501', 'buyer cannot issue the seller''s credit note');
SELECT pg_temp.ok((SELECT case_action(id, 'COMMENT', '{"note":"GRN attached"}')->>'eventId' IS NOT NULL FROM discrepancy_cases), 'buyer comments');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000b1', 'member');
SELECT pg_temp.ok((SELECT status::text FROM transactions WHERE id = '00000000-0000-0000-0000-0000000000e5') = 'DISPUTED', 'seller txn DISPUTED');
SELECT pg_temp.ok((SELECT number = 'INV-5' AND "totalPaise" = 590000 AND status::text = 'ISSUED' FROM invoices WHERE id = '00000000-0000-0000-0000-0000000000d5'), 'seller original invoice untouched by the dispute');
SELECT pg_temp.err(format($$SELECT case_action(%L, 'SELLER_CREDIT_NOTE', '{"taxablePaise":600000}')$$, (SELECT id FROM discrepancy_cases)), '23514', 'credit cannot exceed the invoice per tax head');
SELECT pg_temp.err(format($$SELECT case_action(%L, 'SELLER_CREDIT_NOTE', '{"taxablePaise":100000,"cgstPaise":9000}')$$, (SELECT id FROM discrepancy_cases)), '23514', 'credit tax head must exist on the invoice (inter-state invoice has no CGST)');
CREATE TEMP TABLE cn AS SELECT case_action(id, 'SELLER_CREDIT_NOTE', '{"taxablePaise":100000,"igstPaise":18000,"note":"2 rods short; credit note CN-5"}') AS r FROM discrepancy_cases;
SELECT pg_temp.ok((SELECT (r->'credit'->>'totalPaise')::bigint FROM cn) = 118000, 'credit note recorded');
SELECT pg_temp.ok((SELECT "creditedPaise" = 118000 AND "totalPaise" = 590000 FROM invoices WHERE id = '00000000-0000-0000-0000-0000000000d5'), 'invoice keeps its total; credit tracked separately');
SELECT pg_temp.err(format($$SELECT case_action(%L, 'SELLER_REJECT', '{"note":"no"}')$$, (SELECT id FROM discrepancy_cases)), '23514', 'seller cannot act while waiting on the buyer');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a4', '00000000-0000-0000-0000-0000000000b2', 'member');
CREATE TEMP TABLE ar AS SELECT case_action(id, 'BUYER_ACCEPT_RESOLUTION') AS r FROM discrepancy_cases;
SELECT pg_temp.ok((SELECT r->>'outcome' = 'CREDIT_NOTE' AND jsonb_array_length(r->'credits') = 1 FROM ar), 'resolution accepted with the credit note');
SELECT pg_temp.ok((SELECT status::text = 'ACCEPTED' AND "acceptedBy" = '00000000-0000-0000-0000-0000000000a4' FROM shared_transactions WHERE "canonicalNumber" = 'TXN-T-INV-5'), 'shared ACCEPTED, acceptor recorded');
SELECT pg_temp.ok((SELECT array_agg(kind ORDER BY "createdAt") = ARRAY['OPENED', 'COMMENT', 'CREDIT_NOTE_ISSUED', 'RESOLUTION_ACCEPTED'] FROM discrepancy_events), 'full resolution history');
SELECT pg_temp.err(format($$SELECT case_action(%L, 'COMMENT', '{"note":"late"}')$$, (SELECT id FROM discrepancy_cases)), '23514', 'closed case is read-only');
SELECT pg_temp.err($$SELECT 1 FROM discrepancy_events WHERE false; UPDATE discrepancy_events SET body = 'x'$$, '42501', 'history cannot be edited');

\echo '== wrong-buyer dispute -> seller cancels (INV-6)'
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000b1', 'member');
SELECT share_invoice('00000000-0000-0000-0000-0000000000d6') IS NOT NULL;
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a3', '00000000-0000-0000-0000-0000000000b2', 'member');
SELECT respond_shared(id, 'DISPUTE', "snapshotHash", '{"category":"WRONG_BUYER","reason":"We never ordered this"}') IS NOT NULL FROM shared_transactions WHERE "canonicalNumber" = 'TXN-T-INV-6';
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a2', '00000000-0000-0000-0000-0000000000b1', 'member');
SELECT pg_temp.err(format($$SELECT case_action(%L, 'SELLER_CANCEL', '{"note":"billed wrong party"}')$$, (SELECT id FROM discrepancy_cases WHERE category = 'WRONG_BUYER')), '42501', 'seller STAFF cannot resolve disputes');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000b1', 'member');
SELECT pg_temp.ok((SELECT case_action(id, 'SELLER_CANCEL', '{"note":"billed wrong party"}')->>'outcome' FROM discrepancy_cases WHERE category = 'WRONG_BUYER') = 'INVOICE_CANCELLED', 'seller cancels');
SELECT pg_temp.ok((SELECT status::text = 'CANCELLED' AND number = 'INV-6' AND "totalPaise" = 590000 FROM invoices WHERE id = '00000000-0000-0000-0000-0000000000d6'), 'invoice status CANCELLED, contents preserved');
SELECT pg_temp.ok((SELECT status::text FROM transactions WHERE id = '00000000-0000-0000-0000-0000000000e6') = 'CANCELLED', 'seller txn CANCELLED');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a3', '00000000-0000-0000-0000-0000000000b2', 'member');
SELECT pg_temp.ok((SELECT t.status::text FROM transactions t JOIN shared_transactions s ON s."buyerTransactionId" = t.id WHERE s."canonicalNumber" = 'TXN-T-INV-6') = 'CANCELLED', 'buyer pending entry CANCELLED');

\echo '== consumer flow (RETAILER_TO_CUSTOMER)'
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a3', '00000000-0000-0000-0000-0000000000b2', 'member');
SELECT pg_temp.ok(share_invoice('00000000-0000-0000-0000-0000000000d9')->>'status' = 'SHARED', 'retailer shares with a linked consumer account');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a7', NULL, 'none');
SELECT pg_temp.ok((SELECT count(*) FROM shared_transactions) = 1, 'consumer sees only the invoice addressed to them');
SELECT pg_temp.ok((SELECT count(*) FROM notifications) = 1, 'consumer notified');
SELECT pg_temp.ok((SELECT respond_shared(id, 'ACCEPT', "snapshotHash")->>'status' FROM shared_transactions) = 'ACCEPTED', 'consumer accepts');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a6', NULL, 'none');
SELECT pg_temp.ok((SELECT count(*) FROM shared_transactions) = 0, 'other users see nothing');

\echo '== cross-organization leakage sweep'
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a6', '00000000-0000-0000-0000-0000000000b3', 'member');
SELECT pg_temp.ok((SELECT count(*) FROM shared_transactions) + (SELECT count(*) FROM discrepancy_cases) + (SELECT count(*) FROM discrepancy_events)
                  + (SELECT count(*) FROM notifications) + (SELECT count(*) FROM transactions) + (SELECT count(*) FROM audit_logs WHERE action NOT LIKE 'lifecycle.membership.%') = 0, 'org X sees nothing from S<->B');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a1', NULL, 'none');
SELECT pg_temp.ok((SELECT count(*) FROM shared_transactions) = 0, 'no org context -> no shared rows');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a3', '00000000-0000-0000-0000-0000000000b2', 'auditor');
SELECT pg_temp.err(format($$SELECT respond_shared(%L, 'ACCEPT', 'x')$$, (SELECT id FROM shared_transactions LIMIT 1)), '42501', 'auditor-mode context cannot accept');

\echo '== journals'
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000b1', 'member');
RESET ROLE; SET ROLE acculedger_owner;
INSERT INTO ledger_accounts (id, "orgId", code, name, type, "isSystem") VALUES
  ('00000000-0000-0000-0000-000000000101', '00000000-0000-0000-0000-0000000000b1', '1100', 'AR', 'ASSET', true),
  ('00000000-0000-0000-0000-000000000102', '00000000-0000-0000-0000-0000000000b1', '4000', 'Sales', 'INCOME', true);
RESET ROLE; SET ROLE acculedger_app;
SET CONSTRAINTS ALL DEFERRED;
CREATE FUNCTION pg_temp.post(j uuid, ev text, src uuid, d bigint, c bigint, rev uuid DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO journals (id, "orgId", "eventType", "sourceType", "sourceId", "entryDate", "postedBy", "reversesJournalId")
  VALUES (j, '00000000-0000-0000-0000-0000000000b1', ev::"JournalEvent", 'test', src, '2026-05-12', '00000000-0000-0000-0000-0000000000a1', rev);
  INSERT INTO ledger_entries ("orgId", "journalId", "accountId", "entryDate", "debitPaise", "createdBy") VALUES ('00000000-0000-0000-0000-0000000000b1', j, '00000000-0000-0000-0000-000000000101', '2026-05-12', d, '00000000-0000-0000-0000-0000000000a1');
  INSERT INTO ledger_entries ("orgId", "journalId", "accountId", "entryDate", "creditPaise", "createdBy") VALUES ('00000000-0000-0000-0000-0000000000b1', j, '00000000-0000-0000-0000-000000000102', '2026-05-12', c, '00000000-0000-0000-0000-0000000000a1');
END $$;
SELECT pg_temp.err($$SELECT pg_temp.post('00000000-0000-0000-0000-000000000201', 'SALES_INVOICE_ISSUED', '00000000-0000-0000-0000-0000000000d1', 590000, 500000); SET CONSTRAINTS ALL IMMEDIATE$$, '23514', 'unbalanced journal rejected at commit');
SET CONSTRAINTS ALL DEFERRED;
SELECT pg_temp.err($$INSERT INTO journals (id, "orgId", "eventType", "sourceType", "sourceId", "entryDate", "postedBy") VALUES ('00000000-0000-0000-0000-000000000209', '00000000-0000-0000-0000-0000000000b1', 'PAYMENT_RECEIVED', 't', gen_random_uuid(), '2026-05-12', '00000000-0000-0000-0000-0000000000a1'); SET CONSTRAINTS ALL IMMEDIATE$$, '23514', 'journal with no lines rejected');
SET CONSTRAINTS ALL DEFERRED;
SELECT pg_temp.post('00000000-0000-0000-0000-000000000202', 'SALES_INVOICE_ISSUED', '00000000-0000-0000-0000-0000000000d1', 590000, 590000);
SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
SELECT pg_temp.ok(true, 'balanced journal accepted');
SELECT pg_temp.err($$SELECT pg_temp.post(gen_random_uuid(), 'SALES_INVOICE_ISSUED', '00000000-0000-0000-0000-0000000000d1', 590000, 590000)$$, '23505', 'same event for the same source cannot be posted twice');
SELECT pg_temp.post('00000000-0000-0000-0000-000000000203', 'REVERSAL', '00000000-0000-0000-0000-000000000202', 590000, 590000, '00000000-0000-0000-0000-000000000202');
SELECT pg_temp.err($$SELECT pg_temp.post(gen_random_uuid(), 'REVERSAL', '00000000-0000-0000-0000-000000000202', 590000, 590000, '00000000-0000-0000-0000-000000000202')$$, '23505', 'a journal can be reversed only once');
SELECT pg_temp.err($$UPDATE ledger_entries SET "debitPaise" = 1$$, '42501', 'ledger entries are immutable');
SELECT pg_temp.err($$DELETE FROM journals$$, '42501', 'journals cannot be deleted');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a3', '00000000-0000-0000-0000-0000000000b2', 'member');
SELECT pg_temp.ok((SELECT count(*) FROM journals) = 0, 'other org cannot see S''s journals');
SELECT pg_temp.err($$INSERT INTO ledger_entries ("orgId", "journalId", "accountId", "entryDate", "debitPaise", "createdBy") VALUES ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-000000000202', '00000000-0000-0000-0000-000000000101', '2026-05-12', 5, '00000000-0000-0000-0000-0000000000a3')$$, '42501', 'cannot add lines to another org''s journal');
SET CONSTRAINTS ALL IMMEDIATE;

\echo 'ALL SQL TESTS PASSED'
ROLLBACK;
