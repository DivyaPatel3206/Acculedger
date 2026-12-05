-- Phase 3: bill links for buyers without an account. Public view and answer go only through the two SECURITY DEFINER
-- functions; members can only make and revoke links; another business never sees them; nothing changes the bill.
\set ON_ERROR_STOP 1
\set QUIET 1
SET client_min_messages = notice;
\o /dev/null
BEGIN;
CREATE FUNCTION pg_temp.ctx(u uuid, o uuid, m text) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('app.user_id', u::text, true), set_config('app.org_id', COALESCE(o::text, ''), true), set_config('app.access_mode', m, true) $$;
CREATE FUNCTION pg_temp.ok(cond boolean, label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF NOT COALESCE(cond, false) THEN RAISE EXCEPTION 'FAIL: %', label; END IF; RAISE NOTICE 'ok   %', label; END $$;
GRANT EXECUTE ON FUNCTION pg_temp.ctx(uuid, uuid, text), pg_temp.ok(boolean, text) TO PUBLIC;

SET ROLE acculedger_owner;
INSERT INTO users (id, name, email, persona, "updatedAt") VALUES
  ('00000000-0000-0000-0000-0000000000a1', 'A owner', 'a@t.in', 'SUPPLIER', now()),
  ('00000000-0000-0000-0000-0000000000b1', 'B owner', 'b@t.in', 'RETAILER', now());
CREATE FUNCTION pg_temp.seed_org(o uuid, owner uuid, nm text, t text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.ctx(owner, NULL, 'none');
  INSERT INTO organizations (id, name, "orgType", "createdBy", "updatedAt") VALUES (o, nm, t::"BusinessPersona", owner, now());
  PERFORM pg_temp.ctx(owner, o, 'member');
  INSERT INTO memberships ("orgId", "userId", role, "updatedAt") VALUES (o, owner, 'OWNER', now());
END $$;
SELECT pg_temp.seed_org('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000a1', 'Org A', 'SUPPLIER');
SELECT pg_temp.seed_org('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0000-0000000000b1', 'Org B', 'RETAILER');
RESET ROLE;

SET ROLE acculedger_app;
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-00000000000a', 'member');
INSERT INTO customers (id, "orgId", name, gstin, "updatedAt") VALUES
  ('00000000-0000-0000-0000-0000000001c1', '00000000-0000-0000-0000-00000000000a', 'Asha Retail', '24AAACB2230M1Z2', now()),
  ('00000000-0000-0000-0000-0000000001c2', '00000000-0000-0000-0000-00000000000a', '50% Off Store', NULL, now());
INSERT INTO invoices (id, "orgId", kind, number, "sellerName", "sellerGstin", "buyerName", "buyerGstin", status, "issueDate", "dueDate", "subtotalPaise", "taxPaise", "totalPaise", "paidPaise", "createdBy", "updatedAt") VALUES
  ('00000000-0000-0000-0000-0000000001d1', '00000000-0000-0000-0000-00000000000a', 'SALES', 'SL/2026/118', 'Org A', '24AAGFA2468P1Z1', 'Asha Retail', '24AAACB2230M1Z2', 'ISSUED', '2026-11-20', '2026-11-30', 10000000, 1800000, 11800000, 0, '00000000-0000-0000-0000-0000000000a1', now()),
  ('00000000-0000-0000-0000-0000000001d2', '00000000-0000-0000-0000-00000000000a', 'SALES', 'SL/2026/119', 'Org A', '24AAGFA2468P1Z1', 'Asha Retail', '24AAACB2230M1Z2', 'PARTIALLY_PAID', '2026-11-25', '2026-12-25', 500000, 0, 500000, 200000, '00000000-0000-0000-0000-0000000000a1', now()),
  ('00000000-0000-0000-0000-0000000001d3', '00000000-0000-0000-0000-00000000000a', 'SALES', 'X_1', 'Org A', '24AAGFA2468P1Z1', 'Other', NULL, 'PAID', '2026-11-25', NULL, 100, 0, 100, 100, '00000000-0000-0000-0000-0000000000a1', now());
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-00000000000b', 'member');
INSERT INTO customers (id, "orgId", name, gstin, "updatedAt") VALUES ('00000000-0000-0000-0000-0000000002c1', '00000000-0000-0000-0000-00000000000b', 'Asha Retail (B''s copy)', '24AAACB2230M1Z2', now());
INSERT INTO invoices (id, "orgId", kind, number, "sellerName", "sellerGstin", "buyerName", status, "issueDate", "subtotalPaise", "taxPaise", "totalPaise", "createdBy", "updatedAt") VALUES
  ('00000000-0000-0000-0000-0000000002d1', '00000000-0000-0000-0000-00000000000b', 'SALES', 'SL/2026/118', 'Org B', '24AAACB2230M1Z2', 'Asha Retail', 'ISSUED', '2026-11-20', 11800000, 0, 11800000, '00000000-0000-0000-0000-0000000000b1', now());


\echo '== bill links'
CREATE FUNCTION pg_temp.err(q text, state text, label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN EXECUTE q;
  EXCEPTION WHEN OTHERS THEN
    IF state IS NOT NULL AND SQLSTATE <> state THEN RAISE EXCEPTION 'FAIL: % (expected %, got % %)', label, state, SQLSTATE, SQLERRM; END IF;
    RAISE NOTICE 'ok   % [%]', label, SQLSTATE; RETURN;
  END;
  RAISE EXCEPTION 'FAIL: % (expected an error, none raised)', label;
END $$;
GRANT EXECUTE ON FUNCTION pg_temp.err(text, text, text) TO PUBLIC;
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-00000000000a', 'member');
INSERT INTO bill_links (id, "orgId", "invoiceId", "tokenHash", snapshot, "snapshotHash", "createdBy", "expiresAt") VALUES
  ('00000000-0000-0000-0000-0000000003a1', '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000001d1', repeat('a', 64), '{"number":"SL/2026/118"}', repeat('b', 64), '00000000-0000-0000-0000-0000000000a1', now() + interval '60 days'),
  ('00000000-0000-0000-0000-0000000003a2', '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000001d1', repeat('c', 64), '{"number":"SL/2026/118"}', repeat('b', 64), '00000000-0000-0000-0000-0000000000a1', now() + interval '60 days'),
  ('00000000-0000-0000-0000-0000000003a3', '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000001d2', repeat('d', 64), '{"number":"SL/2026/119"}', repeat('b', 64), '00000000-0000-0000-0000-0000000000a1', now() + interval '60 days');
SELECT pg_temp.err($q$INSERT INTO bill_links ("orgId", "invoiceId", "tokenHash", snapshot, "snapshotHash", "createdBy", "expiresAt") VALUES ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000001d1', 'plain-token', '{}', repeat('b', 64), '00000000-0000-0000-0000-0000000000a1', now() + interval '1 day')$q$, '23514', 'a raw token cannot be stored, only a hash');
SELECT pg_temp.err($q$INSERT INTO bill_links ("orgId", "invoiceId", "tokenHash", snapshot, "snapshotHash", "createdBy", "expiresAt") VALUES ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000001d1', repeat('e', 64), '{}', repeat('b', 64), '00000000-0000-0000-0000-0000000000a1', now() + interval '2 years')$q$, '23514', 'a link cannot last more than a year');
SELECT pg_temp.err($q$UPDATE bill_links SET "viewCount" = 99$q$, '42501', 'members cannot set view counts');
SELECT pg_temp.err($q$UPDATE bill_links SET response = 'ACCEPTED', "respondedAt" = now()$q$, '42501', 'members cannot write the buyer''s answer');
SELECT pg_temp.err($q$DELETE FROM bill_links$q$, '42501', 'links cannot be deleted');
UPDATE bill_links SET "revokedAt" = now(), "revokedBy" = '00000000-0000-0000-0000-0000000000a1' WHERE id = '00000000-0000-0000-0000-0000000003a2';
SELECT pg_temp.ok(true, 'a member can revoke a link');
SELECT pg_temp.err($q$UPDATE bill_links SET "revokedAt" = now() + interval '1 hour' WHERE id = '00000000-0000-0000-0000-0000000003a2'$q$, '23514', 'a revoked link stays revoked');

SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-00000000000b', 'member');
SELECT pg_temp.ok((SELECT count(*) FROM bill_links) = 0, 'another business sees no links');

-- The public: no user, no organization.
SELECT set_config('app.user_id', '', true), set_config('app.org_id', '', true), set_config('app.access_mode', 'none', true);
SELECT pg_temp.ok((SELECT count(*) FROM bill_links) = 0, 'the public cannot list links');
SELECT pg_temp.ok(bill_link_view(repeat('a', 64)) ->> 'status' = 'ISSUED' AND (bill_link_view(repeat('a', 64)) -> 'snapshot' ->> 'number') = 'SL/2026/118', 'the right hash shows the bill and its live state');
SELECT pg_temp.ok(bill_link_view(repeat('f', 64)) IS NULL AND bill_link_view('not-a-hash') IS NULL AND bill_link_view(NULL) IS NULL, 'unknown or malformed tokens show nothing');
SELECT pg_temp.ok(bill_link_view(repeat('c', 64)) IS NULL, 'a revoked link shows nothing');
SELECT pg_temp.ok((bill_link_respond(repeat('a', 64), 'PROBLEM', '  ') ->> 'reason') = 'note', 'a problem needs a note');
SELECT pg_temp.ok((bill_link_respond(repeat('a', 64), 'PAID', NULL) ->> 'reason') = 'bad_input', 'only two answers exist');
SELECT pg_temp.ok((bill_link_respond(repeat('a', 64), 'ACCEPTED', 'ignored') ->> 'ok')::boolean, 'the buyer can say the bill is right');
SELECT pg_temp.ok((bill_link_respond(repeat('a', 64), 'PROBLEM', 'wrong rate') ->> 'reason') = 'answered', 'and cannot answer twice');
SELECT pg_temp.ok((bill_link_respond(repeat('c', 64), 'ACCEPTED', NULL) ->> 'reason') = 'not_found', 'a revoked link cannot be answered');
SELECT pg_temp.ok((bill_link_respond(repeat('d', 64), 'PROBLEM', 'Qty should be 90') ->> 'ok')::boolean, 'a problem with a note is recorded');
SELECT pg_temp.ok(current_setting('app.org_id', true) = '', 'the functions leave no organization context behind');

SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-00000000000a', 'member');
SELECT pg_temp.ok((SELECT "viewCount" FROM bill_links WHERE id = '00000000-0000-0000-0000-0000000003a1') = 2 AND (SELECT "firstViewedAt" IS NOT NULL FROM bill_links WHERE id = '00000000-0000-0000-0000-0000000003a1'), 'views are counted');
SELECT pg_temp.ok((SELECT response = 'ACCEPTED' AND "responseNote" IS NULL FROM bill_links WHERE id = '00000000-0000-0000-0000-0000000003a1'), 'an acceptance keeps no note');
SELECT pg_temp.ok((SELECT "responseNote" FROM bill_links WHERE id = '00000000-0000-0000-0000-0000000003a3') = 'Qty should be 90', 'the problem note is kept for the seller');
SELECT pg_temp.ok((SELECT status::text = 'ISSUED' AND "paidPaise" = 0 FROM invoices WHERE id = '00000000-0000-0000-0000-0000000001d1'), 'answering changes nothing on the bill');
SELECT pg_temp.ok((SELECT count(*) FROM notifications WHERE kind IN ('bill_link.accepted', 'bill_link.problem')) = 2, 'the owner is told about both answers');
SELECT pg_temp.ok((SELECT count(*) FROM audit_logs WHERE action IN ('bill_link.buyer_accepted', 'bill_link.buyer_problem')) = 2, 'both answers are in the change log');
SELECT pg_temp.err($q$UPDATE bill_links SET "expiresAt" = now() + interval '300 days' WHERE id = '00000000-0000-0000-0000-0000000003a1'$q$, '42501', 'members cannot extend a link');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-00000000000b', 'member');
SELECT pg_temp.ok((SELECT count(*) FROM notifications WHERE kind LIKE 'bill_link.%') = 0, 'the other business gets no notification');

RESET ROLE;
ROLLBACK;
\o
\echo 'bill_links: all checks passed'
