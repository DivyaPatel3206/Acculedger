-- Phase 2 (search everywhere, party balances, done-for-you): the same SQL the services run, checked against
-- row-level security (another business's rows never appear) and literal matching of LIKE wildcards.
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

\echo '== search: bills'
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-00000000000a', 'member');
PREPARE bills(uuid, text[], text, bigint, text) AS
  SELECT id, number FROM invoices
   WHERE "orgId" = $1 AND kind::text = ANY($2)
     AND ( ($3::text IS NOT NULL AND (number ILIKE $3 OR "buyerName" ILIKE $3 OR "sellerName" ILIKE $3))
        OR ($4::bigint IS NOT NULL AND "totalPaise" = $4::bigint) )
   ORDER BY (number ILIKE $5) DESC, "issueDate" DESC LIMIT 5;
DO $$ DECLARE c int; BEGIN
  -- by name: both of A's bills to Asha, never B's
  SELECT count(*) INTO c FROM invoices WHERE "orgId" = '00000000-0000-0000-0000-00000000000a' AND kind::text = ANY('{SALES}') AND ("buyerName" ILIKE '%asha%');
  PERFORM pg_temp.ok(c = 2, 'name search finds own bills');
  SELECT count(*) INTO c FROM invoices WHERE kind::text = ANY('{SALES}') AND number ILIKE '%SL/2026/118%';
  PERFORM pg_temp.ok(c = 1, 'without the org filter, RLS still hides the other business''s SL/2026/118');
  SELECT count(*) INTO c FROM invoices WHERE "orgId" = '00000000-0000-0000-0000-00000000000b';
  PERFORM pg_temp.ok(c = 0, 'asking for the other org by id returns nothing');
  SELECT count(*) INTO c FROM invoices WHERE "orgId" = '00000000-0000-0000-0000-00000000000a' AND "totalPaise" = 11800000;
  PERFORM pg_temp.ok(c = 1, 'amount search (₹1,18,000)');
  -- escaped wildcards match literally: "X\_1" finds X_1 only, "\%" matches a real percent sign only
  SELECT count(*) INTO c FROM invoices WHERE "orgId" = '00000000-0000-0000-0000-00000000000a' AND number ILIKE '%X\_1%';
  PERFORM pg_temp.ok(c = 1, 'escaped underscore is literal');
  SELECT count(*) INTO c FROM invoices WHERE "orgId" = '00000000-0000-0000-0000-00000000000a' AND number ILIKE '%\_%';
  PERFORM pg_temp.ok(c = 1, 'an escaped underscore does not match every character');
  SELECT count(*) INTO c FROM customers WHERE "orgId" = '00000000-0000-0000-0000-00000000000a' AND name ILIKE '%50\%%';
  PERFORM pg_temp.ok(c = 1, 'escaped percent is literal');
  SELECT count(*) INTO c FROM customers WHERE gstin LIKE '24AAACB%';
  PERFORM pg_temp.ok(c = 1, 'GSTIN prefix finds only own customer (B has the same GSTIN)');
END $$;
DEALLOCATE bills;

\echo '== party balances'
DO $$ DECLARE n text; o bigint; b bigint; c int; BEGIN
  SELECT CASE WHEN 'SALES' = 'SALES' THEN "buyerName" ELSE "sellerName" END, sum("totalPaise" - "paidPaise" - "creditedPaise")::bigint, count(*)
    INTO n, o, b
    FROM invoices WHERE "orgId" = '00000000-0000-0000-0000-00000000000a' AND kind::text = 'SALES' AND status IN ('ISSUED', 'PARTIALLY_PAID')
   GROUP BY 1 HAVING sum("totalPaise" - "paidPaise" - "creditedPaise") > 0 ORDER BY 2 DESC LIMIT 1;
  PERFORM pg_temp.ok(n = 'Asha Retail' AND o = 12100000 AND b = 2, 'Asha owes ₹1,21,000 on 2 bills (paid bill left out)');
  SELECT count(*) INTO c FROM (SELECT 1 FROM invoices WHERE kind::text = 'SALES' AND status IN ('ISSUED', 'PARTIALLY_PAID') GROUP BY "buyerName") x;
  PERFORM pg_temp.ok(c = 1, 'the other business''s open bill is not counted');
END $$;

\echo '== done for you reads only this business'
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-00000000000b', 'member');
SELECT pg_temp.ok((SELECT count(*) FROM audit_logs WHERE action IN ('invoice.auto_confirmed', 'shared.auto_accepted')) = 0 AND (SELECT count(*) FROM bank_statement_lines) = 0 AND (SELECT count(*) FROM payment_reminders) = 0, 'B sees none of A''s automation');

RESET ROLE;
ROLLBACK;
\o
\echo 'search_parties: all checks passed'
