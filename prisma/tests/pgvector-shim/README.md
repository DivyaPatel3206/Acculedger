# Test-only pgvector shim

`vector.control` + `vector--0.0.0.sql` define a SQL-only stand-in for the parts of pgvector AccuLedger uses
(`vector` type, `<=>` cosine distance, `vector_dims`). It exists so `pnpm test:sql` can run on a PostgreSQL without
pgvector. It has **no ANN indexes** and is slow. Install (root): copy both files into `$(pg_config --sharedir)/extension/`.

Production and Docker use real pgvector (`pgvector/pgvector:pg16`). `rag_vector_shim()` reports which one is installed;
the search function then uses typed casts and the HNSW index only with real pgvector.
