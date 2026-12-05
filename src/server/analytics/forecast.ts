/**
 * Statistical forecasting, independent of any language model. Pure and deterministic.
 *
 * Methods: naive (last value; the baseline), 3-month moving average, simple exponential smoothing (alpha fitted
 * by one-step SSE on a grid), ordinary least-squares linear trend, and seasonal naive (same month last year; only
 * offered with 18+ months of history). Each is evaluated by a rolling-origin one-step backtest over held-out months;
 * the method with the lowest MAE is used only if it beats the baseline. MASE (mean absolute scaled error: MAE divided
 * by the in-sample one-step naive MAE, the scale-free measure used in the M5 competition, Makridakis et al. 2022,
 * doi:10.1016/j.ijforecast.2021.11.013) is reported alongside so accuracy can be compared across metrics; < 1 means
 * better than the naive method on this history.
 * Prediction intervals come from backtest errors and widen with the horizon. Values are in the metric's unit
 * (paise for money) and never come from the LLM or vector search.
 */
export type Method = "naive" | "moving_average_3" | "ses" | "linear_trend" | "seasonal_naive";
export const METHODS: readonly Method[] = ["naive", "moving_average_3", "ses", "linear_trend", "seasonal_naive"];
/** Seasonal naive needs a full year inside every backtest origin. */
export const SEASONAL_MIN_POINTS = 18;
export const BASELINE: Method = "naive";
export const MIN_POINTS = 6;
export const INTERVAL_LEVEL = 0.8;
const Z80 = 1.2816;

export type SeriesPoint = { period: string; value: number };
export type ForecastPoint = { period: string; value: number; lower: number; upper: number };
export type Evaluation = { method: Method; isBaseline: boolean; holdoutPeriods: number; mae: number | null; rmse: number | null; mape: number | null; mase: number | null };
export type ForecastResult =
  | { status: "INSUFFICIENT_DATA"; method: null; baselineMethod: Method; selectionReason: string; horizon: number; history: SeriesPoint[]; points: []; evaluations: Evaluation[]; warnings: string[]; limitations: string[]; intervalLevel: null }
  | { status: "OK"; method: Method; baselineMethod: Method; selectionReason: string; horizon: number; history: SeriesPoint[]; points: ForecastPoint[]; evaluations: Evaluation[]; warnings: string[]; limitations: string[]; intervalLevel: number };

/** h-step-ahead point forecasts from history y (length >= 1). */
export function predict(method: Method, y: readonly number[], h: number): number[] {
  const n = y.length;
  switch (method) {
    case "naive": return Array(h).fill(y[n - 1]);
    case "moving_average_3": { const w = y.slice(-3); return Array(h).fill(w.reduce((a, b) => a + b, 0) / w.length); }
    case "ses": { const a = fitAlpha(y); let l = y[0]; for (let i = 1; i < n; i++) l = a * y[i] + (1 - a) * l; return Array(h).fill(l); }
    case "seasonal_naive":
      if (n < 12) return Array(h).fill(y[n - 1]);
      return Array.from({ length: h }, (_, k) => y[n - 12 + (k % 12)]);
    case "linear_trend": {
      if (n < 2) return Array(h).fill(y[0]);
      const { a, b } = ols(y);
      return Array.from({ length: h }, (_, k) => a + b * (n + k));
    }
  }
}
function fitAlpha(y: readonly number[]): number {
  let best = 0.5, bestSse = Infinity;
  for (let a = 0.1; a <= 0.91; a += 0.1) {
    let l = y[0], sse = 0;
    for (let i = 1; i < y.length; i++) { sse += (y[i] - l) ** 2; l = a * y[i] + (1 - a) * l; }
    if (sse < bestSse - 1e-9) { bestSse = sse; best = Math.round(a * 10) / 10; }
  }
  return best;
}
export function ols(y: readonly number[]): { a: number; b: number } {
  const n = y.length, xm = (n - 1) / 2, ym = y.reduce((s, v) => s + v, 0) / n;
  let num = 0, den = 0;
  y.forEach((v, x) => { num += (x - xm) * (v - ym); den += (x - xm) ** 2; });
  const b = den ? num / den : 0;
  return { a: ym - b * xm, b };
}

/** Rolling-origin one-step backtest over the last `holdout` points (each origin trains only on earlier data). */
export function backtest(method: Method, y: readonly number[], holdout: number): Evaluation & { errors: number[] } {
  const errors: number[] = [], ape: number[] = [];
  let zero = false;
  for (let i = y.length - holdout; i < y.length; i++) {
    const train = y.slice(0, i);
    if (train.length < 2) continue;
    const e = y[i] - predict(method, train, 1)[0];
    errors.push(e);
    if (y[i] === 0) zero = true; else ape.push(Math.abs(e / y[i]));
  }
  const m = errors.length;
  const r = (x: number) => Math.round(x * 100) / 100;
  // MASE scale: in-sample one-step naive MAE over the data before the holdout.
  const fit = y.slice(0, y.length - holdout);
  const scale = fit.length > 1 ? fit.slice(1).reduce((s, v, i) => s + Math.abs(v - fit[i]), 0) / (fit.length - 1) : 0;
  const mae = m ? errors.reduce((s, e) => s + Math.abs(e), 0) / m : null;
  return {
    method, isBaseline: method === BASELINE, holdoutPeriods: m, errors,
    mae: mae == null ? null : r(mae),
    mase: mae != null && scale > 0 ? Math.round((mae / scale) * 1000) / 1000 : null,
    rmse: m ? r(Math.sqrt(errors.reduce((s, e) => s + e * e, 0) / m)) : null,
    mape: m && !zero ? r((ape.reduce((s, v) => s + v, 0) / m) * 100) : null,
  };
}
const nextPeriod = (p: string, k: number) => { const [y, m] = p.split("-").map(Number); const d = new Date(Date.UTC(y, m - 1 + k, 1)); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`; };

export function forecast(history: readonly SeriesPoint[], horizon: number, opts: { nonNegative?: boolean } = {}): ForecastResult {
  const h = Math.max(1, Math.min(12, Math.round(horizon)));
  const hist = [...history];
  const y = hist.map((p) => p.value);
  const limitations = [
    "Statistical extrapolation of recorded monthly totals only; it does not know about orders, prices or market changes, and repeats yearly seasonality only through the seasonal-naive method.",
    `Intervals are approximate ${INTERVAL_LEVEL * 100}% ranges from past forecast errors, not guarantees.`,
    "Unrecorded transactions, late data entry and one-off invoices distort the forecast.",
  ];
  const warnings: string[] = [];
  const nonZero = y.filter((v) => v !== 0).length;
  if (y.length < MIN_POINTS || nonZero < Math.ceil(MIN_POINTS / 2)) {
    return {
      status: "INSUFFICIENT_DATA", method: null, baselineMethod: BASELINE, horizon: h, history: hist, points: [], evaluations: [], warnings, limitations, intervalLevel: null,
      selectionReason: `At least ${MIN_POINTS} complete months with activity in at least ${Math.ceil(MIN_POINTS / 2)} of them are needed; ${y.length} months (${nonZero} with activity) are available.`,
    };
  }
  if (y.length < 12) warnings.push("Less than 12 months of history: seasonal patterns cannot be detected.");
  const mean = y.reduce((s, v) => s + v, 0) / y.length;
  const sd = Math.sqrt(y.reduce((s, v) => s + (v - mean) ** 2, 0) / y.length);
  if (mean > 0 && sd / mean > 0.6) warnings.push("Monthly values are highly volatile; treat the forecast as a rough range.");
  if (y.length - nonZero > 0) warnings.push(`${y.length - nonZero} months have zero recorded value; if these are missing data the forecast is biased low.`);
  if (h > 3) warnings.push("Uncertainty grows quickly beyond three months.");

  const holdout = Math.max(2, Math.min(6, Math.floor(y.length / 3)));
  const methods = METHODS.filter((m) => m !== "seasonal_naive" || y.length >= SEASONAL_MIN_POINTS);
  const evals = methods.map((m) => backtest(m, y, holdout));
  const base = evals.find((e) => e.isBaseline)!;
  const best = [...evals].sort((a, b) => (a.mae ?? Infinity) - (b.mae ?? Infinity) || methods.indexOf(a.method) - methods.indexOf(b.method))[0];
  const chosen = best.method !== BASELINE && (best.mae ?? Infinity) < (base.mae ?? Infinity) ? best : base;
  const selectionReason = chosen.isBaseline
    ? `No method beat the naive baseline on ${holdout} held-out months, so the baseline is used.`
    : `${label(chosen.method)} had the lowest error on ${holdout} held-out months (mean absolute error ${pct(chosen.mae, base.mae)}% lower than the naive baseline).`;
  const sigma = Math.sqrt(chosen.errors.reduce((s, e) => s + e * e, 0) / Math.max(1, chosen.errors.length)) || sd;
  const pts = predict(chosen.method, y, h);
  const last = hist[hist.length - 1].period;
  const clamp = (v: number) => (opts.nonNegative === false ? v : Math.max(0, v));
  const points = pts.map((v, k) => {
    const w = Z80 * sigma * Math.sqrt(k + 1);
    return { period: nextPeriod(last, k + 1), value: Math.round(clamp(v)), lower: Math.round(clamp(v - w)), upper: Math.round(clamp(v + w)) };
  });
  if (opts.nonNegative !== false && pts.some((v) => v < 0)) warnings.push("The trend points below zero; values were floored at zero.");
  return { status: "OK", method: chosen.method, baselineMethod: BASELINE, selectionReason, horizon: h, history: hist, points, evaluations: evals.map(({ errors: _e, ...e }) => e), warnings, limitations, intervalLevel: INTERVAL_LEVEL };
}
const pct = (a: number | null, b: number | null) => (a == null || !b ? "n/a" : Math.round((1 - a / b) * 100));
export const label = (m: Method) => ({ naive: "Naive (last month)", moving_average_3: "3-month moving average", ses: "Exponential smoothing", linear_trend: "Linear trend", seasonal_naive: "Seasonal naive (same month last year)" })[m];
