-- Day 9: automatic notifications (bill read/unreadable, overdue, late-payment risk, audit signals, GSTIN status,
-- GST due dates, monthly summary, team and auditor-access changes).
--
--  * notification_dedup: one alert per event per person, so daily jobs can run repeatedly without repeating
--    themselves ("overdue:<invoice>", "gst-due:2026-12:gstr1", …). A separate table because notifications is FORCE RLS
--    and INSERT … ON CONFLICT applies the SELECT policy, which hides other recipients' rows from the function. This
--    table is not forced (the owning definer function reads it) and the app role has no grant on it at all.
--  * notify_members(): the only new way to create a notification. SECURITY DEFINER because the app role has no
--    INSERT grant on notifications. It accepts calls only (a) from a member of the target organization acting in that
--    organization with write access, or (b) from the scheduled-job system user with that organization selected.
--    Recipients are that organization's members with the given roles, optionally one specific member, or an auditor
--    with an engagement on the organization. It can never reach users outside the organization.
--  * scheduled_orgs: the list of organizations the daily job walks. organizations is FORCE RLS (even the owner sees
--    nothing without a tenant context), so, like reminder_settings, this list lives in an un-forced table that only
--    the system user can read. Filled by trigger on new organizations and backfilled here.

CREATE TABLE IF NOT EXISTS notification_dedup (
  "userId"    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  "dedupKey"  TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  PRIMARY KEY ("userId", "dedupKey")
);
ALTER TABLE notification_dedup ENABLE ROW LEVEL SECURITY; -- no policies and no grants: only the definer function uses it
REVOKE ALL ON notification_dedup FROM acculedger_app;

CREATE OR REPLACE FUNCTION notify_members(
  p_org UUID, p_roles TEXT[], p_user UUID, p_kind TEXT, p_title TEXT, p_body TEXT, p_etype TEXT, p_eid UUID, p_dedup TEXT
) RETURNS INTEGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE caller UUID := app_user_id(); n INTEGER := 0;
BEGIN
  IF p_org IS NULL OR app_org_id() IS DISTINCT FROM p_org OR NOT app_can_write() THEN
    RAISE EXCEPTION 'notify_members: organization context required' USING ERRCODE = '42501';
  END IF;
  IF caller IS DISTINCT FROM app_system_user()
     AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m."orgId" = p_org AND m."userId" = caller) THEN
    RAISE EXCEPTION 'notify_members: caller is not a member' USING ERRCODE = '42501';
  END IF;
  IF p_kind !~ '^[a-z_]+(\.[a-z_]+)+$' OR length(p_title) NOT BETWEEN 1 AND 200 OR length(p_body) > 2000
     OR (p_dedup IS NOT NULL AND length(p_dedup) > 200) THEN
    RAISE EXCEPTION 'notify_members: invalid notification' USING ERRCODE = '22023';
  END IF;

  -- Recipients → claim the dedup key (owner, un-forced table) → insert only for newly claimed recipients.
  -- No RETURNING on notifications: recipients' rows are not visible to the caller under its SELECT policy.
  WITH r AS (
    SELECT m."userId" AS uid FROM memberships m
     WHERE m."orgId" = p_org AND (p_user IS NULL AND m.role::text = ANY (p_roles) OR m."userId" = p_user)
    UNION
    SELECT e."auditorUserId" FROM audit_engagements e
     WHERE p_user IS NOT NULL AND e."orgId" = p_org AND e."auditorUserId" = p_user
  ), claimed AS (
    INSERT INTO notification_dedup ("userId", "dedupKey") SELECT uid, p_dedup FROM r WHERE p_dedup IS NOT NULL
    ON CONFLICT DO NOTHING RETURNING "userId"
  )
  INSERT INTO notifications ("orgId", "userId", kind, title, body, "entityType", "entityId")
  SELECT p_org, r.uid, p_kind, p_title, p_body, p_etype, p_eid FROM r
   WHERE p_dedup IS NULL OR r.uid IN (SELECT "userId" FROM claimed);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION notify_members(UUID, TEXT[], UUID, TEXT, TEXT, TEXT, TEXT, UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION notify_members(UUID, TEXT[], UUID, TEXT, TEXT, TEXT, TEXT, UUID, TEXT) TO acculedger_app;

CREATE TABLE IF NOT EXISTS scheduled_orgs (
  "orgId"     UUID PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now()
);
ALTER TABLE scheduled_orgs ENABLE ROW LEVEL SECURITY; -- NOT forced: the scheduler lists organizations
DROP POLICY IF EXISTS scheduled_orgs_system ON scheduled_orgs;
CREATE POLICY scheduled_orgs_system ON scheduled_orgs FOR SELECT USING (app_user_id() = app_system_user());
GRANT SELECT ON scheduled_orgs TO acculedger_app;

CREATE OR REPLACE FUNCTION scheduled_orgs_add() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  INSERT INTO scheduled_orgs ("orgId") VALUES (NEW.id) ON CONFLICT DO NOTHING;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION scheduled_orgs_add() FROM PUBLIC;
DROP TRIGGER IF EXISTS organizations_scheduled ON organizations;
CREATE TRIGGER organizations_scheduled AFTER INSERT ON organizations FOR EACH ROW EXECUTE FUNCTION scheduled_orgs_add();

-- Backfill existing organizations (FORCE RLS hides them from the owner, so lift it for this statement only).
ALTER TABLE organizations NO FORCE ROW LEVEL SECURITY;
INSERT INTO scheduled_orgs ("orgId") SELECT id FROM organizations ON CONFLICT DO NOTHING;
ALTER TABLE organizations FORCE ROW LEVEL SECURITY;
