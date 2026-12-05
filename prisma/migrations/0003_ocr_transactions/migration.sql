-- Day 3: OCR pipeline, review history, transaction engine.
ALTER TYPE "OcrJobStatus" ADD VALUE IF NOT EXISTS 'TIMED_OUT';
ALTER TYPE "OcrJobStatus" ADD VALUE IF NOT EXISTS 'UNREADABLE';
CREATE TYPE "PipelineStage" AS ENUM ('UPLOAD','FILE_PROCESSING','OCR','TEXT_EXTRACTION','FIELD_EXTRACTION','VALIDATION','HUMAN_REVIEW','CONFIRMED');
CREATE TYPE "ResultState" AS ENUM ('EXTRACTED','IN_REVIEW','CONFIRMED','REJECTED');
CREATE TYPE "TxnRelationship" AS ENUM ('INDUSTRY_TO_SUPPLIER','SUPPLIER_TO_RETAILER','RETAILER_TO_CUSTOMER','RETAILER_TO_RETAILER');

-- invoices: seller/buyer snapshot, GST split; uniqueness now includes the seller GSTIN so two suppliers may reuse a number.
ALTER TABLE invoices
  ADD COLUMN "sellerName" TEXT, ADD COLUMN "sellerGstin" TEXT NOT NULL DEFAULT '',
  ADD COLUMN "buyerName" TEXT, ADD COLUMN "buyerGstin" TEXT,
  ADD COLUMN "poReference" TEXT, ADD COLUMN "paymentTerms" TEXT,
  ADD COLUMN "source" TEXT NOT NULL DEFAULT 'MANUAL',
  ADD COLUMN "cgstPaise" BIGINT NOT NULL DEFAULT 0, ADD COLUMN "sgstPaise" BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN "igstPaise" BIGINT NOT NULL DEFAULT 0, ADD COLUMN "otherChargesPaise" BIGINT NOT NULL DEFAULT 0;
DROP INDEX "invoices_orgId_kind_number_key";
CREATE UNIQUE INDEX "invoices_orgId_kind_sellerGstin_number_key" ON invoices ("orgId","kind","sellerGstin","number");
ALTER TABLE invoices ADD CONSTRAINT invoices_gst_split_valid CHECK ("cgstPaise" >= 0 AND "sgstPaise" >= 0 AND "igstPaise" >= 0 AND "otherChargesPaise" >= 0 AND ("cgstPaise" + "sgstPaise" + "igstPaise" = 0 OR "taxPaise" = "cgstPaise" + "sgstPaise" + "igstPaise"));

ALTER TABLE invoice_items ADD COLUMN "unit" TEXT, ADD COLUMN "discountPaise" BIGINT NOT NULL DEFAULT 0;

ALTER TABLE transactions
  ADD COLUMN "txnNumber" TEXT, ADD COLUMN "relationship" "TxnRelationship",
  ADD COLUMN "dueDate" DATE, ADD COLUMN "paymentTerms" TEXT;
CREATE UNIQUE INDEX "transactions_txnNumber_key" ON transactions ("txnNumber");
CREATE UNIQUE INDEX "transactions_invoiceId_type_key" ON transactions ("invoiceId","type");
ALTER TABLE transaction_parties ADD COLUMN "gstinSnapshot" TEXT;

ALTER TABLE documents ADD COLUMN "adapter" TEXT NOT NULL DEFAULT 'local', ADD COLUMN "pageCount" INTEGER;
CREATE UNIQUE INDEX "documents_orgId_sha256_key" ON documents ("orgId","sha256");

ALTER TABLE ocr_jobs
  ADD COLUMN "stage" "PipelineStage" NOT NULL DEFAULT 'UPLOAD', ADD COLUMN "errorCode" TEXT,
  ADD COLUMN "deadlineAt" TIMESTAMPTZ(6);

ALTER TABLE ocr_results
  ADD COLUMN "extractor" TEXT NOT NULL DEFAULT 'rules-v1', ADD COLUMN "validation" JSONB, ADD COLUMN "reviewed" JSONB,
  ADD COLUMN "state" "ResultState" NOT NULL DEFAULT 'EXTRACTED', ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "invoiceId" UUID, ADD COLUMN "confirmedAt" TIMESTAMPTZ(6), ADD COLUMN "confirmedBy" UUID;
CREATE UNIQUE INDEX "ocr_results_invoiceId_key" ON ocr_results ("invoiceId");

-- Review history: one row per edit (was one row per field).
DROP INDEX "document_field_reviews_ocrResultId_fieldName_key";
ALTER TABLE document_field_reviews ADD COLUMN "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now();
CREATE INDEX "document_field_reviews_ocrResultId_fieldName_createdAt_idx" ON document_field_reviews ("ocrResultId","fieldName","createdAt");

CREATE TABLE ocr_pages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "orgId" UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  "jobId" UUID NOT NULL REFERENCES ocr_jobs(id) ON DELETE CASCADE,
  "pageNo" INTEGER NOT NULL, engine TEXT NOT NULL, text TEXT NOT NULL,
  confidence DECIMAL(5,4), readable BOOLEAN NOT NULL DEFAULT true, regions JSONB NOT NULL,
  width INTEGER, height INTEGER, "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT now());
CREATE UNIQUE INDEX "ocr_pages_jobId_pageNo_key" ON ocr_pages ("jobId","pageNo");
CREATE INDEX "ocr_pages_orgId_idx" ON ocr_pages ("orgId");

CREATE TABLE txn_counters (year INTEGER PRIMARY KEY, last BIGINT NOT NULL);

-- RLS for the new tenant table (same policies as every other org-owned table).
ALTER TABLE ocr_pages ENABLE ROW LEVEL SECURITY; ALTER TABLE ocr_pages FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_select ON ocr_pages FOR SELECT USING ("orgId" = app_org_id());
CREATE POLICY tenant_insert ON ocr_pages FOR INSERT WITH CHECK ("orgId" = app_org_id() AND app_can_write());
CREATE POLICY tenant_update ON ocr_pages FOR UPDATE USING ("orgId" = app_org_id() AND app_can_write()) WITH CHECK ("orgId" = app_org_id() AND app_can_write());
CREATE POLICY tenant_delete ON ocr_pages FOR DELETE USING ("orgId" = app_org_id() AND app_can_write());

-- Source evidence is immutable: recognized text, and the OCR candidates in ocr_results.fields.
CREATE FUNCTION forbid_ocr_page_edit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.text IS DISTINCT FROM OLD.text OR NEW.regions IS DISTINCT FROM OLD.regions THEN
    RAISE EXCEPTION 'ocr_pages text is immutable' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE FUNCTION forbid_ocr_fields_edit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.fields IS DISTINCT FROM OLD.fields THEN
    RAISE EXCEPTION 'ocr_results.fields is immutable; corrections go to "reviewed"' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ocr_pages_immutable BEFORE UPDATE ON ocr_pages FOR EACH ROW EXECUTE FUNCTION forbid_ocr_page_edit();
CREATE TRIGGER ocr_results_fields_immutable BEFORE UPDATE ON ocr_results FOR EACH ROW EXECUTE FUNCTION forbid_ocr_fields_edit();
-- Review history is append-only.
CREATE TRIGGER field_reviews_append_only BEFORE UPDATE OR DELETE ON document_field_reviews FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION forbid_mutation();

-- Transaction numbers: counter table is unreachable by the app role except through this function.
CREATE FUNCTION next_txn_number(y INTEGER) RETURNS TEXT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE n BIGINT;
BEGIN
  INSERT INTO txn_counters AS c (year, last) VALUES (y, 1) ON CONFLICT (year) DO UPDATE SET last = c.last + 1 RETURNING c.last INTO n;
  RETURN 'TXN-' || y || '-' || lpad(n::text, 8, '0');
END $$;
REVOKE ALL ON FUNCTION next_txn_number(INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION next_txn_number(INTEGER) TO acculedger_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ocr_pages TO acculedger_app;
REVOKE ALL ON txn_counters FROM acculedger_app;
