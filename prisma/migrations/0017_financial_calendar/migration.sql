-- Financial calendar (Swiss editorial redesign). The calendar is a time layer over records that already exist
-- (bills, payments, reminders, bank lines): those are read, never copied. Only two kinds of rows are new:
--   1. calendar_tasks: internal tasks, follow-ups and recurring-expense reminders a person adds. A task is a plan, not a
--      financial record: completing a recurring-expense reminder does not create an expense or a payment.
--   2. compliance_deadlines: tax and statutory due dates the business configures and confirms. Nothing is built in,
--      because dates differ by registration type and the government extends them; a deadline is a reminder, never a
--      filed return.
-- Every change to a task is kept in calendar_task_events (append-only): created, rescheduled, completed, reopened.

CREATE TABLE calendar_tasks (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "orgId"         UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  kind            TEXT NOT NULL DEFAULT 'TASK',
  title           TEXT NOT NULL,
  notes           TEXT,
  "dueDate"       DATE NOT NULL,
  recurrence      TEXT NOT NULL DEFAULT 'NONE',
  "anchorDay"     SMALLINT,                               -- day of month a monthly series keeps (31 → 28/29/30/31)
  "amountPaise"   BIGINT,                                 -- expected amount of a recurring expense: a plan, not a record
  "customerId"    UUID REFERENCES customers(id) ON DELETE SET NULL,
  "supplierId"    UUID REFERENCES suppliers(id) ON DELETE SET NULL,
  "invoiceId"     UUID REFERENCES invoices(id) ON DELETE SET NULL,
  status          TEXT NOT NULL DEFAULT 'OPEN',
  "seriesId"      UUID,                                   -- repeats of one recurring task share it
  "completedAt"   TIMESTAMPTZ(6),
  "completedBy"   UUID,
  "createdBy"     UUID NOT NULL,
  "createdAt"     TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updatedAt"     TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT calendar_tasks_kind CHECK (kind IN ('TASK', 'FOLLOW_UP', 'RECURRING_EXPENSE', 'RECONCILIATION')),
  CONSTRAINT calendar_tasks_status CHECK (status IN ('OPEN', 'DONE', 'CANCELLED')),
  CONSTRAINT calendar_tasks_recurrence CHECK (recurrence IN ('NONE', 'WEEKLY', 'MONTHLY', 'QUARTERLY', 'YEARLY')),
  CONSTRAINT calendar_tasks_title CHECK (length(btrim(title)) BETWEEN 1 AND 140),
  CONSTRAINT calendar_tasks_notes CHECK (notes IS NULL OR length(notes) <= 1000),
  CONSTRAINT calendar_tasks_amount CHECK ("amountPaise" IS NULL OR "amountPaise" > 0),
  CONSTRAINT calendar_tasks_anchor CHECK ("anchorDay" IS NULL OR "anchorDay" BETWEEN 1 AND 31),
  CONSTRAINT calendar_tasks_done CHECK ((status = 'DONE') = ("completedAt" IS NOT NULL) AND ("completedAt" IS NULL) = ("completedBy" IS NULL)),
  CONSTRAINT calendar_tasks_one_party CHECK ("customerId" IS NULL OR "supplierId" IS NULL)
);
CREATE INDEX calendar_tasks_due ON calendar_tasks ("orgId", "dueDate");
CREATE INDEX calendar_tasks_series ON calendar_tasks ("orgId", "seriesId") WHERE "seriesId" IS NOT NULL;
-- One open occurrence per recurring series, so completing twice can never create two "next" tasks.
CREATE UNIQUE INDEX calendar_tasks_one_open ON calendar_tasks ("seriesId") WHERE status = 'OPEN' AND "seriesId" IS NOT NULL;
ALTER TABLE calendar_tasks ENABLE ROW LEVEL SECURITY; ALTER TABLE calendar_tasks FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_select ON calendar_tasks FOR SELECT USING ("orgId" = app_org_id());
CREATE POLICY tenant_insert ON calendar_tasks FOR INSERT WITH CHECK ("orgId" = app_org_id() AND app_can_write());
CREATE POLICY tenant_update ON calendar_tasks FOR UPDATE USING ("orgId" = app_org_id() AND app_can_write()) WITH CHECK ("orgId" = app_org_id() AND app_can_write());
GRANT SELECT, INSERT ON calendar_tasks TO acculedger_app;
GRANT UPDATE (title, notes, "dueDate", status, "completedAt", "completedBy", "updatedAt") ON calendar_tasks TO acculedger_app;
-- Tasks are cancelled, never deleted, so their history stays readable.
CREATE TRIGGER calendar_tasks_no_delete BEFORE DELETE ON calendar_tasks FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE TABLE calendar_task_events (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "orgId"     UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  "taskId"    UUID NOT NULL REFERENCES calendar_tasks(id) ON DELETE CASCADE,
  action      TEXT NOT NULL,
  "fromDate"  DATE,
  "toDate"    DATE,
  note        TEXT,
  "actorId"   UUID NOT NULL,
  at          TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT calendar_task_events_action CHECK (action IN ('CREATED', 'RESCHEDULED', 'COMPLETED', 'REOPENED', 'CANCELLED')),
  CONSTRAINT calendar_task_events_note CHECK (note IS NULL OR length(note) <= 500),
  CONSTRAINT calendar_task_events_move CHECK (action <> 'RESCHEDULED' OR ("fromDate" IS NOT NULL AND "toDate" IS NOT NULL AND "fromDate" <> "toDate"))
);
CREATE INDEX calendar_task_events_task ON calendar_task_events ("orgId", "taskId", at);
ALTER TABLE calendar_task_events ENABLE ROW LEVEL SECURITY; ALTER TABLE calendar_task_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_select ON calendar_task_events FOR SELECT USING ("orgId" = app_org_id());
CREATE POLICY tenant_insert ON calendar_task_events FOR INSERT WITH CHECK ("orgId" = app_org_id() AND app_can_write());
GRANT SELECT, INSERT ON calendar_task_events TO acculedger_app;
CREATE TRIGGER calendar_task_events_append_only BEFORE UPDATE OR DELETE ON calendar_task_events FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE TABLE compliance_deadlines (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "orgId"              UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  code                 TEXT NOT NULL,                     -- GSTR1, GSTR3B, CMP08, TDS, CUSTOM …
  label                TEXT NOT NULL,
  frequency            TEXT NOT NULL,
  "dayOfMonth"         SMALLINT NOT NULL,
  "monthsAfterPeriod"  SMALLINT NOT NULL DEFAULT 1,
  "yearMonth"          SMALLINT,                          -- YEARLY: the month it falls in
  "leadDays"           SMALLINT NOT NULL DEFAULT 3,       -- start highlighting this many days before
  active               BOOLEAN NOT NULL DEFAULT true,
  source               TEXT,                              -- where the person checked the date (portal notice, CA)
  "confirmedBy"        UUID NOT NULL,
  "confirmedAt"        TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updatedAt"          TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  UNIQUE ("orgId", code, label),
  CONSTRAINT compliance_deadlines_code CHECK (code ~ '^[A-Z0-9_-]{2,20}$'),
  CONSTRAINT compliance_deadlines_label CHECK (length(btrim(label)) BETWEEN 1 AND 80),
  CONSTRAINT compliance_deadlines_frequency CHECK (frequency IN ('MONTHLY', 'QUARTERLY', 'YEARLY')),
  CONSTRAINT compliance_deadlines_day CHECK ("dayOfMonth" BETWEEN 1 AND 31),
  CONSTRAINT compliance_deadlines_after CHECK ("monthsAfterPeriod" BETWEEN 0 AND 12),
  CONSTRAINT compliance_deadlines_year_month CHECK ((frequency = 'YEARLY') = ("yearMonth" IS NOT NULL) AND ("yearMonth" IS NULL OR "yearMonth" BETWEEN 1 AND 12)),
  CONSTRAINT compliance_deadlines_lead CHECK ("leadDays" BETWEEN 0 AND 30),
  CONSTRAINT compliance_deadlines_source CHECK (source IS NULL OR length(source) <= 200)
);
ALTER TABLE compliance_deadlines ENABLE ROW LEVEL SECURITY; ALTER TABLE compliance_deadlines FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_select ON compliance_deadlines FOR SELECT USING ("orgId" = app_org_id());
CREATE POLICY tenant_insert ON compliance_deadlines FOR INSERT WITH CHECK ("orgId" = app_org_id() AND app_can_write());
CREATE POLICY tenant_update ON compliance_deadlines FOR UPDATE USING ("orgId" = app_org_id() AND app_can_write()) WITH CHECK ("orgId" = app_org_id() AND app_can_write());
GRANT SELECT, INSERT ON compliance_deadlines TO acculedger_app;
GRANT UPDATE (label, frequency, "dayOfMonth", "monthsAfterPeriod", "yearMonth", "leadDays", active, source, "confirmedBy", "confirmedAt", "updatedAt") ON compliance_deadlines TO acculedger_app;
CREATE TRIGGER compliance_deadlines_no_delete BEFORE DELETE ON compliance_deadlines FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
