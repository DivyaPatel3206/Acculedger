-- Day 6: RAG knowledge base (pgvector), assistant chat, usage/retrieval logs, forecasts, recommendations.
-- Requires the pgvector extension (Docker image pgvector/pgvector:pg16). Vectors are stored untyped (`vector`) so the
-- embedding model and its dimension stay configurable; rag_ensure_vector_index(dims) adds an HNSW index per dimension.
CREATE EXTENSION IF NOT EXISTS vector;

-- true when the installed "vector" extension is the test-only SQL shim (prisma/tests/pgvector-shim), not pgvector.
CREATE FUNCTION rag_vector_shim() RETURNS boolean LANGUAGE sql STABLE AS
  $$ SELECT COALESCE((SELECT extversion = '0.0.0' FROM pg_extension WHERE extname = 'vector'), false) $$;
GRANT EXECUTE ON FUNCTION rag_vector_shim() TO acculedger_app;

-- ───────────── Knowledge base ─────────────
CREATE TABLE rag_documents (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "orgId"            UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  "sourceType"       TEXT NOT NULL CHECK ("sourceType" IN ('OCR_INVOICE', 'UPLOADED_PDF', 'BUSINESS_REPORT', 'SALES_RECORD', 'PURCHASE_RECORD', 'PRODUCT', 'SUPPLIER', 'CUSTOMER', 'GST_REFERENCE', 'ACCOUNTING_REFERENCE', 'BUSINESS_SUMMARY')),
  "sourceRecordId"   TEXT NOT NULL,           -- id of the record the text came from (document, invoice, product, ...)
  title              TEXT NOT NULL,
  version            INTEGER NOT NULL DEFAULT 1,
  "contentHash"      TEXT NOT NULL,           -- sha256 of the normalized, masked text: unchanged content is not re-indexed
  status             TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUPERSEDED', 'DELETED')),
  "requiredResource" TEXT NOT NULL CHECK ("requiredResource" IN ('documents', 'sales', 'purchases', 'parties', 'products', 'gst', 'reports', 'ledger')),
  "storageDocumentId" UUID REFERENCES documents(id) ON DELETE SET NULL,
  "pageCount"        INTEGER,
  "createdBy"        UUID NOT NULL,
  "createdAt"        TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updatedAt"        TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "deletedAt"        TIMESTAMPTZ(6),
  UNIQUE ("orgId", "sourceType", "sourceRecordId", version),
  CONSTRAINT rag_documents_deleted CHECK ((status = 'DELETED') = ("deletedAt" IS NOT NULL))
);
CREATE UNIQUE INDEX rag_documents_one_active ON rag_documents ("orgId", "sourceType", "sourceRecordId") WHERE status = 'ACTIVE';
CREATE INDEX rag_documents_org_idx ON rag_documents ("orgId", status, "sourceType");

CREATE TABLE rag_document_chunks (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "orgId"       UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  "documentId"  UUID NOT NULL REFERENCES rag_documents(id) ON DELETE CASCADE,
  "chunkIndex"  INTEGER NOT NULL,
  page          INTEGER,
  section       TEXT,
  content       TEXT NOT NULL,               -- normalized and masked (no full PAN/GSTIN/bank/phone/email)
  "contentHash" TEXT NOT NULL,
  "tokenCount"  INTEGER NOT NULL,
  "createdAt"   TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  search        TSVECTOR GENERATED ALWAYS AS (to_tsvector('english', COALESCE(section, '') || ' ' || content)) STORED,
  UNIQUE ("documentId", "chunkIndex")
);
CREATE INDEX rag_chunks_search_idx ON rag_document_chunks USING GIN (search);
CREATE INDEX rag_chunks_org_idx ON rag_document_chunks ("orgId", "documentId");

CREATE TABLE rag_embeddings (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "orgId"     UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  "chunkId"   UUID NOT NULL REFERENCES rag_document_chunks(id) ON DELETE CASCADE,
  provider    TEXT NOT NULL,
  model       TEXT NOT NULL,
  dims        INTEGER NOT NULL CHECK (dims BETWEEN 8 AND 4096),
  embedding   vector NOT NULL,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  UNIQUE ("chunkId", model),
  CONSTRAINT rag_embeddings_dims CHECK (vector_dims(embedding) = dims)
);
CREATE INDEX rag_embeddings_org_model_idx ON rag_embeddings ("orgId", model, dims);

CREATE TABLE rag_ingestion_jobs (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "orgId"          UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  "documentId"     UUID REFERENCES rag_documents(id) ON DELETE SET NULL,
  "sourceType"     TEXT NOT NULL,
  "sourceRecordId" TEXT NOT NULL,
  status           TEXT NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED', 'RUNNING', 'DONE', 'UNCHANGED', 'DELETED', 'FAILED')),
  stage            TEXT,
  "chunkCount"     INTEGER,
  "embeddingModel" TEXT,
  error            TEXT,
  "createdBy"      UUID NOT NULL,
  "createdAt"      TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "finishedAt"     TIMESTAMPTZ(6)
);
CREATE INDEX rag_ingestion_jobs_org_idx ON rag_ingestion_jobs ("orgId", "createdAt");

-- ───────────── Assistant ─────────────
CREATE TABLE chat_threads (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "orgId"     UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  "userId"    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title       TEXT NOT NULL DEFAULT 'New conversation',
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updatedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "deletedAt" TIMESTAMPTZ(6)
);
CREATE INDEX chat_threads_user_idx ON chat_threads ("orgId", "userId", "updatedAt" DESC);
CREATE TABLE chat_messages (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "threadId"         UUID NOT NULL REFERENCES chat_threads(id) ON DELETE CASCADE,
  "orgId"            UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  "userId"           UUID NOT NULL,
  role               TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content            TEXT NOT NULL,
  status             TEXT NOT NULL DEFAULT 'COMPLETE' CHECK (status IN ('STREAMING', 'COMPLETE', 'REFUSED', 'ERROR')),
  intent             TEXT,
  citations          JSONB NOT NULL DEFAULT '[]',
  "toolCalls"        JSONB NOT NULL DEFAULT '[]', -- tool names + parameters + record counts, no record contents
  "followUps"        JSONB NOT NULL DEFAULT '[]',
  grounded           BOOLEAN,
  provider           TEXT,
  model              TEXT,
  "promptTokens"     INTEGER,
  "completionTokens" INTEGER,
  "latencyMs"        INTEGER,
  "errorCode"        TEXT,
  "createdAt"        TIMESTAMPTZ(6) NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX chat_messages_thread_idx ON chat_messages ("threadId", "createdAt");
CREATE INDEX chat_messages_org_day_idx ON chat_messages ("orgId", "createdAt");

-- Retrieval metadata only: no question text, no chunk text.
CREATE TABLE rag_retrieval_logs (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "orgId"          UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  "userId"         UUID NOT NULL,
  "messageId"      UUID REFERENCES chat_messages(id) ON DELETE SET NULL,
  intent           TEXT NOT NULL,
  "queryHash"      TEXT NOT NULL,
  "chunkIds"       UUID[] NOT NULL DEFAULT '{}',
  scores           JSONB NOT NULL DEFAULT '[]',
  tools            TEXT[] NOT NULL DEFAULT '{}',
  "embeddingModel" TEXT,
  "latencyMs"      INTEGER,
  "createdAt"      TIMESTAMPTZ(6) NOT NULL DEFAULT now()
);
CREATE INDEX rag_retrieval_logs_org_idx ON rag_retrieval_logs ("orgId", "createdAt");
CREATE TABLE ai_usage_logs (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "orgId"            UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  "userId"           UUID NOT NULL,
  kind               TEXT NOT NULL CHECK (kind IN ('EMBEDDING', 'GENERATION')),
  purpose            TEXT NOT NULL CHECK (purpose IN ('CHAT', 'INGEST', 'RECOMMENDATION', 'HSN')),
  provider           TEXT NOT NULL,
  model              TEXT NOT NULL,
  "promptTokens"     INTEGER NOT NULL DEFAULT 0,
  "completionTokens" INTEGER NOT NULL DEFAULT 0,
  "latencyMs"        INTEGER NOT NULL DEFAULT 0,
  status             TEXT NOT NULL CHECK (status IN ('OK', 'ERROR', 'TIMEOUT', 'INVALID_RESPONSE', 'QUOTA_EXCEEDED')),
  "errorCode"        TEXT,
  "createdAt"        TIMESTAMPTZ(6) NOT NULL DEFAULT now()
);
CREATE INDEX ai_usage_logs_org_day_idx ON ai_usage_logs ("orgId", "createdAt");
CREATE INDEX ai_usage_logs_user_idx ON ai_usage_logs ("orgId", "userId", "createdAt");

-- ───────────── Forecasts and recommendations ─────────────
CREATE TABLE forecasts (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "orgId"          UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  metric           TEXT NOT NULL,
  granularity      TEXT NOT NULL DEFAULT 'MONTH' CHECK (granularity IN ('MONTH')),
  method           TEXT NOT NULL,
  "baselineMethod" TEXT NOT NULL,
  "selectionReason" TEXT NOT NULL,
  horizon          INTEGER NOT NULL CHECK (horizon BETWEEN 1 AND 12),
  "historyStart"   DATE,
  "historyEnd"     DATE,
  "historyPoints"  INTEGER NOT NULL,
  history          JSONB NOT NULL,   -- the exact input series (reproducibility)
  points           JSONB NOT NULL,   -- [{period, value, lower, upper}]
  "intervalLevel"  NUMERIC(4, 2),
  warnings         JSONB NOT NULL DEFAULT '[]',
  limitations      JSONB NOT NULL DEFAULT '[]',
  status           TEXT NOT NULL CHECK (status IN ('OK', 'INSUFFICIENT_DATA')),
  "queryVersion"   TEXT NOT NULL,
  "createdBy"      UUID NOT NULL,
  "createdAt"      TIMESTAMPTZ(6) NOT NULL DEFAULT now()
);
CREATE INDEX forecasts_org_idx ON forecasts ("orgId", metric, "createdAt" DESC);
CREATE TABLE forecast_evaluations (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "orgId"           UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  "forecastId"      UUID NOT NULL REFERENCES forecasts(id) ON DELETE CASCADE,
  method            TEXT NOT NULL,
  "isBaseline"      BOOLEAN NOT NULL,
  "holdoutPeriods"  INTEGER NOT NULL,
  mae               DOUBLE PRECISION,
  rmse              DOUBLE PRECISION,
  mape              DOUBLE PRECISION, -- NULL when actuals contain zeros
  "createdAt"       TIMESTAMPTZ(6) NOT NULL DEFAULT now()
);
CREATE INDEX forecast_evaluations_idx ON forecast_evaluations ("forecastId");
CREATE TABLE recommendations (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "orgId"                UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  kind                   TEXT NOT NULL,
  title                  TEXT NOT NULL,
  observation            TEXT NOT NULL,     -- verified fact, from the analytics engine
  evidence               JSONB NOT NULL,    -- metrics/records/documents with links
  forecast               JSONB,             -- forecast reference, if any
  recommendation         TEXT NOT NULL,     -- suggested action (rule text or LLM phrasing)
  "recommendationSource" TEXT NOT NULL CHECK ("recommendationSource" IN ('RULE', 'LLM')),
  limitations            JSONB NOT NULL DEFAULT '[]',
  "requiresApproval"     BOOLEAN NOT NULL DEFAULT true,
  status                 TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'ACKNOWLEDGED', 'DISMISSED')),
  "decidedBy"            UUID,
  "decidedAt"            TIMESTAMPTZ(6),
  model                  TEXT,
  "periodStart"          DATE,
  "periodEnd"            DATE,
  "fingerprint"          TEXT NOT NULL,     -- kind + subject + period: regeneration does not duplicate
  "createdAt"            TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT recommendations_evidence_present CHECK (jsonb_typeof(evidence) = 'array' AND jsonb_array_length(evidence) > 0),
  CONSTRAINT recommendations_decided CHECK ((status = 'OPEN') = ("decidedBy" IS NULL))
);
CREATE UNIQUE INDEX recommendations_fingerprint ON recommendations ("orgId", fingerprint);

-- ───────────── RLS ─────────────
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['rag_documents', 'rag_document_chunks', 'rag_embeddings', 'rag_ingestion_jobs', 'rag_retrieval_logs', 'ai_usage_logs',
                           'forecasts', 'forecast_evaluations', 'recommendations'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_select ON %I FOR SELECT USING ("orgId" = app_org_id())', t);
    EXECUTE format('CREATE POLICY tenant_insert ON %I FOR INSERT WITH CHECK ("orgId" = app_org_id() AND app_can_write())', t);
    EXECUTE format('CREATE POLICY tenant_update ON %I FOR UPDATE USING ("orgId" = app_org_id() AND app_can_write()) WITH CHECK ("orgId" = app_org_id() AND app_can_write())', t);
    EXECUTE format('CREATE POLICY tenant_delete ON %I FOR DELETE USING ("orgId" = app_org_id() AND app_can_write())', t);
  END LOOP;
  -- Conversations are private to their author inside the organization.
  FOREACH t IN ARRAY ARRAY['chat_threads', 'chat_messages'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY owner_all ON %I FOR ALL USING ("orgId" = app_org_id() AND "userId" = app_user_id() AND app_can_write()) WITH CHECK ("orgId" = app_org_id() AND "userId" = app_user_id() AND app_can_write())', t);
  END LOOP;
END $$;
-- Messages, logs and evaluations are append-only from the app's point of view.
GRANT SELECT, INSERT, UPDATE, DELETE ON rag_documents, rag_document_chunks, rag_embeddings, rag_ingestion_jobs, chat_threads, recommendations TO acculedger_app;
GRANT SELECT, INSERT, UPDATE ON chat_messages TO acculedger_app;
GRANT SELECT, INSERT ON rag_retrieval_logs, ai_usage_logs, forecasts, forecast_evaluations TO acculedger_app;
REVOKE UPDATE, DELETE ON rag_retrieval_logs, ai_usage_logs, forecasts, forecast_evaluations FROM acculedger_app;

-- Chunks and embeddings must belong to the same org as their document / chunk.
CREATE FUNCTION rag_same_org() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE o UUID;
BEGIN
  IF TG_TABLE_NAME = 'rag_document_chunks' THEN SELECT "orgId" INTO o FROM rag_documents WHERE id = NEW."documentId";
  ELSE SELECT "orgId" INTO o FROM rag_document_chunks WHERE id = NEW."chunkId"; END IF;
  IF o IS DISTINCT FROM NEW."orgId" THEN RAISE EXCEPTION 'knowledge-base rows must stay inside one organization' USING ERRCODE = '42501'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rag_chunks_same_org BEFORE INSERT OR UPDATE ON rag_document_chunks FOR EACH ROW EXECUTE FUNCTION rag_same_org();
CREATE TRIGGER rag_embeddings_same_org BEFORE INSERT OR UPDATE ON rag_embeddings FOR EACH ROW EXECUTE FUNCTION rag_same_org();
-- A message belongs to its thread's org and author.
CREATE FUNCTION chat_message_matches_thread() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE t chat_threads;
BEGIN
  SELECT * INTO t FROM chat_threads WHERE id = NEW."threadId";
  IF t IS NULL OR t."orgId" <> NEW."orgId" OR t."userId" <> NEW."userId" OR t."deletedAt" IS NOT NULL THEN
    RAISE EXCEPTION 'message does not match an open thread of this user' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER chat_messages_thread BEFORE INSERT ON chat_messages FOR EACH ROW EXECUTE FUNCTION chat_message_matches_thread();

/*
 * Hybrid retrieval, organization-scoped (explicit app_org_id() filter + RLS), ACTIVE documents only, restricted to the
 * permission resources the caller holds and optional source types. Vector candidates (cosine) and keyword candidates
 * (ts_rank_cd) are fused with Reciprocal Rank Fusion (k = 60). Vector-only hits below p_min_similarity are dropped.
 * Returns up to 2 × p_k rows for reranking and token budgeting in the service layer. Never returns other orgs' rows.
 */
CREATE FUNCTION rag_hybrid_search(p_query TEXT, p_embedding REAL[], p_model TEXT, p_resources TEXT[], p_source_types TEXT[], p_k INTEGER, p_min_similarity DOUBLE PRECISION)
RETURNS TABLE ("chunkId" UUID, "documentId" UUID, "sourceType" TEXT, "sourceRecordId" TEXT, title TEXT, version INTEGER, page INTEGER, section TEXT,
               content TEXT, "tokenCount" INTEGER, similarity DOUBLE PRECISION, "keywordRank" REAL, "vectorRank" INTEGER, "keywordRankPos" INTEGER, rrf DOUBLE PRECISION)
LANGUAGE plpgsql STABLE AS $$
DECLARE dims INTEGER := cardinality(p_embedding); k INTEGER := least(greatest(COALESCE(p_k, 5), 1), 50); vexpr TEXT; qexpr TEXT;
BEGIN
  -- With real pgvector, cast to a typed vector so a per-dimension HNSW index (rag_ensure_vector_index) can be used.
  IF p_embedding IS NOT NULL AND NOT rag_vector_shim() THEN
    vexpr := format('(e.embedding::vector(%s))', dims); qexpr := format('($2::vector(%s))', dims);
  ELSE
    vexpr := 'e.embedding'; qexpr := '($2::vector)';
  END IF;
  RETURN QUERY EXECUTE format($q$
    WITH docs AS (
      SELECT d.* FROM rag_documents d
      WHERE d."orgId" = app_org_id() AND d.status = 'ACTIVE' AND d."requiredResource" = ANY ($4) AND ($5 IS NULL OR d."sourceType" = ANY ($5))),
    vec AS (
      SELECT c.id, 1 - (%1$s <=> %2$s) AS sim, row_number() OVER (ORDER BY %1$s <=> %2$s) AS r
      FROM rag_embeddings e JOIN rag_document_chunks c ON c.id = e."chunkId" JOIN docs d ON d.id = c."documentId"
      WHERE $2 IS NOT NULL AND e.model = $3 AND e.dims = %3$s AND e."orgId" = app_org_id()
      ORDER BY %1$s <=> %2$s LIMIT $6 * 4),
    kw AS (
      SELECT c.id, ts_rank_cd(c.search, q.tq) AS kr, row_number() OVER (ORDER BY ts_rank_cd(c.search, q.tq) DESC) AS r
      FROM rag_document_chunks c JOIN docs d ON d.id = c."documentId", (SELECT websearch_to_tsquery('english', COALESCE($1, '')) AS tq) q
      WHERE c.search @@ q.tq AND c."orgId" = app_org_id()
      ORDER BY kr DESC LIMIT $6 * 4),
    u AS (SELECT id FROM vec UNION SELECT id FROM kw)
    SELECT c.id, d.id, d."sourceType", d."sourceRecordId", d.title, d.version, c.page, c.section, c.content, c."tokenCount",
           vec.sim::double precision, kw.kr::real, vec.r::int, kw.r::int,
           (COALESCE(1.0 / (60 + vec.r), 0) + COALESCE(1.0 / (60 + kw.r), 0))::double precision
    FROM u JOIN rag_document_chunks c ON c.id = u.id JOIN docs d ON d.id = c."documentId"
    LEFT JOIN vec ON vec.id = u.id LEFT JOIN kw ON kw.id = u.id
    WHERE kw.id IS NOT NULL OR vec.sim >= $7
    ORDER BY 15 DESC, c.id
    LIMIT $6 * 2 $q$, vexpr, qexpr, COALESCE(dims, 0))
  USING p_query, p_embedding, p_model, p_resources, p_source_types, k, COALESCE(p_min_similarity, 0);
END $$;
GRANT EXECUTE ON FUNCTION rag_hybrid_search(TEXT, REAL[], TEXT, TEXT[], TEXT[], INTEGER, DOUBLE PRECISION) TO acculedger_app;

/* Owner-only: HNSW index for one embedding dimension (run once after choosing the embedding model). pgvector only. */
CREATE FUNCTION rag_ensure_vector_index(p_dims INTEGER) RETURNS TEXT LANGUAGE plpgsql AS $$
DECLARE name TEXT := format('rag_embeddings_hnsw_%s', p_dims);
BEGIN
  IF rag_vector_shim() THEN RETURN 'skipped: test shim has no ANN indexes'; END IF;
  IF p_dims NOT BETWEEN 8 AND 2000 THEN RAISE EXCEPTION 'HNSW supports up to 2000 dimensions for vector'; END IF;
  EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON rag_embeddings USING hnsw ((embedding::vector(%s)) vector_cosine_ops) WHERE dims = %s', name, p_dims, p_dims);
  RETURN name;
END $$;
REVOKE ALL ON FUNCTION rag_ensure_vector_index(INTEGER) FROM PUBLIC;
