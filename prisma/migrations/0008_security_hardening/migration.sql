-- Day 8 security hardening (defence in depth; no behaviour change for the application).
-- Internal SECURITY DEFINER helpers must not be callable directly by the application role: they are reached only
-- through triggers or other definer functions. Trigger functions that call them become definer themselves.

ALTER FUNCTION lifecycle_audit_trigger() SECURITY DEFINER SET search_path = public, pg_temp;
ALTER FUNCTION invoice_integrity_trigger() SECURITY DEFINER SET search_path = public, pg_temp;
REVOKE EXECUTE ON FUNCTION _lifecycle_audit(uuid, text, text, text, jsonb, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION invoice_integrity_snapshot(uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION audit_chain_link() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION lifecycle_audit_trigger(), invoice_integrity_trigger() FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'acculedger_app') THEN
    REVOKE EXECUTE ON FUNCTION _lifecycle_audit(uuid, text, text, text, jsonb, jsonb), invoice_integrity_snapshot(uuid, uuid), audit_chain_link() FROM acculedger_app;
  END IF;
END $$;

-- Integrity/audit tables: the application may read and append, never rewrite (already enforced by triggers; grants
-- are tightened here too).
REVOKE UPDATE, DELETE, TRUNCATE ON risk_alert_events, ai_alert_explanations, integrity_batches, supplier_ratings FROM acculedger_app;
REVOKE TRUNCATE ON audit_logs, risk_alerts, simulated_ledger_entries, sim_journals FROM acculedger_app;
