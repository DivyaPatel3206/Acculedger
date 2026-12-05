import { describe, expect, it } from "vitest";
import { backtest, forecast, MIN_POINTS, ols, predict, type SeriesPoint } from "../forecast";
import { completeMonths, dataQuality, monthsBetween, previousRange, resolveRange } from "../periods";
import { recommend, type RecInput } from "../recommend";

const series = (vals: number[], start = "2025-01"): SeriesPoint[] => vals.map((value, i) => {
  const [y, m] = start.split("-").map(Number); const d = new Date(Date.UTC(y, m - 1 + i, 1));
  return { period: `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`, value };
});

describe("date ranges", () => {
  const T = "2026-11-21";
  it("presets", () => {
    expect(resolveRange("30d", T)).toMatchObject({ from: "2026-10-23", to: T });
    expect(resolveRange("90d", T)).toMatchObject({ from: "2026-08-24" });
    expect(resolveRange("6m", T)).toMatchObject({ from: "2026-06-01" });
    expect(resolveRange("fy", T)).toMatchObject({ from: "2026-04-01" });
    expect(resolveRange("fy", "2026-03-31")).toMatchObject({ from: "2025-04-01" });
    expect(resolveRange(undefined, T).preset).toBe("6m");
  });
  it("validates custom ranges", () => {
    expect(resolveRange("custom", T, { from: "2026-01-01", to: "2026-03-31" })).toMatchObject({ preset: "custom", from: "2026-01-01" });
    expect(resolveRange("custom", T, { from: "2026-05-01", to: "2026-03-31" }).preset).toBe("6m");
    expect(resolveRange("custom", T, { from: "2026-01-01", to: "2027-01-01" }).preset).toBe("6m");
    expect(resolveRange("custom", T, { from: "x", to: "y" }).preset).toBe("6m");
  });
  it("previous range and month lists", () => {
    expect(previousRange(resolveRange("30d", T))).toEqual({ from: "2026-09-23", to: "2026-10-22" });
    expect(monthsBetween("2025-11-15", "2026-02-01")).toEqual(["2025-11", "2025-12", "2026-01", "2026-02"]);
    expect(completeMonths(T, 3)).toEqual({ months: ["2026-08", "2026-09", "2026-10"], from: "2026-08-01", to: "2026-10-31" });
  });
});

describe("forecast methods", () => {
  it("compute known values", () => {
    expect(predict("naive", [1, 2, 3], 2)).toEqual([3, 3]);
    expect(predict("moving_average_3", [3, 6, 9, 12], 1)).toEqual([9]);
    expect(ols([2, 4, 6, 8])).toEqual({ a: 2, b: 2 });
    expect(predict("linear_trend", [2, 4, 6, 8], 2)).toEqual([10, 12]);
    expect(predict("ses", [5, 5, 5, 5], 1)[0]).toBeCloseTo(5);
  });
  it("backtests on held-out points using only earlier data", () => {
    const e = backtest("naive", [10, 20, 30, 40], 2);
    expect(e).toMatchObject({ holdoutPeriods: 2, mae: 10, rmse: 10, mape: 29.17 });
    expect(backtest("naive", [10, 0, 30, 0], 2).mape).toBeNull();
  });
});

describe("forecast selection", () => {
  it("refuses with too little history", () => {
    const r = forecast(series([100, 200, 300]), 3);
    expect(r.status).toBe("INSUFFICIENT_DATA");
    expect(r.points).toEqual([]);
    expect(r.selectionReason).toContain(String(MIN_POINTS));
    expect(forecast(series([0, 0, 0, 0, 0, 100, 0]), 3).status).toBe("INSUFFICIENT_DATA");
  });
  it("picks linear trend for a trending series and beats the baseline", () => {
    const r = forecast(series([100, 110, 120, 130, 140, 150, 160, 170, 180, 190, 200, 210]), 3);
    if (r.status !== "OK") throw new Error("expected OK");
    expect(r.method).toBe("linear_trend");
    expect(r.points.map((p) => p.value)).toEqual([220, 230, 240]);
    expect(r.points[0].period).toBe("2026-01");
    expect(r.evaluations.find((e) => e.isBaseline)!.mae).toBeGreaterThan(r.evaluations.find((e) => e.method === "linear_trend")!.mae!);
  });
  it("keeps the naive baseline when no method beats it", () => {
    const r = forecast(series([100, 100, 100, 500, 500, 500, 500, 500]), 2);
    expect(r.method).toBe("naive");
    expect(r.selectionReason).toMatch(/baseline is used/);
  });
  it("widens intervals with the horizon and keeps point estimates inside them", () => {
    const r = forecast(series([100, 300, 100, 300, 100, 300, 100, 300]), 4);
    if (r.status !== "OK") throw new Error("expected OK");
    for (const p of r.points) { expect(p.lower).toBeLessThanOrEqual(p.value); expect(p.value).toBeLessThanOrEqual(p.upper); }
    expect(r.points[3].upper - r.points[3].lower).toBeGreaterThan(r.points[0].upper - r.points[0].lower);
    expect(r.warnings.join(" ")).toMatch(/12 months/);
    expect(r.limitations.length).toBeGreaterThan(0);
  });
  it("floors a falling trend at zero and says so", () => {
    const r = forecast(series([500, 400, 300, 200, 100, 50, 20]), 6);
    if (r.status !== "OK") throw new Error("expected OK");
    for (const p of r.points) expect(p.lower >= 0 && p.value >= 0).toBe(true);
  });
  it("is deterministic", () => {
    const s = series([5, 9, 4, 12, 8, 15, 11, 14]);
    expect(forecast(s, 3)).toEqual(forecast(s, 3));
  });
});

describe("data quality", () => {
  it("reports missing data explicitly", () => {
    const q = dataQuality({ salesInvoices: 0, purchaseInvoices: 0, payments: 0, monthsWithActivity: 0, monthsInRange: 6, unlinkedItems: 0, reviewRequired: 0, unreconciledPayments: 0, draftInvoices: 0, inventoryTracked: false });
    expect(q.map((x) => x.code)).toEqual(["NO_DATA", "GAPS", "NO_INVENTORY"]);
  });
});

describe("recommendations", () => {
  const inr = (p: bigint | number) => `₹${(Number(p) / 100).toFixed(2)}`;
  const base: RecInput = { period: { from: "2026-06-01", to: "2026-11-21" }, inr, sales: null, receivables: null, payables: null, customers: null, products: null, collection: null, taxReviewCount: null, bouncedCheques: null, salesForecast: null };
  it("produces the five-part structure with evidence and approval", () => {
    const recs = recommend({ ...base, receivables: { outstandingPaise: 100_000_00n, overduePaise: 60_000_00n, overdueCount: 4, topOverdue: [{ id: "i1", label: "INV-1 · Ravi Traders", paise: 30_000_00n, daysOverdue: 40 }] } });
    expect(recs).toHaveLength(1);
    const r = recs[0];
    expect(r).toMatchObject({ kind: "COLLECTIONS", severity: "high" });
    expect(r.observation).toContain("60%");
    expect(r.evidence[1]).toMatchObject({ recordType: "invoice", recordId: "i1", href: "/passport/i1" });
    expect(r.limitations.length).toBeGreaterThan(0);
    expect(r.recommendation).not.toMatch(/guarantee|will increase|will save/i);
  });
  it("only fires rules on meaningful evidence", () => {
    expect(recommend({ ...base, receivables: { outstandingPaise: 100_00n, overduePaise: 1_00n, overdueCount: 1, topOverdue: [] } })).toEqual([]);
    expect(recommend({ ...base, products: [{ key: "p", label: "Tiny", current: 1_00n, previous: 5_00n }] })).toEqual([]);
    expect(recommend({ ...base, collection: { averageDaysToCollect: 90, sample: 2 } })).toEqual([]);
  });
  it("attaches the statistical forecast to a sales decline and orders by severity", () => {
    const f = forecast(series([100, 110, 120, 130, 140, 150, 160]), 3);
    const recs = recommend({ ...base, sales: { netPaise: 50_000_00n, previousNetPaise: 100_000_00n, invoiceCount: 9 }, taxReviewCount: 2, salesForecast: f });
    expect(recs.map((r) => r.kind)).toEqual(["SALES_DECLINE", "TAX_REVIEW"]);
    expect(recs[0].forecast?.method).toBe("linear_trend");
    expect(new Set(recs.map((r) => r.fingerprint)).size).toBe(recs.length);
  });
});
