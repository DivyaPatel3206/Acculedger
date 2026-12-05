# Research roadmap (Day 9)

What was built from the research reading list (`acculedger-research-papers.md`), how it is measured, and what was
deliberately left out. Papers were read as abstracts and catalogue records only; dataset sizes below come from those
summaries.

## Built

| Item | Research basis | Where | How it is checked |
|---|---|---|---|
| Extraction evaluation harness: field-level precision/recall/F1, line items as a multiset, per-source scores | SROIE (Huang 2019, doi:10.1109/ICDAR.2019.00244), DocILE (Šimsa 2023, doi:10.1007/978-3-031-41679-8_9), FUNSD (Jaume 2019) | `src/server/extraction/eval.ts`, `pnpm eval:extraction` | 9 unit tests; CI gate `--min-f1 0.93` on synthetic invoices with OCR noise |
| SROIE and DocILE adapters (datasets not bundled) | same | `fromSroie`, `fromDocile` | unit tests on the documented formats; **DocILE field map to be checked against the downloaded version** |
| Synthetic Indian GST invoices with OCR noise (look-alike swaps, merged columns, label variants) | no public Indian GST benchmark was found | `syntheticGstInvoices(n, seed, { noise })` | deterministic, valid GSTIN check digits, tax adds up |
| Parser fixes found by the harness: label lines rejected as party names; two-column scans read per column | measured | `invoice-parser.ts` | header micro-F1 on 60 noisy invoices **90.1% → 94.3%** (seller name 65% → 92%); clean set stays 100%; the 15 existing extraction tests pass |
| Late-payment risk for open sales invoices (logistic regression per organization, customer-history baseline, time-ordered holdout, model used only if it beats the baseline on log-loss) | Zeng 2008 (doi:10.1145/1401890.1402014), Appel 2020 (arXiv:2008.07363) | `src/server/analytics/late-payment.ts`, Insights → Late-payment risk, dashboard card | 10 unit tests (labels, no leakage of later outcomes, fallback, ranking, determinism); history query executed on scratch data |
| Seasonal-naive forecast method (18+ months) and MASE on every backtest | M5 (Makridakis 2022, doi:10.1016/j.ijforecast.2021.11.013) | `forecast.ts`, migration `0009` (`forecast_evaluations.mase`) | 4 unit tests; existing 15 analytics tests unchanged |
| HSN suggestion accuracy (exact / heading / chapter / candidate recall) and CSV export of confirmed labels | Lee 2021 (arXiv:2111.01663): heading then subheading, evidence retrieval | `src/server/hsn/eval.ts`, Products page, `GET /api/hsn/labels` | 2 unit tests |
| Numeric QA regression runner for the configured local model, with invented-number detection | FinQA (Chen 2021), TAT-QA (Zhu 2021) | `src/server/rag/qa-eval.ts`, `pnpm eval:assistant` | 6 unit tests; runner exercised end-to-end against a local stub server (not a real model) |

## Not built, and why

| Item | Reason | Next step |
|---|---|---|
| LayoutLMv3 / Donut extraction service | Needs a Python model server and weights; weight licences must be checked for commercial use; no network here | Run the harness on DocILE first; add a model only if it beats `rules-v1` on your own GST set |
| Chronos forecaster | Same (Python + weights) | Add as an optional adapter behind the existing forecaster; it competes in the same backtest |
| Autoencoder anomaly scores on journal entries (Schreyer 2017) | The research list puts learned anomaly scores last; needs labelled outcomes from resolved alerts first | Collect alert resolutions (already stored) as labels; evaluate on the BAF suite before production |
| Forward-secure audit-log keys (Schneier & Kelsey 1999) | The hash chain already detects edits by users; forward security matters only against a compromised server | Revisit with external anchoring |
| FinanceBench runner | Needs the filing PDFs and a document-retrieval setup | Use FinQA/TAT-QA first |
| Reminder schedule driven by risk | The reminder job's timing is unchanged; risk only orders the follow-up list | Optional "extra early reminder for HIGH risk" setting |

## Running the evaluations

```bash
pnpm eval:extraction --synthetic 60 --noise 0.25                  # quick regression check
pnpm eval:extraction --jsonl data/eval/my-gst-invoices.jsonl --out eval-report.json
pnpm eval:extraction --sroie-boxes <dir> --sroie-keys <dir>
pnpm eval:extraction --docile-ann <dir> --docile-text <dir>        # <id>.txt page text, pages split by form feed
RAG_PROVIDER=ollama RAG_BASE_URL=http://localhost:11434 RAG_GENERATION_MODEL=<model> \
  pnpm eval:assistant --tatqa data/eval/tatqa_dataset_dev.json --limit 200
```

`data/eval/` is git-ignored: real invoices must not be committed. SROIE, DocILE, FinQA and TAT-QA are research
datasets; read their licences before any commercial use.
