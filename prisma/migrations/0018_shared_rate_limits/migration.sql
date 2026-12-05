-- Shared rate limits (free hosting). On serverless hosts every copy of the app has its own memory, so a limit counted in
-- memory is only best-effort. These counters live in Postgres so they hold across every copy.
-- Keys are SHA-256 hashes made by the app (never a raw IP address, user id or path). The app role has NO access to the
-- table; it may only call the functions below, which run as the owner.
CREATE TABLE rate_limits (
  key           TEXT PRIMARY KEY,
  count         INTEGER NOT NULL,
  "lastRequest" BIGINT NOT NULL,           -- milliseconds since 1970 (Better Auth's format; window start for app limits)
  "expiresAt"   TIMESTAMPTZ(6) NOT NULL,   -- after this the row is stale and may be swept
  CONSTRAINT rate_limits_key CHECK (key ~ '^(auth|app):[a-z0-9_.-]{0,40}:?[0-9a-f]{64}$'),
  CONSTRAINT rate_limits_count CHECK (count >= 0)
);
CREATE INDEX rate_limits_expires ON rate_limits ("expiresAt");
-- RLS enabled with no policy: the app role sees no rows even if a grant is added by mistake. Not forced, so the owner's
-- SECURITY DEFINER functions below still work on hosts where the owner has no BYPASSRLS (e.g. Neon).
ALTER TABLE rate_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON rate_limits FROM PUBLIC;
REVOKE ALL ON rate_limits FROM acculedger_app;

-- App limits: fixed window. Counts this request and answers whether it is within p_max for the current window.
-- One statement (INSERT … ON CONFLICT), so two servers counting at the same moment cannot both slip through.
CREATE FUNCTION rate_limit_hit(p_key TEXT, p_max INTEGER, p_window_s INTEGER) RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  t   TIMESTAMPTZ := clock_timestamp();
  ms  BIGINT := floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint;
  n   INTEGER;
BEGIN
  IF p_key IS NULL OR p_key !~ '^app:[a-z0-9_.-]{1,40}:[0-9a-f]{64}$' OR p_max IS NULL OR p_max < 1 OR p_max > 100000
     OR p_window_s IS NULL OR p_window_s < 1 OR p_window_s > 86400 THEN
    RAISE EXCEPTION 'invalid rate limit request' USING ERRCODE = '22023';
  END IF;
  INSERT INTO rate_limits AS r (key, count, "lastRequest", "expiresAt")
  VALUES (p_key, 1, ms, t + make_interval(secs => p_window_s))
  ON CONFLICT (key) DO UPDATE SET
    count         = CASE WHEN r."expiresAt" <= t THEN 1 ELSE LEAST(r.count + 1, 1000000) END,
    "lastRequest" = CASE WHEN r."expiresAt" <= t THEN ms ELSE r."lastRequest" END,
    "expiresAt"   = CASE WHEN r."expiresAt" <= t THEN t + make_interval(secs => p_window_s) ELSE r."expiresAt" END
  RETURNING count INTO n;
  RETURN n <= p_max;
END $$;

-- Better Auth's sign-in limits (its "customStorage" interface: get a counter, set a counter).
CREATE FUNCTION auth_rate_get(p_key TEXT) RETURNS TABLE (count INTEGER, "lastRequest" BIGINT)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT r.count, r."lastRequest" FROM rate_limits r WHERE r.key = p_key AND p_key ~ '^auth:[0-9a-f]{64}$';
$$;
CREATE FUNCTION auth_rate_set(p_key TEXT, p_count INTEGER, p_last BIGINT) RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF p_key IS NULL OR p_key !~ '^auth:[0-9a-f]{64}$' OR p_count IS NULL OR p_count < 0 OR p_last IS NULL OR p_last < 0 THEN
    RAISE EXCEPTION 'invalid rate limit request' USING ERRCODE = '22023';
  END IF;
  -- Kept for a day after the last request: longer than any sign-in window (the longest is one hour).
  INSERT INTO rate_limits AS r (key, count, "lastRequest", "expiresAt")
  VALUES (p_key, LEAST(p_count, 1000000), p_last, to_timestamp(p_last / 1000.0) + interval '1 day')
  ON CONFLICT (key) DO UPDATE SET count = EXCLUDED.count, "lastRequest" = EXCLUDED."lastRequest", "expiresAt" = EXCLUDED."expiresAt";
END $$;

-- Daily clean-up of stale counters. Returns how many rows it removed.
CREATE FUNCTION rate_limits_sweep() RETURNS INTEGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE n INTEGER;
BEGIN
  DELETE FROM rate_limits WHERE "expiresAt" < clock_timestamp() - interval '1 hour';
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

REVOKE ALL ON FUNCTION rate_limit_hit(TEXT, INTEGER, INTEGER), auth_rate_get(TEXT), auth_rate_set(TEXT, INTEGER, BIGINT), rate_limits_sweep() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rate_limit_hit(TEXT, INTEGER, INTEGER), auth_rate_get(TEXT), auth_rate_set(TEXT, INTEGER, BIGINT), rate_limits_sweep() TO acculedger_app;
