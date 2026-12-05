-- Day 9: research-driven evaluation.
-- Forecast backtests also store MASE (mean absolute scaled error, scale-free; < 1 beats the naive method).
ALTER TABLE forecast_evaluations ADD COLUMN IF NOT EXISTS mase double precision;
ALTER TABLE forecast_evaluations DROP CONSTRAINT IF EXISTS forecast_evaluations_mase_nonneg;
ALTER TABLE forecast_evaluations ADD CONSTRAINT forecast_evaluations_mase_nonneg CHECK (mase IS NULL OR mase >= 0);
