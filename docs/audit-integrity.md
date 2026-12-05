# Day 7 — Audit intelligence, auditor dashboard, transaction graph, passport, integrity, simulations

## A. Rule-based Audit Intelligence (`src/server/audit/rules.ts`)

Pure, deterministic, versioned rules run **before** any AI. Each finding carries rule ID + version, detection type,
severity, the facts used (found vs expected), missing evidence, affected records (with links) and a stable
fingerprint (one alert per condition; duplicate groups yield one alert). Alerts store detection time, last-seen
time, status, assignee and resolution. Wording never asserts fraud; statistical findings say they are not evidence.

| Rule | Type | Default | Checks |
|---|---|---|---|
| `DUP.INVOICE_NUMBER` | deterministic | HIGH (CRITICAL if both copies paid at the same amount) | same counterparty + normalised number among live invoices |
| `DUP.CONTENT` | deterministic | HIGH | same counterparty, date, total and lines under a different number (SHA-256 content fingerprint). Identical file uploads are already blocked at upload (Day 3, unique SHA-256 per org) |
| `DUP.REPEATED_AMOUNT` | statistical | MEDIUM | same total to/from the same counterparty within `windowDays` (7), ≥ `minTotalRupees` |
| `GST.ARITHMETIC` | deterministic | HIGH | tax vs CGST+SGST+IGST, line tax vs header, line taxable + charges vs subtotal, subtotal + tax vs total |
| `GST.RATE` | deterministic | MEDIUM | line tax = taxable × rate (± tolerance); rate is a GST slab |
| `GST.SUPPLY_TYPE` | deterministic | MEDIUM | intra-state ⇒ CGST = SGST, no IGST; inter-state ⇒ IGST |
| `LINE.MATH` | deterministic | MEDIUM | quantity × price − discount = taxable (± `tolerancePaise`); line total = taxable + tax |
| `GSTIN.INVALID` | deterministic | MEDIUM (HIGH if a taxed purchase has none) | missing/invalid format/checksum (format only — not a registry check) |
| `IDENTITY.MISMATCH` | deterministic | HIGH | our GSTIN on the invoice ≠ our registration; counterparty GSTIN ≠ party on file |
| `PAYMENT.BALANCE` | deterministic | HIGH | paid amount vs settled non-reversed payments; status vs balance; payments on draft/void |
| `STAT.LARGE_VALUE` | statistical | MEDIUM (HIGH > 10× median) | robust z (median/MAD) ≥ 6 and ≥ 3× median over ≥ 10 earlier invoices; or ≥ 5× counterparty median over ≥ 5 |
| `STAT.TIMING` | statistical | LOW (MEDIUM if future-dated) | future date; recorded > 180 days after issue; same-day burst to one party vs history (≥ 60 days of history) |
| `DISPUTE.MISMATCH` | deterministic | MEDIUM (HIGH if changed after sharing) | invoice total ≠ shared snapshot; paid while disputed; dispute open ≥ 14 days; payments awaiting reconciliation |

Configuration: `audit_rule_settings` per org (enable/disable, severity override, numeric thresholds), managed by
owners (`risk:manage`) on the Audit intelligence page. The scan (`runScan`) is bounded: ≤ 3,000 invoices from the
last 400 days plus all open invoices. Findings that disappear are marked "no longer detected" — never auto-closed.

## B. AI Auditor (`ai-auditor.ts`, `ai-auditor.service.ts`)

Runs only on an existing alert. Input: the alert, rule facts, missing evidence, relevant transaction fields
(identifiers masked) and comparison data (count/median of similar invoices). Output (JSON, validated): summary,
benign explanations, missing evidence, investigation steps. Rejected if it accuses anyone of fraud, claims an
action, or contains money-like numbers not present in the input. Stored in `ai_alert_explanations` (append-only)
with provider, model, prompt version (`ai-auditor-v1`) and input hash; an `AI_EXPLANATION` event is added. The AI
path has no code that updates alerts or records, and the database lets it insert explanations only.

**Model provider note.** The Day 7 brief says "Use Claude", while Day 6 required no Anthropic API anywhere.
This build uses the existing provider-independent layer (`src/server/llm`, `RAG_PROVIDER` / `RAG_GENERATION_MODEL`:
Ollama or an OpenAI-compatible server). Adding an Anthropic adapter there would be a small, isolated change if you
decide that Claude should be allowed for this one feature.

## C. Auditor dashboard and investigation

- `/auditor` — auditor-only (persona AUDITOR with an ACTIVE engagement that includes `risk`). Severity counts
  (Critical, High, Medium, Normal/Info), filters (severity, status, alert type, detection, detection period),
  table, CSV export. Business members use `/audit-intelligence` (same data, plus scan/rules/integrity).
- `/audit-intelligence/alerts/[id]` answers: why flagged; which facts/rule; which invoice/transaction (links to
  the Transaction Passport and documents); missing evidence; who investigated and the resolution (event timeline).
- Investigation: comments, investigating/acknowledged, resolve or dismiss with a resolution code and a note
  (DB CHECK requires who/when/code/note). Reopen is allowed and logged.
- Scope and privacy in the backend: `can()` lets auditors `risk:write` only with the `risk` scope; the database
  policy `app_is_engaged_auditor('risk')` grants auditors inserts on the investigation trail and **workflow-field**
  updates on alerts (a trigger rejects severity/evidence/identity changes). Auditors only see alerts whose invoice
  lies inside the engagement period and their sales/purchases scopes. Alerts cannot be deleted.
- `/api/audit/report` — CSV of alerts in scope with facts and resolutions; each export is audited.

## D. Transaction graph (`graph.ts`, `graph.service.ts`, `/audit-intelligence/graph`)

Ego graph: the viewer's organization in the centre, direct counterparties around it; edges = the viewer's own live
invoices (seller → buyer), aggregated per counterparty and direction with count, value, GST, last date, buyer
confirmation state (confirmed/pending/disputed/own record), payment status and open-alert severity. Flagged edges
are thicker, dashed and marked ⚠ (not colour alone). Click a node or edge (or use the list view) for details and
links to passports. Counterparty labels come from the viewer's own records, so no other organization's suppliers or
customers are revealed. Bounds: 1,500 invoices, 40 counterparties, 25 transactions per edge; truncation is shown.
No graph library could be installed here (offline), so it is a small SVG radial layout; the data shape is ready for
Cytoscape.js or similar.

## E. Append-only audit trail

`audit_logs` was already append-only (trigger + revoked UPDATE/DELETE). Day 7 adds lifecycle triggers so these are
logged even if a code path forgets: payment created/status changed/reversed, cheque status, OCR job status,
membership added/role changed/removed, audit engagement created/changed, risk alert created/status changed,
funding/listing status; plus invoice integrity snapshots (every committed change to covered invoice fields, with a
minimised diff: amounts/dates/status values, identities only marked "changed"). Existing app-level events (OCR
review, invoice confirmation, buyer acceptance/dispute, payment recording, HSN/GSTIN) remain. Payloads hold ids,
statuses, amounts and roles — no passwords, secrets, bank data, PAN or contact details (the app also redacts).
Payload size is capped at 16 KB per field.

## F. Transaction Passport and integrity proof

`/passport/[id]`: transaction ID, seller/buyer, invoice and items, GST summary and total, due date and payment
status, OCR/review state, GSTIN verification (mock results labelled), HSN review per line, buyer confirmation and
dispute history, risk-check results, audit trail (with each entry's hash and previous hash) and integrity status.
Each section appears only if the viewer has the matching permission.

**Hash chain** (migration 0007): per organization, every audit row gets `seq`, `prevHash`, and
`hash = sha256(canonical)` where `canonical` is the PostgreSQL jsonb text of
`["acculedger-audit-v1", seq, prevHash, id, orgId, actorUserId, actorPersona, action, entityType, entityId, before, after, createdAt(UTC µs)]`.
A BEFORE INSERT trigger (SECURITY DEFINER, row-locked chain head) assigns these; client values are ignored.
`audit_chain_verify()` checks contiguity, links, recomputed hashes and the stored head (detects edits, deletions and
truncated tails). `/api/integrity/export` returns a JSON proof bundle; `verifyChain()` checks it offline (the unit
test verifies rows hashed by PostgreSQL).

**Invoice fingerprint** (`invoice-v1`): canonical JSON of id, org, kind, number, status, seller/buyer GSTIN and
name, dates, place of supply, supply type, subtotal, CGST/SGST/IGST, other charges, tax, total, paid, credited and
all lines. A deferred trigger records a new snapshot event when the hash changes; prior events are never altered.
`invoice_integrity_status()` compares the current record with the last snapshot — a mismatch means a change
bypassed the tracked path (e.g. a direct database edit).

**Merkle batches** (`sha256-merkle-v1`): `createIntegrityBatch` seals the next range of chain entries (after
verifying it), stores the root and the previous batch's root (append-only table). Passports show inclusion proofs.

**External anchoring: not implemented.** No OpenTimestamps submission and no blockchain anchoring exist;
`anchorStatus` is always `NOT_ANCHORED` and the UI says so. `FEATURE_EXTERNAL_INTEGRITY_ANCHORING` currently only
changes a label. If added later, only Merkle roots (hashes) would be submitted — never invoice contents, customer
identifiers, bank data or documents.

## G. Supplier ratings, funding and investment — simulated

- Ratings (`supplier-rating-v1`): weighted factors (dispute rate 30, credit notes 20, our on-time settlement 10,
  GSTIN format 15, open high/critical alerts 15, relationship length 10) → 0–100 → 1–5 stars; inputs, method, data
  source, period and timestamp stored; append-only history; fewer than 3 invoices = "not enough data".
- Funding requests: draft → submitted → simulated approve/reject by the owner with a note (requester cannot approve
  their own request). Approval posts a balanced simulated journal. Requires `FEATURE_FUNDING_ENABLED=true`.
- Listings: draft → mock KYB (labelled MOCK, format checks only) → publish (DB requires a ≥ 80-char risk disclosure
  and MOCK_PASSED) → close. Validation rejects promised returns/guarantees. Other businesses can register interest
  or a simulated commitment via `sim_commit` (idempotent per key, risk acknowledgement required, not on own
  listing), which posts a balanced simulated journal. Progress = sum of simulated commitments. Requires
  `FEATURE_INVESTMENT_ENABLED=true`.
- Simulated ledger: `sim_journals` + `simulated_ledger_entries` (one-sided rows, deferred balance trigger,
  append-only, unique idempotency key).
- Access: `funding`, `investments` resources (owner all; accountant funding rw / investments read; staff none);
  all decisions are audited.

**Real funding, escrow, lending, equity/crowdfunding, KYC/KYB and disbursement require appropriate legal/regulatory
and provider review before activation.** Nothing here routes money, connects payouts, offers securities, promises
returns or implies regulatory approval.

## How to verify integrity proofs (Day 8)

**In the app (authoritative).** Audit intelligence → *Verify audit chain* runs `audit_chain_verify()` in PostgreSQL:
it recomputes every entry's SHA-256 from the stored row, checks each `prevHash` link and `seq` continuity, and compares
the last entry with the stored chain head. It also recomputes every sealed Merkle batch root. The result (and the
first bad entry, if any) is shown and the verification itself is logged.

**For one transaction.** `/passport/<invoice id>` → *Integrity verification*: the current invoice hash vs the last
recorded snapshot (a mismatch means the record changed outside the tracked path), the chain status, and Merkle
inclusion proofs for its snapshot events once a batch is sealed.

**Offline.** *Download proof bundle* (`/api/integrity/export?from=<seq>`, ≤ 5,000 entries per file). For each entry:
`sha256(canonical) == hash`, `JSON.parse(canonical)[1] == seq`, `JSON.parse(canonical)[2] == prevHash`, and `prevHash`
equals the previous entry's `hash` (the first entry of the chain has 64 zeros). Example with Node:

```js
const b = require("./acculedger-audit-chain-1-500.json"), { createHash } = require("crypto");
let prev = b.previousHash ?? "0".repeat(64);
for (const e of b.entries) {
  const c = JSON.parse(e.canonical);
  if (createHash("sha256").update(e.canonical).digest("hex") !== e.hash || c[1] !== e.seq || c[2] !== e.prevHash || e.prevHash !== prev) throw new Error(`bad entry ${e.seq}`);
  prev = e.hash;
}
console.log("ok, head", prev);
```

Auditors receive a links-only bundle (`acculedger-audit-chain-links-v1`: seq, prevHash, hash) because audit payloads
can include resources outside their engagement; they can check linkage offline and content via the in-app verify.

**What a successful check proves:** the stored audit rows have not been edited, removed or re-ordered since they were
written (relative to the chain head and sealed batch roots). It does **not** prove the original data was correct, and
without external anchoring it cannot prove *when* a batch existed to a third party: a database administrator could
rebuild the whole chain. External timestamping (OpenTimestamps) of batch roots would address that; it is not
implemented.
