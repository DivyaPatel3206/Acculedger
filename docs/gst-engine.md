# GST engine (rules-based, indicative)

> Not filing software and not a compliance guarantee. Rates, place-of-supply treatment and ITC rules must be validated
> against current CGST/SGST/IGST Acts, notifications and qualified review before production use.

Code: `src/server/tax/gst-rules.ts` (configuration), `src/server/tax/gst-engine.ts` (pure functions, bigint paise).

## Rule sets (chosen by invoice date, version stored on the invoice)

| Version | Effective | Standard slabs | Flagged for review |
|---|---|---|---|
| `IN-GST-2017-07-01` | 2017-07-01 – 2025-09-21 | 0, 5, 12, 18, 28 % | special 0.1/0.25/1.5/3 % |
| `IN-GST-2025-09-22` | from 2025-09-22 (GST 2.0) | 0, 5, 18, 40 % | special rates; 12 %/28 % as *transitional* (items awaiting notification) |

Compensation cess is not modelled. Invoices dated before 2017-07-01 get `NO_RULE_SET`.

## Intra vs inter-state

From the transaction context, never assumed: supplier state (seller GSTIN, else profile state for own sales) vs place
of supply (buyer GSTIN state). Same → CGST + SGST/UTGST, different → IGST, missing → `UNKNOWN` with no tax computed.
B2C place of supply is **not** inferred (so consumer invoices are flagged for review). SEZ and exports (`96`) are
inter-state and flagged `ZERO_RATED`; UT codes 04/26/31/35/38 flag `UTGST`; 97/99 need manual classification;
reverse charge and composition compute no tax and are flagged.

## Rounding (tested)

Per line and per head, half-up to the paisa: `IGST = ⌊(taxable × rate + 5000) / 10000⌋`,
`CGST = SGST = ⌊(taxable × rate + 10000) / 20000⌋` each. Invoice totals = sum of lines; no invoice-level re-rounding and
no rupee round-off. An intra-state line can therefore be 1 paisa above the IGST equivalent.
`compareWithPrinted` treats ≤ 1 paisa per line per head as rounding; larger differences or a wrong head set
`taxReviewRequired` on the invoice (printed values are kept as recorded, never "corrected").

## Where it is used

At `confirmInvoice` the engine recomputes the invoice, stores `taxRuleVersion`, `supplyType`, `taxReviewRequired` and
`taxReviewNotes`. The GST page (`/gst-reports?period=YYYY-MM`) shows taxable outward turnover, output GST, input GST
(potential ITC), an **indicative** set-off (IGST credit first; CGST never pays SGST; CGST Act s.49/49A, Rule 88A as
configured) and net cash payable, plus sales/purchase registers, credit notes and the review count. Supplier invoices
not yet accepted are listed as excluded.
