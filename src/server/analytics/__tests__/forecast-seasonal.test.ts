import { describe, expect, it } from "vitest";
import { backtest, forecast, predict } from "../forecast";

const months = (n: number) => Array.from({ length: n }, (_, i) => `${2024 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`);
const PATTERN = [80, 70, 90, 100, 120, 160, 200, 190, 150, 120, 100, 90];

describe("seasonal naive and MASE", () => {
  it("seasonal naive repeats the same month last year", () => {
    const y = [...PATTERN, ...PATTERN.map((v) => v + 10)];
    expect(predict("seasonal_naive", y, 3)).toEqual([90, 80, 100]);
    expect(predict("seasonal_naive", [1, 2, 3], 2)).toEqual([3, 3]); // under a year: falls back to naive
  });
  it("is chosen for a strongly seasonal history and beats naive on MASE", () => {
    const y = [...PATTERN, ...PATTERN, ...PATTERN.slice(0, 6)].map((v) => v * 1000);
    const r = forecast(months(y.length).map((period, i) => ({ period, value: y[i] })), 3);
    expect(r.status).toBe("OK");
    expect(r.method).toBe("seasonal_naive");
    const sn = r.evaluations.find((e) => e.method === "seasonal_naive")!;
    expect(sn.mase).toBe(0);
    expect(r.evaluations.find((e) => e.isBaseline)!.mase).toBeGreaterThan(0);
  });
  it("is not offered with less than 18 months", () => {
    const r = forecast(months(12).map((period, i) => ({ period, value: PATTERN[i] * 1000 })), 3);
    expect(r.evaluations.some((e) => e.method === "seasonal_naive")).toBe(false);
  });
  it("MASE = MAE / in-sample naive MAE", () => {
    const y = [10, 20, 10, 20, 10, 20, 10, 20];
    const b = backtest("naive", y, 2);
    // in-sample naive MAE over first 6 points = 10; holdout naive errors |10-20|, |20-10| → MAE 10 → MASE 1
    expect(b.mase).toBe(1);
  });
});
