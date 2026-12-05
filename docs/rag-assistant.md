# Day 6 — RAG financial assistant

AccuLedger's assistant answers questions from the organization's own records. It is **read-only**, uses a
**locally hosted or open-source model** that you configure (no Anthropic API or SDK anywhere), and every number it
states comes from a database query or the statistical forecasting code — never from the model or from vector search.

## 1. Architecture

```text
question (masked: PAN/GSTIN/bank/phone/email/Aadhaar)
  │
  ├─ intent detection (src/server/rag/intent.ts) — deterministic rules on the USER'S question only
  │     ├─ action request (pay/approve/file/edit/…) → refused before any retrieval
  │     ├─ STRUCTURED → read-only tools (src/server/rag/tools.ts)           ── exact figures ("FACTS")
  │     └─ DOCUMENTS / "why/explain" → hybrid retrieval                    ── quoted passages ("DOCUMENTS")
  │            query embedding (configured embedder) → rag_hybrid_search()  (pgvector cosine + full-text, RRF)
  │            → rerank (term coverage, near-duplicate removal) → token-budget selection
  ├─ context builder (context.ts): facts first, documents inside <document> delimiters marked untrusted
  ├─ generation (src/server/llm): Ollama /api/chat or OpenAI-compatible /v1/chat/completions, streamed
  ├─ validation (validate.ts): citation ids must exist; every ₹/%/3+-digit number must appear in FACTS/DOCUMENTS;
  │     no "I have paid/approved…" claims → otherwise the deterministic extractive answer is used
  └─ persisted reply with citations (record links + document page/section), follow-ups, usage logs
```

Files: `src/server/rag/*` (text, intent, context, validate, tools, ingest.service, assistant.service, usage, actions),
`src/server/llm/*` (providers), `src/app/api/assistant/chat/route.ts` (NDJSON stream), `src/app/(app)/assistant`,
`src/components/assistant/assistant-chat.tsx`. Migration `prisma/migrations/0006_rag_assistant_analytics`.

Why the model never chooses tools: tool calls are planned from the user's text by `detectIntent`, not by model
function-calling. Retrieved documents and model output therefore cannot trigger tools, widen access or change
parameters (prompt injection cannot reach authorization). Short follow-ups ("and last month?") reuse the previous
*user* question's tools with the new period.

## 2. Model configuration (nothing hard-coded)

| Variable | Meaning | Default |
|---|---|---|
| `RAG_PROVIDER` | `ollama` · `openai_compatible` (vLLM, llama.cpp `llama-server`, LM Studio, LocalAI, TGI) · `none` | `none` |
| `RAG_EMBEDDING_PROVIDER` | same values plus `hash` (dev-only feature hashing) and `none` (keyword only) | = `RAG_PROVIDER`; `hash` in dev when provider is `none` |
| `RAG_BASE_URL` | model server URL, e.g. `http://localhost:11434` (Ollama) or `http://localhost:8000` (vLLM) | — |
| `RAG_API_KEY` | optional bearer token for a self-hosted gateway | — |
| `RAG_GENERATION_MODEL` / `RAG_EMBEDDING_MODEL` | names exactly as your server lists them | **required**; missing ⇒ that half is disabled, never guessed |
| `RAG_TOP_K` | passages returned after rerank (SQL fetches up to 2×k candidates) | 6 |
| `RAG_SIMILARITY_THRESHOLD` | minimum cosine similarity for vector-only hits | 0.35 |
| `RAG_MAX_CONTEXT_TOKENS` / `RAG_MAX_ANSWER_TOKENS` | prompt budget (facts always first) / generation cap | 3000 / 700 |
| `RAG_TIMEOUT_MS` | per model request (connect + between stream chunks) | 45000 |
| `AI_USER_MESSAGES_PER_MINUTE`, `AI_ORG_DAILY_MESSAGES`, `AI_ORG_DAILY_TOKENS` | usage controls | 8 / 300 / 400000 |

Compatible models: any instruction-tuned chat model your server hosts (an 7–9B open-weights instruct model is enough
for short cited answers; larger is better at following the citation format) and any text-embedding model. Embedding
dimensions are read from the response (8–4096 supported). Changing `RAG_EMBEDDING_MODEL` is safe: embeddings are keyed
by `(chunkId, model)`; run "Refresh knowledge base" to fill the new model's vectors.

### Setup (Ollama example)

```bash
docker compose up -d                 # PostgreSQL 16 + pgvector (image pgvector/pgvector:pg16)
pnpm prisma migrate deploy           # applies 0006 (CREATE EXTENSION vector)
ollama serve                         # https://ollama.com
ollama pull <chat-model> && ollama pull <embedding-model>
# .env
RAG_PROVIDER=ollama
RAG_BASE_URL=http://localhost:11434
RAG_GENERATION_MODEL=<chat-model>
RAG_EMBEDDING_MODEL=<embedding-model>
pnpm dev   # open /assistant → "Refresh knowledge base" once (OCR uploads index automatically afterwards)
```

With `RAG_PROVIDER=none` the assistant still works: it answers with the extractive summary of facts and passages.
Optionally, once per embedding dimension, the DB owner can run `SELECT rag_ensure_vector_index(<dims>)` to build an
HNSW index (partial index per dimension; skipped on the test shim). Sequential cosine scan is fine for an MVP-sized
knowledge base.

## 3. Ingestion

`ingest.service.ts`. Pipeline: load text → `normalize()` (NFKC, control chars, OCR hyphenation) → `mask()` →
content hash → version check → `chunk()` (≤350 est. tokens, 40-token overlap, paragraph→sentence→word splits, never
across pages) → chunks stored with page/section → embeddings in batches of 16.

Indexed sources (deliberately *not* every transaction):

| Source type | What | Permission to retrieve |
|---|---|---|
| `OCR_INVOICE`, `UPLOADED_PDF` | OCR text of uploads (auto-indexed when an OCR job completes) | documents:read |
| `PRODUCT` | name, SKU, unit, GST rate, HSN (no purchase cost) | products:read |
| `SUPPLIER`, `CUSTOMER` | name + masked identifiers | parties:read |
| `SALES_RECORD`, `PURCHASE_RECORD` | only invoices with notes/payment terms; amounts stay in the database | sales:read / purchases:read |
| `BUSINESS_SUMMARY` | monthly summary generated from exact aggregates (last 12 complete months) | reports:read |
| `GST_REFERENCE`, `ACCOUNTING_REFERENCE`, `BUSINESS_REPORT` | text added by an owner/accountant | gst / ledger / reports |

Metadata per chunk/document: document id, org id, source type, source record id, page/section, created/updated
timestamps, version, `requiredResource` (access permission), content hash (document and chunk).

Lifecycle: same hash ⇒ `UNCHANGED` (only missing embeddings are filled); changed ⇒ new version, previous marked
`SUPERSEDED` and its chunks deleted; source gone / no text ⇒ `DELETED` (chunks and embeddings removed, marker row
kept). Retrieval returns `ACTIVE` documents only. Embedding failures leave the document searchable by keyword
(`KEYWORD_ONLY` stage in `rag_ingestion_jobs`).

## 4. Retrieval and ranking

`rag_hybrid_search(query, embedding real[], model, resources text[], source_types text[], k, min_similarity)` —
SECURITY INVOKER, so RLS applies; plus explicit `orgId = app_org_id()`, `status = 'ACTIVE'`, `requiredResource =
ANY(resources)` (the caller passes only resources the user can read), optional source-type filter.

- vector list: cosine similarity on embeddings of the *same model*, top 2k
- keyword list: `ts_rank_cd` on the generated `tsvector`, top 2k
- fusion: Reciprocal Rank Fusion (k = 60); vector-only hits below the threshold are dropped
- TypeScript rerank: fused score + query-term coverage + similarity; near-duplicate passages from the same page removed
- context selection: facts are never dropped for documents; passages added greedily within `RAG_MAX_CONTEXT_TOKENS`

Numeric questions ("sales in October") are answered by aggregation tools, never by similarity search.

## 5. Vector database design

PostgreSQL + pgvector only (no external vector DB). `rag_embeddings(chunkId, model, dims, embedding vector)` with
`UNIQUE(chunkId, model)` and `CHECK(vector_dims(embedding) = dims)`, so several models/dimensions can coexist during a
migration. Per-dimension HNSW partial indexes via `rag_ensure_vector_index`. Same-org triggers prevent attaching a chunk
or embedding to another organization's document. Locally (no pgvector package available here) tests ran against
`prisma/tests/pgvector-shim` — a test-only extension with identical cosine semantics but no ANN index.

## 6. Read-only tools

`invoice_lookup`, `payment_status`, `sales_summary`, `purchase_summary`, `overdue_invoices`, `outstanding_customers`,
`supplier_payables`, `top_products`, `customer_trends`, `supplier_transactions`, `audit_alerts` (tax-review flags,
risk alerts, open disputes), `gst_summary`, `sales_trend`, `forecast`, `recommendations`. Each declares the permissions
it needs and is skipped (`FORBIDDEN`) otherwise; invoice-level tools also re-check sales/purchases per row. Queries are
fixed and parameterised; output text is masked; tools touching party/invoice detail write an
`assistant.tool_access` audit row (tool, parameters, record count — no results). Each tool runs inside a savepoint,
so one failure does not abort the others. No tool writes business data.

## 7. Chat, limits and logging

Threads/messages are private to the user (RLS: org **and** user). Messages persist intent, citations, tool calls,
follow-ups, grounded flag, model, tokens, latency and error code. Streaming: NDJSON `meta → delta* → final | error`;
the final event can replace streamed text if validation fails. Errors handled: timeout, unreachable server, HTTP
errors (response bodies never logged), malformed stream, early stream end, cancelled request (Stop button).

Usage controls: per-user messages/minute, per-org messages/day, per-org tokens/day, counted from the database (works
across instances); refusals logged as `QUOTA_EXCEEDED`. `ai_usage_logs` stores provider, model, tokens, latency,
status — never prompts or answers. `rag_retrieval_logs` stores intent, a hash of the question, chunk ids and scores.

## 8. Security boundaries

- No SQL from the model; no model-chosen tools; read-only tools with independent authorization.
- Org isolation in every path: RLS (FORCE) on all Day 6 tables + explicit org filters + same-org triggers.
- Masking before storage/embedding/prompting: PAN, GSTIN (state + last 3 kept), IFSC (bank code kept), bank account
  (last 4), card-like numbers, Aadhaar, phone, email. The user's own question is masked before storage too.
- Documents are untrusted: delimiter look-alikes neutralised, injection phrases detected and reported to the user, the
  system prompt forbids following them, and — decisively — documents cannot affect tools or permissions anyway.
- Action requests are refused before retrieval; answers claiming actions are rejected by validation.
- Auditors, customers and platform admins cannot use the assistant (it reads with *member* permissions); auditors keep
  their existing read-only views.

## 9. Tests

- `src/server/rag/__tests__/rag-core.test.ts` — normalisation, masking, chunking, period parsing, intent/refusals,
  follow-ups, RRF/rerank, token budget, injection handling, answer validation, extractive fallback.
- `src/server/llm/__tests__/providers.test.ts` — Ollama NDJSON and OpenAI-compatible SSE streaming, usage, timeouts,
  HTTP errors, malformed/early-ended streams, embedding shape validation, no default model names, hash embedder.
- `prisma/tests/rag_assistant.test.sql` — hybrid search (vector, keyword, RRF, threshold), metadata and permission
  filters, model separation, superseded/deleted exclusion, org isolation, chat privacy, append-only logs,
  recommendation evidence/fingerprint/decision constraints.
- `src/server/__tests__/assistant-flow.int.test.ts` — end-to-end through services (needs a real database + packages).

## 10. Limitations

- Intent detection is rule-based English; unusual phrasings fall back to document search. Hindi/Gujarati not handled.
- The validator is strict: an answer that rephrases a figure in a different format falls back to the extractive answer.
- Token counts for budgets are estimates (≈4 chars/token); the server-reported counts are logged.
- No ANN index is created automatically; large knowledge bases should run `rag_ensure_vector_index`.
- Scanned PDFs are covered through OCR; native PDF text extraction beyond the Day 3 pipeline is not added.
