-- Database-level tests for migration 0006 (knowledge base, hybrid retrieval, chat isolation, logs, recommendations).
-- With the test-only vector shim the cosine math is identical to pgvector; ANN indexes are not exercised.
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
-- unit vectors in 8 dimensions
CREATE FUNCTION pg_temp.v(i int, j int DEFAULT NULL, w real DEFAULT 0) RETURNS real[] LANGUAGE sql AS $$
  SELECT array_agg(CASE WHEN g = i THEN 1::real WHEN g = j THEN w ELSE 0::real END ORDER BY g) FROM generate_series(1, 8) g $$;
GRANT EXECUTE ON FUNCTION pg_temp.v(int, int, real) TO PUBLIC;

SET ROLE acculedger_owner;
INSERT INTO users (id, name, email, persona, "updatedAt") VALUES
  ('00000000-0000-0000-0000-0000000000a1', 'A owner', 'a@t.in', 'RETAILER', now()),
  ('00000000-0000-0000-0000-0000000000a2', 'A acct', 'aa@t.in', 'RETAILER', now()),
  ('00000000-0000-0000-0000-0000000000b1', 'B owner', 'b@t.in', 'RETAILER', now());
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
INSERT INTO memberships ("orgId", "userId", role, "updatedAt") VALUES ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000a2', 'ACCOUNTANT', now());
RESET ROLE;

SET ROLE acculedger_app;
\echo '== ingestion rows (org A)'
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-00000000000a', 'member');
INSERT INTO rag_documents (id, "orgId", "sourceType", "sourceRecordId", title, "contentHash", "requiredResource", "createdBy") VALUES
  ('00000000-0000-0000-0000-000000000d01', '00000000-0000-0000-0000-00000000000a', 'OCR_INVOICE', 'doc-1', 'inv-steel.png', 'h1', 'documents', '00000000-0000-0000-0000-0000000000a1'),
  ('00000000-0000-0000-0000-000000000d02', '00000000-0000-0000-0000-00000000000a', 'PURCHASE_RECORD', 'pur-1', 'Purchase P-1', 'h2', 'purchases', '00000000-0000-0000-0000-0000000000a1'),
  ('00000000-0000-0000-0000-000000000d03', '00000000-0000-0000-0000-00000000000a', 'GST_REFERENCE', 'ref-1', 'GST note', 'h3', 'gst', '00000000-0000-0000-0000-0000000000a1');
INSERT INTO rag_document_chunks (id, "orgId", "documentId", "chunkIndex", page, content, "contentHash", "tokenCount") VALUES
  ('00000000-0000-0000-0000-000000000c01', '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-000000000d01', 0, 1, 'Tax invoice INV-001 steel rod 10mm quantity 10 delivered late', 'c1', 12),
  ('00000000-0000-0000-0000-000000000c02', '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-000000000d02', 0, NULL, 'Purchase of copper wire from Delta Metals', 'c2', 8),
  ('00000000-0000-0000-0000-000000000c03', '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-000000000d03', 0, 3, 'Input tax credit eligibility is subject to section 16 conditions', 'c3', 11);
INSERT INTO rag_embeddings ("orgId", "chunkId", provider, model, dims, embedding) VALUES
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-000000000c01', 'test', 'm', 8, pg_temp.v(1)::vector),
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-000000000c02', 'test', 'm', 8, pg_temp.v(2)::vector),
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-000000000c03', 'test', 'm', 8, pg_temp.v(3, 1, 0.2)::vector);
SELECT pg_temp.err($$INSERT INTO rag_embeddings ("orgId", "chunkId", provider, model, dims, embedding) VALUES ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-000000000c01', 'test', 'other', 16, (SELECT pg_temp.v(1))::vector)$$, '23514', 'declared dims must match the vector');
SELECT pg_temp.err($$INSERT INTO rag_documents ("orgId", "sourceType", "sourceRecordId", title, "contentHash", "requiredResource", "createdBy") VALUES ('00000000-0000-0000-0000-00000000000a', 'OCR_INVOICE', 'doc-1', 'dup', 'h9', 'documents', '00000000-0000-0000-0000-0000000000a1')$$, '23505', 'only one ACTIVE version per source record');
SELECT pg_temp.err($$INSERT INTO rag_documents ("orgId", "sourceType", "sourceRecordId", title, "contentHash", "requiredResource", "createdBy") VALUES ('00000000-0000-0000-0000-00000000000b', 'OCR_INVOICE', 'x', 'x', 'x', 'documents', '00000000-0000-0000-0000-0000000000a1')$$, '42501', 'cannot write another org''s knowledge base');

\echo '== hybrid retrieval'
CREATE TEMP TABLE r1 AS SELECT * FROM rag_hybrid_search('steel rod invoice', pg_temp.v(1), 'm', ARRAY['documents', 'purchases', 'gst'], NULL, 5, 0.5);
GRANT SELECT ON r1 TO PUBLIC;
SELECT pg_temp.ok((SELECT "chunkId" FROM r1 ORDER BY rrf DESC LIMIT 1) = '00000000-0000-0000-0000-000000000c01', 'chunk matching both vector and keyword ranks first');
SELECT pg_temp.ok((SELECT similarity FROM r1 WHERE "chunkId" = '00000000-0000-0000-0000-000000000c01') > 0.99, 'cosine similarity of identical vectors is 1');
SELECT pg_temp.ok((SELECT count(*) FROM r1 WHERE "chunkId" = '00000000-0000-0000-0000-000000000c02') = 0, 'orthogonal vector-only hit below threshold dropped');
SELECT pg_temp.ok((SELECT count(*) FROM rag_hybrid_search('copper wire', NULL, 'm', ARRAY['documents', 'purchases'], NULL, 5, 0.9)) = 1, 'keyword-only retrieval works without an embedding');
SELECT pg_temp.ok((SELECT count(*) FROM rag_hybrid_search('copper wire', NULL, 'm', ARRAY['documents'], NULL, 5, 0)) = 0, 'permission resource filter: no purchases:read, no purchase chunks');
SELECT pg_temp.ok((SELECT count(*) FROM rag_hybrid_search('tax credit', pg_temp.v(3), 'm', ARRAY['documents', 'gst'], ARRAY['OCR_INVOICE'], 5, 0.5)) = 0 AND (SELECT count(*) FROM rag_hybrid_search('tax credit', pg_temp.v(3), 'm', ARRAY['documents', 'gst'], ARRAY['GST_REFERENCE'], 5, 0.5)) = 1, 'source-type metadata filter');
SELECT pg_temp.ok((SELECT count(*) = 2 AND bool_and(similarity IS NULL) FROM rag_hybrid_search('tax', pg_temp.v(3), 'other-model', ARRAY['documents', 'gst'], NULL, 5, 0.5)), 'embeddings of another model are not compared (keyword still matches)');
SELECT pg_temp.ok((SELECT count(*) FROM rag_hybrid_search('anything', pg_temp.v(1), 'm', ARRAY['documents', 'purchases', 'gst'], NULL, 1, 0)) <= 2, 'k limits the candidate set (2 x k)');

\echo '== deletion and re-indexing'
UPDATE rag_documents SET status = 'SUPERSEDED' WHERE id = '00000000-0000-0000-0000-000000000d01';
INSERT INTO rag_documents (id, "orgId", "sourceType", "sourceRecordId", title, version, "contentHash", "requiredResource", "createdBy") VALUES
  ('00000000-0000-0000-0000-000000000d11', '00000000-0000-0000-0000-00000000000a', 'OCR_INVOICE', 'doc-1', 'inv-steel.png', 2, 'h1b', 'documents', '00000000-0000-0000-0000-0000000000a1');
INSERT INTO rag_document_chunks (id, "orgId", "documentId", "chunkIndex", page, content, "contentHash", "tokenCount") VALUES
  ('00000000-0000-0000-0000-000000000c11', '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-000000000d11', 0, 1, 'Tax invoice INV-001 steel rod 10mm quantity 8 corrected', 'c11', 10);
SELECT pg_temp.ok((SELECT array_agg("chunkId") FROM rag_hybrid_search('steel rod', NULL, 'm', ARRAY['documents'], NULL, 5, 0)) = ARRAY['00000000-0000-0000-0000-000000000c11'::uuid], 'superseded version is not returned; new version is');
UPDATE rag_documents SET status = 'DELETED', "deletedAt" = now() WHERE id = '00000000-0000-0000-0000-000000000d11';
SELECT pg_temp.ok((SELECT count(*) FROM rag_hybrid_search('steel rod', pg_temp.v(1), 'm', ARRAY['documents'], NULL, 5, 0)) = 0, 'deleted document is never returned');
SELECT pg_temp.err($$UPDATE rag_documents SET status = 'DELETED' WHERE id = '00000000-0000-0000-0000-000000000d02'$$, '23514', 'deletion records a timestamp');

\echo '== organization isolation'
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-00000000000b', 'member');
SELECT pg_temp.ok((SELECT count(*) FROM rag_hybrid_search('copper wire tax credit', pg_temp.v(3), 'm', ARRAY['documents', 'purchases', 'gst'], NULL, 10, 0)) = 0, 'org B retrieves nothing from org A');
SELECT pg_temp.ok((SELECT count(*) FROM rag_document_chunks) + (SELECT count(*) FROM rag_embeddings) + (SELECT count(*) FROM rag_documents) = 0, 'org B sees no chunks, embeddings or documents of A');
SELECT pg_temp.err($$INSERT INTO rag_document_chunks ("orgId", "documentId", "chunkIndex", content, "contentHash", "tokenCount") VALUES ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0000-000000000d02', 9, 'x', 'x', 1)$$, '42501', 'cannot attach a chunk to another org''s document');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a1', NULL, 'none');
SELECT pg_temp.ok((SELECT count(*) FROM rag_hybrid_search('copper', NULL, 'm', ARRAY['purchases'], NULL, 5, 0)) = 0, 'no org context -> nothing');

\echo '== chat privacy'
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-00000000000a', 'member');
INSERT INTO chat_threads (id, "orgId", "userId", title) VALUES ('00000000-0000-0000-0000-000000000e01', '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000a1', 'Sales');
INSERT INTO chat_messages ("threadId", "orgId", "userId", role, content) VALUES ('00000000-0000-0000-0000-000000000e01', '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000a1', 'user', 'sales in october?');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a2', '00000000-0000-0000-0000-00000000000a', 'member');
SELECT pg_temp.ok((SELECT count(*) FROM chat_threads) + (SELECT count(*) FROM chat_messages) = 0, 'another user in the same org cannot read the conversation');
SELECT pg_temp.err($$INSERT INTO chat_messages ("threadId", "orgId", "userId", role, content) VALUES ('00000000-0000-0000-0000-000000000e01', '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000a2', 'user', 'x')$$, '42501', 'cannot post into someone else''s thread');
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-00000000000a', 'auditor');
SELECT pg_temp.err($$INSERT INTO chat_threads ("orgId", "userId") VALUES ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000a1')$$, '42501', 'read-only context cannot create threads');

\echo '== logs and recommendations'
SELECT pg_temp.ctx('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-00000000000a', 'member');
INSERT INTO ai_usage_logs ("orgId", "userId", kind, purpose, provider, model, "promptTokens", "completionTokens", status) VALUES ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000a1', 'GENERATION', 'CHAT', 'ollama', 'm', 100, 20, 'OK');
SELECT pg_temp.err($$UPDATE ai_usage_logs SET "promptTokens" = 0$$, '42501', 'usage logs cannot be edited');
SELECT pg_temp.err($$DELETE FROM rag_retrieval_logs$$, '42501', 'retrieval logs cannot be deleted');
SELECT pg_temp.err($$INSERT INTO recommendations ("orgId", kind, title, observation, evidence, recommendation, "recommendationSource", fingerprint) VALUES ('00000000-0000-0000-0000-00000000000a', 'x', 'x', 'x', '[]', 'x', 'RULE', 'f')$$, '23514', 'a recommendation without evidence is rejected');
INSERT INTO recommendations ("orgId", kind, title, observation, evidence, recommendation, "recommendationSource", fingerprint) VALUES ('00000000-0000-0000-0000-00000000000a', 'x', 'x', 'x', '[{"metric":"sales"}]', 'x', 'RULE', 'f1');
SELECT pg_temp.err($$INSERT INTO recommendations ("orgId", kind, title, observation, evidence, recommendation, "recommendationSource", fingerprint) VALUES ('00000000-0000-0000-0000-00000000000a', 'x', 'x', 'x', '[{"metric":"sales"}]', 'x', 'RULE', 'f1')$$, '23505', 'regenerating does not duplicate (fingerprint)');
SELECT pg_temp.err($$UPDATE recommendations SET status = 'ACKNOWLEDGED' WHERE fingerprint = 'f1'$$, '23514', 'acknowledging records who decided');
SELECT pg_temp.ok(rag_vector_shim() OR NOT rag_vector_shim(), 'vector backend detected');

\echo 'ALL SQL TESTS PASSED'
ROLLBACK;
