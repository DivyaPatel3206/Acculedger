# Day 6 — Historical analytics, forecasting and recommendations

## Analytics (src/server/analytics/queries.ts, analytics.service.ts)

All metrics are reproducible server-side queries (query version `analytics-v1`), org-filtered and under RLS.

| Metric | Definition | Excludes |
|---|---|---|
| Net sales (invoiced) | SALES − SALES_RETURNS from posted journals (taxable value) | drafts (never posted); void/cancelled (reversal journals net them to 0); GST |
| Net purchases / expenses | PURCHASES − PURCHASE_RETURNS from journals | as above |
| Payments received / made ("cash") | payments `CAPTURED` or `MANUALLY_RECORDED`, not reversed, by received date (business time zone) | pending cheques, failed/expired online attempts, refunds, bounced cheques |
| Receivables / payables | issued or partly paid invoices: total − credit notes − payments; overdue = past due date (as of today) | paid, void, cancelled, drafts |
| Output vs input GST | OUTPUT_* vs INPUT_* ledger heads | — (indicative; ITC eligibility not validated) |
| Product / customer / supplier ranking | taxable value of live invoices; unlinked lines grouped by description | void/cancelled/draft |
| Payment patterns | average days from issue to settling payment, share paid by due date, receipts by method | partially paid invoices |
| Inventory | **not tracked** in AccuLedger — reported as a data-quality notice | — |

Invoiced sales and collected cash, purchases and payments, receivables and received amounts, input and output GST are
shown as separate KPIs and series. Date filters: last 30 days, 90 days, 6 months, financial year (April–March) to date,
custom (validated; max 3 years; falls back to 6 months, and the page shows the applied range). Comparisons use the
immediately preceding period of the same length. Data-quality flags: no data, few records, months without activity,
no payments, unlinked lines, tax-review flags, unreconciled payments, drafts, voided records, no inventory.

## Forecasting (src/server/analytics/forecast.ts) — independent of the LLM

- Input: complete months only (the current month is never used), starting at the first month with activity, up to 24.
- Methods: naive last value (**baseline**), 3-month moving average, simple exponential smoothing (α fitted on a grid by
  one-step SSE), OLS linear trend.
- Evaluation: rolling-origin one-step backtest over `max(2, min(6, ⌊n/3⌋))` held-out months; MAE, RMSE, MAPE (MAPE
  omitted when an actual is zero). The lowest-MAE method is used **only if it beats the baseline**.
- Intervals: approximate 80% (±1.2816 σ√h, σ from backtest errors), floored at zero for money.
- Insufficient data: fewer than 6 months, or fewer than 3 with activity ⇒ `INSUFFICIENT_DATA` with the reason; no points.
- Output (persisted in `forecasts` + `forecast_evaluations`): horizon, history window, method, baseline, selection
  reason, points with ranges, warnings (short history, volatility, zero months, long horizon), limitations.

### Evaluation results (synthetic series — this environment has no real business history)

Produced by the code above on deterministic synthetic monthly series (arbitrary units, 18 months, 6 held out):

| Series | Chosen | naive MAE | MA-3 MAE | SES MAE | Linear MAE | Chosen MAPE |
|---|---|---|---|---|---|---|
| Steady growth + noise | linear trend (29% lower MAE than baseline) | 11,946 | 13,472 | 12,053 | 8,471 | 2.73% |
| Flat + noise | 3-month moving average (6% lower) | 19,044 | 17,957 | 19,346 | 19,374 | 6.13% |
| Volatile / seasonal | naive baseline (nothing beat it) | 37,395 | 71,955 | 40,880 | 131,977 | 12.28% |
| New business, 4 months | insufficient data — no forecast | — | — | — | — | — |

Takeaway: the selection rule picks trend models only when they earn it, and falls back to the baseline on seasonal
or erratic data (no seasonal model is attempted below 12+ months). Real accuracy must be re-checked on each
business's own data — the Insights page shows each forecast's backtest next to the baseline.

## Recommendations (src/server/analytics/recommend.ts)

Rule-based, from verified figures: overdue receivables (≥20% of outstanding or ≥5 invoices), overdue payables,
customer concentration (top customer ≥40%), product decline (≥30% vs previous period, base ≥ ₹1,000), slow collection
(average > 45 days, ≥5 invoices), tax-review flags, bounced cheques, sales decline (≥15%, with the statistical sales
forecast attached). Every card has **Observation · Evidence (with links to records) · Forecast · Recommendation ·
Limitations**, `requiresApproval = true`, and a fingerprint per period so regenerating does not duplicate.

The optional local model may only *reword* the suggested-action sentence; the rewrite is rejected if it adds a number,
promises an outcome ("guarantee", "will increase/save"…) or claims an action. Source is shown (`RULE` / `LLM`).
Users can acknowledge or dismiss; nothing is executed automatically. Purchase-price-increase and supplier
delivery-delay rules are not implemented because AccuLedger does not record delivery dates and has too little
per-product purchase history to separate price from mix.
