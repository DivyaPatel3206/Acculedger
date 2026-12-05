-- Day 9: rule-based acceptance of invoices that trusted suppliers share through AccuLedger (off by default).
ALTER TABLE automation_settings
  ADD COLUMN "autoAcceptShared"     BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "autoAcceptMaxPaise"   BIGINT NOT NULL DEFAULT 5000000,   -- ₹50,000
  ADD COLUMN "autoAcceptMinHistory" INTEGER NOT NULL DEFAULT 3,        -- earlier accepted invoices from the same supplier
  ADD COLUMN "autoAcceptUserId"     UUID REFERENCES users(id) ON DELETE SET NULL, -- whose acceptance permission the rule uses
  ADD CONSTRAINT automation_accept_cap CHECK ("autoAcceptMaxPaise" >= 0 AND "autoAcceptMaxPaise" <= 100000000000),
  ADD CONSTRAINT automation_accept_history CHECK ("autoAcceptMinHistory" BETWEEN 1 AND 100),
  ADD CONSTRAINT automation_accept_ready CHECK (NOT "autoAcceptShared" OR "autoAcceptUserId" IS NOT NULL);
