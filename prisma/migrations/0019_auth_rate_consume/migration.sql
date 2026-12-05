-- Better Auth 1.7+ asks custom rate-limit storage for ONE atomic "consume" call (check and count together) instead
-- of separate get/set. This adds it on the same rate_limits table (0018) and removes the old get/set functions.
CREATE FUNCTION auth_rate_consume(p_key TEXT, p_max INTEGER, p_window_s INTEGER)
RETURNS TABLE (allowed BOOLEAN, "retryAfter" INTEGER)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  t   TIMESTAMPTZ := clock_timestamp();
  ms  BIGINT := floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint;
  n   INTEGER;
  ex  TIMESTAMPTZ;
BEGIN
  IF p_key IS NULL OR p_key !~ '^auth:[0-9a-f]{64}$' OR p_max IS NULL OR p_max < 1 OR p_max > 100000
     OR p_window_s IS NULL OR p_window_s < 1 OR p_window_s > 86400 THEN
    RAISE EXCEPTION 'invalid rate limit request' USING ERRCODE = '22023';
  END IF;
  INSERT INTO rate_limits AS r (key, count, "lastRequest", "expiresAt")
  VALUES (p_key, 1, ms, t + make_interval(secs => p_window_s))
  ON CONFLICT (key) DO UPDATE SET
    count         = CASE WHEN r."expiresAt" <= t THEN 1 ELSE LEAST(r.count + 1, 1000000) END,
    "lastRequest" = CASE WHEN r."expiresAt" <= t THEN ms ELSE r."lastRequest" END,
    "expiresAt"   = CASE WHEN r."expiresAt" <= t THEN t + make_interval(secs => p_window_s) ELSE r."expiresAt" END
  RETURNING r.count, r."expiresAt" INTO n, ex;
  allowed := n <= p_max;
  "retryAfter" := CASE WHEN n <= p_max THEN NULL ELSE GREATEST(1, ceil(extract(epoch FROM ex - t))::int) END;
  RETURN NEXT;
END $$;

REVOKE ALL ON FUNCTION auth_rate_consume(TEXT, INTEGER, INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_rate_consume(TEXT, INTEGER, INTEGER) TO acculedger_app;

DROP FUNCTION auth_rate_get(TEXT);
DROP FUNCTION auth_rate_set(TEXT, INTEGER, BIGINT);
