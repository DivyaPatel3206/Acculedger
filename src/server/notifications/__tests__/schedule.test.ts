import { describe, expect, it } from "vitest";
import { addDays, periodicDue, previousMonth } from "../schedule";

describe("daily alert calendar", () => {
  it("summary and GSTIN re-check run on the 1st–3rd, GSTR-1 on the 8th–10th, GSTR-3B on the 17th–19th", () => {
    expect(periodicDue("2026-12-01")).toEqual(["MONTHLY_SUMMARY", "GSTIN_RECHECK"]);
    expect(periodicDue("2026-12-03")).toEqual(["MONTHLY_SUMMARY", "GSTIN_RECHECK"]);
    expect(periodicDue("2026-12-04")).toEqual([]);
    expect(periodicDue("2026-12-08")).toEqual(["GSTR1_DUE"]);
    expect(periodicDue("2026-12-10")).toEqual(["GSTR1_DUE"]);
    expect(periodicDue("2026-12-11")).toEqual([]);
    expect(periodicDue("2026-12-17")).toEqual(["GSTR3B_DUE"]);
    expect(periodicDue("2026-12-20")).toEqual([]);
  });
  it("previous month handles year ends and month lengths", () => {
    expect(previousMonth("2026-01-08")).toMatchObject({ label: "2025-12", from: "2025-12-01", to: "2025-12-31" });
    expect(previousMonth("2026-03-02")).toMatchObject({ label: "2026-02", from: "2026-02-01", to: "2026-02-28" });
    expect(previousMonth("2028-03-02")).toMatchObject({ label: "2028-02", to: "2028-02-29" });
    expect(previousMonth("2026-12-03").name).toMatch(/November 2026/);
  });
  it("date arithmetic", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  });
});
