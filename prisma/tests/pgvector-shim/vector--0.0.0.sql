-- TEST-ONLY SHIM of pgvector's SQL surface used by AccuLedger: a `vector` domain over real[], the `<=>` cosine
-- distance operator and vector_dims(). No HNSW/IVFFlat, no typmods. Production uses the real pgvector extension.
CREATE DOMAIN vector AS real[];
CREATE FUNCTION vector_dims(real[]) RETURNS integer LANGUAGE sql IMMUTABLE STRICT AS $$ SELECT cardinality($1) $$;
CREATE FUNCTION shim_cosine_distance(a real[], b real[]) RETURNS double precision LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT CASE WHEN cardinality(a) <> cardinality(b) THEN NULL
              WHEN sqrt(sum(x * x)) * sqrt(sum(y * y)) = 0 THEN NULL
              ELSE 1 - sum(x * y) / (sqrt(sum(x * x)) * sqrt(sum(y * y))) END
  FROM unnest(a, b) AS t(x, y) $$;
CREATE OPERATOR <=> (LEFTARG = real[], RIGHTARG = real[], FUNCTION = shim_cosine_distance, COMMUTATOR = <=>);
