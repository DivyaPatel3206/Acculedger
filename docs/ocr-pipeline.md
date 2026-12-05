# Day 3: OCR invoice engine, review and transaction creation

Flow: `file → recognized text → field candidates → validation → human review → confirmed invoice + transaction`.
Text recognition (`src/server/ocr`) and field extraction (`src/server/extraction`) are separate modules and separate tables.

## Pipeline states (`ocr_jobs.stage`, shown on /ocr-upload)
`UPLOAD → FILE_PROCESSING → OCR → TEXT_EXTRACTION → FIELD_EXTRACTION → VALIDATION → HUMAN_REVIEW → CONFIRMED`.
`ocr_jobs.status`: QUEUED, PROCESSING, **COMPLETED** (= reached review, *not* confirmed), FAILED, TIMED_OUT, UNREADABLE.
Only `confirmInvoice()` moves a result to CONFIRMED, after a human acts and the server re-validates.
Jobs are claimed atomically (`UPDATE … WHERE status IN (…)`), so a double click or two workers cannot process one job twice; max 3 attempts; 120 s timeout; stale PROCESSING jobs past their deadline can be re-claimed.

## OCR provider and limits (actual, not aspirational)
- **Text engine:** Tesseract via `tesseract.js@7` (WASM, LSTM `eng` best_int model from `@tesseract.js-data/eng`), in-process, no data leaves the server. Behind the `OcrProvider` interface (`src/server/ocr/types.ts`); swap by implementing `recognize(image) → {text, confidence, regions}`.
- **TrOCR is not used.** It recognizes single text lines and would need a separate layout/detection stage; it would plug in as another `OcrProvider`.
- **PDFs:** `pdfjs-dist` with eval disabled; a page with an embedded text layer uses that text directly (`pdf-text-layer`), scanned pages are rendered (≤1800 px wide) and OCR'd. Limits: 10 pages, 15 MB, 40 MP images, no password-protected PDFs.
- **Known limits:** English/printed Latin text only; weak on handwriting, rotated or skewed camera photos (no deskew/EXIF rotation), low-resolution scans, stamps over text; HEIC is rejected (convert to JPG). Engine confidence is Tesseract's word score, not a calibrated probability. Verified here on a rendered image and a scanned (image-only) PDF; no real-world invoice corpus was evaluated, so field accuracy on messy invoices is unmeasured.
- **Field extraction:** deterministic rules (`rules-v1`): label/format matching, GSTIN positional split around a "Bill to" label, a heuristic line-item parser (needs a header row and qty/rate/amount columns). Confidence per field is a heuristic (label + format match, lower for positional guesses). No AI model is called. Multi-line item descriptions, multi-column layouts and mixed-rate invoices will often need manual correction. Bank details are deliberately not extracted.

## Data model additions (migration `0003_ocr_transactions`)
`ocr_pages` (recognized text + word boxes, immutable), `ocr_results.fields` (OCR candidates, immutable by trigger), `ocr_results.reviewed` (current human version), `document_field_reviews` (now append-only history, one row per edit), `documents (orgId, sha256)` unique (duplicate uploads), invoice party/GST-split columns, `transactions.txnNumber/relationship/dueDate/paymentTerms`, `transactions (invoiceId, type)` unique (idempotency), `invoices` uniqueness now `(orgId, kind, sellerGstin, number)` so two suppliers may reuse a number. `txn_counters` is reachable only through `next_txn_number()` (SECURITY DEFINER).
Money is integer paise. `invoices.subtotalPaise = taxable value + other charges`; `total = subtotal + CGST + SGST + IGST` (DB CHECK). Per-line tax uses the printed rate, else the invoice tax allocated pro-rata (derived value, not read from the document).

## Validation (`validateInvoice`, pure and re-run on the server at confirm)
Errors block confirmation: missing seller/buyer/number/date/total/items, invalid GSTIN format, same seller and buyer, bad/future/inverted dates, line mismatch (qty × rate − discount, ±₹1), items vs taxable value, taxable + other + taxes ≠ total (exact), IGST together with CGST/SGST, invalid HSN format, duplicate invoice in this organization, **document does not name my business** (my GSTIN on my side).
Warnings need an explicit acknowledgement: GSTIN checksum, missing seller GSTIN, **HSN/SAC unresolved (never auto-assigned)**, CGST≠SGST, tax type vs seller/buyer state, non-standard effective rate, no GST found, possible duplicate. Nothing asserts that a GSTIN exists or an HSN/rate is correct.

## Transaction engine
`confirmInvoice` runs in **one DB transaction** under a row lock on the OCR result: re-validate → insert invoice + items → `next_txn_number(year)` → insert transaction + SELLER/BUYER parties → mark result CONFIRMED → audit rows. Any failure rolls everything back, including the counter (no gaps from failures). A second confirm returns the first transaction (`idempotent: true`).
IDs are `TXN-YYYY-########`, globally unique. Status starts `PENDING` (payments come later). One model covers `INDUSTRY_TO_SUPPLIER`, `SUPPLIER_TO_RETAILER`, `RETAILER_TO_CUSTOMER`, `RETAILER_TO_RETAILER`; derived from (my org type, sale/purchase, other party's type) in `relationship.ts`, anything else is rejected. A purchase needs `purchases:write`, so only Retailers (Owner/Accountant) can confirm purchases; Staff can confirm sales.

## Security
Authorization: upload/review/confirm require `documents:write` (+ `sales:write`/`purchases:write` to confirm); reading requires `documents:read`; Customers and Admins have neither; Auditors are read-only, need the `documents` scope, and see files only for confirmed invoices inside their period. Every query runs under RLS (`ocr_pages` added to the policy set). Files: private S3 (SSE-S3, presigned GET, 5 min) when `S3_BUCKET` is set; otherwise a **development-only local adapter** (`.local-storage/`, HMAC-signed expiring URLs, refused when `NODE_ENV=production`). Uploads are content-sniffed (JPG/PNG/PDF) and size-limited; storage keys never contain the filename. Audit events: `document.uploaded`, `ocr.review_saved` (field names only), `invoice.confirmed_from_ocr`, `transaction.created`, `audit.document_viewed`. OCR text and field values are not logged.

## Not done / unresolved
- Jobs run in-process via `after()` (no external queue); a server restart mid-job leaves it PROCESSING until its deadline passes, then Retry works. Use a real queue (SQS/pg-boss) before scale.
- S3 adapter is written against the AWS SDK but was **not exercised** against a real bucket here. S3 object cleanup for failed DB inserts is not implemented (orphan possible).
- `txn_counters` is global: gaps/rate of IDs reveal platform-wide volume. Switch to random suffixes if that matters.
- No Playwright test of the upload/review screens (build, typecheck and lint pass; the UI was not exercised in a browser). No antivirus scan on uploads. No reject-upload action yet (`REJECTED` state unused). Customer directory entries are linked but never auto-created.

## Reviewer instructions (Day 8)

1. Go to `/ocr-upload` and upload a JPG, PNG or PDF invoice (max 15 MB; the type is checked from the file contents,
   not its name; 60 uploads per user per hour). An identical file is recognised as a duplicate, not uploaded twice.
2. Wait for the job to reach **review**. OCR finishing does **not** confirm anything.
3. Open the document: the original is on the left (short-lived signed link), extracted fields on the right with
   their confidence. Correct any field; every edit is recorded with who/when, and the OCR output itself is never
   overwritten. If someone else saved in the meantime you will be asked to reload (version check).
4. Choose sales or purchase and the counterparty type (this decides Industry→Supplier, Supplier→Retailer,
   Retailer→Customer or Retailer→Retailer). The document must name your business.
5. Fix blocking errors (missing fields, totals that do not add up); acknowledge warnings deliberately.
6. Confirm: one transaction `TXN-YYYY-########` is created and linked to the invoice; confirming twice does not
   create a second one. Staff may confirm sales but not purchases.


## On-device reading (Dec 2026, free hosting)

Bills uploaded in the app are first read in the browser (`src/lib/ocr/device-ocr.ts`: tesseract.js for photos and
scanned pages, pdf.js for PDFs with a text layer) and uploaded with a `devicePages` field. The server validates it
(`src/lib/ocr/device-pages.ts`: at most 10 pages, 60,000 characters a page, known engines only) and skips server OCR;
field extraction, validation, duplicate checks and review are unchanged. Readings are recorded with engine
`device:…`, and auto-confirm never confirms them. When the device cannot read a bill, the server reads it according to
`OCR_SERVER_MODE` (`full`, `images`, `off`). Setup: `docs/free-hosting.md`.
