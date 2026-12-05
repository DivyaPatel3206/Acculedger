# Day 5: HSN/SAC assistance and GSTIN verification

## HSN/SAC master

- Source it from an official publication (for example the HSN/SAC master spreadsheet on the GST portal / CBIC). Convert
  to UTF-8 CSV with `code, description[, kind, effective_from, effective_to, gst_rate]` (aliases such as "HSN Code"
  are recognised). The HSN directory does not carry GST rates; rates are optional metadata and are never applied to a
  product automatically.
- Import with the owner connection: `pnpm hsn:import --file master.csv --source "<publisher>" --ref "<URL/notification>"
  --version 2026-04 --effective-from 2026-04-01 [--retire-missing]`. Rows are validated first (bad rows are reported by
  line and block the import unless `--allow-errors`). The same file cannot be imported twice (sha256).
- `hsn_apply_import()` adds new codes, updates changed descriptions/kinds/rates and re-activates codes, writing every
  change to `hsn_code_changes`. With `--retire-missing`, codes absent from a full file are **retired** (with an end
  date), never deleted, so products and past invoices still resolve. Products whose code was retired are flagged on the
  Products page.
- `prisma/seed/hsn-sample.csv` (8 codes) exists only for development (`pnpm hsn:import-sample`, marked `isSample`).
  The UI shows a warning whenever the loaded master is a sample.

## Suggestions

1. Description check: too short or only generic words/units ("misc items 5 nos") → no search, ask for detail.
2. Retrieval (`hsn_search`): PostgreSQL full-text (english) + per-word trigram similarity (tolerates typos) + code
   prefix for numeric input; ACTIVE codes only; ≤ 25 rows; score = 2 × text rank + word similarity + code match.
3. Optional ranking by the configured local/open-source generation model (`FEATURE_HSN_AI_RANKING=true` plus the
   `RAG_*` settings, see `docs/rag-assistant.md`; changed on Day 6, no vendor SDK): only the description and the
   retrieved candidates are sent; the prompt asks for a JSON object restricted to candidate codes or NONE,
   and the reply is validated again — a code outside the list is rejected (`OUT_OF_CANDIDATES`) and the suggestion falls
   back to retrieval. Timeouts and API errors fall back the same way and are recorded on the suggestion.
4. Uncertainty is explicit: weak match, close alternatives, chapter-level only, low model confidence, no candidates,
   no master. Confidence is a heuristic (retrieval capped at 0.8), not a probability.
5. Every suggestion stores its evidence (query, candidates with scores, model, prompt version, rationale, errors);
   the database rejects a suggested code that is not among the stored candidates and makes the evidence immutable.
6. **A person confirms.** On the Products page and next to each line in the OCR review screen the user picks a
   candidate or searches for another active code. The decision (ACCEPTED or CORRECTED, who, when) is stored; only
   then is `products.hsnCodeId` set. The GST rate is not changed by this step.

## GSTIN verification

- Local check (`policy.ts`): format, state code and mod-36 checksum. Shown as "Format and checksum only (not verified)".
- Provider boundary (`gstin/providers.ts`): `GSTIN_PROVIDER=mock` (development only, stored with `isMock = true`,
  labelled "MOCK result … not an official verification") or `http` (a template for a licensed GSP / third-party API;
  map its contract in `mapHttpResponse`). No real provider is bundled. The government portal is never scraped.
- Every check is stored (append-only) with provider, mock flag, outcome, provider reference, registration status,
  legal name, check time and expiry. DB CHECKs: a mock or local result can never be `PROVIDER_VERIFIED`; an official
  result needs a provider reference.
- Cache: ACTIVE 30 days, cancelled/suspended/inactive 7 days, not found 1 day, mock 1 day, errors never cached.
  "Re-check now" bypasses the cache. At most 30 provider calls per organization per hour.
- Only the organization's **own** profile is updated from a result (PROVIDER_VERIFIED needs ACTIVE and a matching legal
  name after removing punctuation/suffixes; mock → MOCK_CHECKED). The business directory follows, so
  `SYNC_REQUIRE_PROVIDER_VERIFIED_BUYER` (Day 4) becomes usable once a real provider is configured.

## Tests

SQL: import/update/retire/history, search (full text, typo, code prefix, retired excluded), suggestion constraints,
GSTIN CHECKs and immutability. Unit: description quality, retrieval decision, model validation (out-of-list rejection,
NONE, clamping, fallback), request shape, CSV parsing, GSTIN local checks, expiry and labels.

## Day 9: the full HSN/SAC directory and type-ahead search

**Getting the whole directory.** On the GST portal: Services → User Services → Search HSN Code → "Download HSN
Directory in Excel Format". Import the file as it is (no conversion):

```
pnpm hsn:import --file HSN_SAC.xlsx --source "GST portal HSN directory" --ref "https://services.gst.gov.in" --version 2026-12 --retire-missing
```

`src/lib/xlsx-lite.ts` reads the .xlsx directly (no extra package); `parseHsnSheets` finds the code and description
columns on both the goods (HSN) and services (SAC) sheets, and puts back the leading zero Excel drops from chapters
01–09 (HSN codes always have an even number of digits). The repository does not ship the directory: download the
current one from the portal so the codes are official and up to date. Re-importing a newer file adds new codes and,
with `--retire-missing`, retires removed ones (never deletes).

**Type-ahead with binary search** (`src/server/hsn/typeahead.ts`). The server keeps two sorted arrays in memory:
every code, and every (word, code) pair from the descriptions. Typing digits ("5402") finds the block of codes that
start with them with two binary searches (first position ≥ "5402", first position past "5402…"); because the HSN tree
is written into the digits (2 chapter, 4 heading, 6 sub-heading, 8 tariff item) that block is the whole sub-tree.
Typing words ("cotton yarn") does the same on the word array for each word (prefixes work: "cott ya") and keeps codes
that contain all of them. Each result shows its chapter and heading, found by exact binary search, because many 8-digit
lines just say "Other". A few everyday names are expanded to the directory's wording (mobile → cellular telephone,
laptop → data processing machine…); this widens the search only. The index is rebuilt when the master changes
(checked at most once a minute). Measured offline on ~19,000 synthetic codes: build ≈ 130 ms, ≈ 1.5 ms per search.
Where: Products → "Find a code" (results as you type, arrow keys and Enter), and the "Suggest HSN/SAC" search box.
API: `GET /api/hsn/typeahead?q=` (products:read). A person still confirms a product's code.

**Everyday names** (`src/server/hsn/common-names.ts`). About 160 everyday product and service names (shoes, chappal,
mobile, atta, ghee, cement, courier, rent…) map to their 4-digit HSN/SAC headings, so typing "shoes" shows 6403
(leather uppers), 6404 (textile uppers), 6402 (rubber/plastic)… straight away, even before the directory is imported.
When the directory is imported, its own wording and 8-digit items under the heading are used. 4 digits are what an
invoice needs if last year's turnover was up to ₹5 crore (6 above that; Notification 78/2020-Central Tax). The list is
a starting point: classification can depend on material and use. While typing a line description on the bill review
screen, the matching codes appear under it; one tap fills the HSN field. The "Suggest HSN/SAC" button also puts the
everyday-name heading first when the directory contains it.

