-- Phase 3 measure (design spec): time from sign-up to the first confirmed bill, per business.
-- Run as the migration owner (it reads across businesses), e.g.:
--   psql "$DATABASE_URL" -f scripts/onboarding-times.sql
-- Only times and counts are printed: no names, numbers, GSTINs or amounts.
WITH owners AS (
  SELECT m."orgId", min(u."createdAt") AS signed_up
    FROM memberships m JOIN users u ON u.id = m."userId"
   WHERE m.role = 'OWNER' GROUP BY m."orgId"
), firsts AS (
  SELECT o.id AS org_id, o."createdAt" AS business_at,
         (SELECT min(d."createdAt") FROM documents d WHERE d."orgId" = o.id) AS first_upload,
         (SELECT min(r."confirmedAt") FROM ocr_results r WHERE r."orgId" = o.id AND r."confirmedAt" IS NOT NULL) AS first_confirmed
    FROM organizations o
)
SELECT left(f.org_id::text, 8) AS business,
       to_char(w.signed_up AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI') AS signed_up_ist,
       round(extract(epoch FROM f.business_at - w.signed_up))::int AS s_to_business,
       round(extract(epoch FROM f.first_upload - w.signed_up))::int AS s_to_first_upload,
       round(extract(epoch FROM f.first_confirmed - w.signed_up))::int AS s_to_first_confirmed,
       CASE WHEN f.first_confirmed IS NULL THEN 'not yet' WHEN f.first_confirmed - w.signed_up <= interval '60 seconds' THEN 'under 60 s' ELSE 'over 60 s' END AS target
  FROM firsts f JOIN owners w ON w."orgId" = f.org_id
 ORDER BY w.signed_up DESC
 LIMIT 50;

-- Buyers who opened, answered and started joining from bill links (counts only).
SELECT count(*) AS links, count("firstViewedAt") AS opened, count(response) AS answered,
       count(*) FILTER (WHERE response = 'ACCEPTED') AS said_right, count("joinStartedAt") AS started_joining
  FROM bill_links;
