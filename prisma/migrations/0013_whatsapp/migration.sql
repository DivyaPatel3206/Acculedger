-- Day 9: WhatsApp payment reminders (opt-in), behind an adapter. Off by default; no live provider is tested here.

-- The seller records that the customer agreed to WhatsApp messages (WhatsApp Business policy requires opt-in).
ALTER TABLE customers
  ADD COLUMN "whatsappOptInAt"     TIMESTAMPTZ(6),
  ADD COLUMN "whatsappOptInSource" TEXT,
  ADD COLUMN "whatsappOptInBy"     UUID,
  ADD CONSTRAINT customers_whatsapp_optin CHECK ("whatsappOptInAt" IS NULL OR ("whatsappOptInSource" IS NOT NULL AND "whatsappOptInBy" IS NOT NULL));

ALTER TABLE reminder_settings ADD COLUMN "whatsappEnabled" BOOLEAN NOT NULL DEFAULT false;

-- One row per WhatsApp send attempt. The phone number is NOT stored here: only its last four digits.
CREATE TABLE whatsapp_messages (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "orgId"             UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  "reminderId"        UUID NOT NULL REFERENCES payment_reminders(id) ON DELETE CASCADE,
  "customerId"        UUID NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  "toLast4"           TEXT NOT NULL CHECK ("toLast4" ~ '^[0-9]{4}$'),
  template            TEXT NOT NULL,
  provider            TEXT NOT NULL,
  status              TEXT NOT NULL CHECK (status IN ('SENT', 'FAILED', 'SKIPPED')),
  "providerMessageId" TEXT,
  error               TEXT,
  "createdAt"         TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  UNIQUE ("reminderId", "customerId")
);
ALTER TABLE whatsapp_messages ENABLE ROW LEVEL SECURITY; ALTER TABLE whatsapp_messages FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_select ON whatsapp_messages FOR SELECT USING ("orgId" = app_org_id());
CREATE POLICY tenant_insert ON whatsapp_messages FOR INSERT WITH CHECK ("orgId" = app_org_id() AND app_can_write());
GRANT SELECT, INSERT ON whatsapp_messages TO acculedger_app;
