import { describe, expect, it } from "vitest";
import {
  addMonths, byDate, deadlineOccurrences, expectedCash, foldIcs, isIsoDate, monthGrid, nextOccurrence, parseCategories, parseView,
  projectOccurrences, rangeFor, sortEvents, stateFor, step, toIcs, weekDates, type CalEvent,
} from "../calendar";

const ev = (o: Partial<CalEvent>): CalEvent => ({ id: "e", date: "2026-12-10", category: "INVOICE", kind: "invoice_due", title: "Bill", state: "SCHEDULED", href: "/", ...o });

describe("calendar dates", () => {
  it("adds months and clamps to the month's last day", () => {
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonths("2028-01-31", 1)).toBe("2028-02-29");
    expect(addMonths("2026-11-15", 2)).toBe("2027-01-15");
    expect(addMonths("2026-03-10", -3)).toBe("2025-12-10");
  });
  it("lays out December 2026 Monday-first, with the leading and trailing days", () => {
    const g = monthGrid("2026-12-14");
    expect(g.length).toBe(5);
    expect(g[0][0]).toEqual({ date: "2026-11-30", inMonth: false });
    expect(g[0][1]).toEqual({ date: "2026-12-01", inMonth: true });
    expect(g[4][6]).toEqual({ date: "2027-01-03", inMonth: false });
    expect(rangeFor("month", "2026-12-14")).toEqual({ from: "2026-11-30", to: "2027-01-03" });
  });
  it("weeks start on Monday; views step by their own length", () => {
    expect(weekDates("2026-12-06")[0]).toBe("2026-11-30");
    expect(rangeFor("week", "2026-12-06")).toEqual({ from: "2026-11-30", to: "2026-12-06" });
    expect(rangeFor("agenda", "2026-12-05")).toEqual({ from: "2026-12-05", to: "2027-01-03" });
    expect(step("month", "2026-12-14", 1)).toBe("2027-01-01");
    expect(step("week", "2026-12-14", -1)).toBe("2026-12-07");
  });
  it("accepts only real dates and known views", () => {
    expect(isIsoDate("2026-02-30")).toBe(false);
    expect(isIsoDate("2026-02-28")).toBe(true);
    expect(isIsoDate("2026-2-8")).toBe(false);
    expect(parseView("week")).toBe("week");
    expect(parseView("year")).toBe("month");
    expect(parseCategories("PAYMENT,nope")).toEqual(["PAYMENT"]);
    expect(parseCategories(undefined).length).toBe(5);
  });
});

describe("recurrence", () => {
  it("monthly repeats keep the original day where the month allows", () => {
    expect(nextOccurrence("2026-01-31", "MONTHLY")).toBe("2026-02-28");
    expect(nextOccurrence("2026-02-28", "MONTHLY", 31)).toBe("2026-03-31");
    expect(nextOccurrence("2026-12-05", "NONE")).toBeNull();
    expect(projectOccurrences("2026-12-01", "WEEKLY", "2026-12-01", "2026-12-31")).toEqual(["2026-12-08", "2026-12-15", "2026-12-22", "2026-12-29"]);
    expect(projectOccurrences("2026-01-31", "MONTHLY", "2026-01-01", "2026-05-31")).toEqual(["2026-02-28", "2026-03-31", "2026-04-30", "2026-05-31"]);
  });
});

describe("configured deadlines", () => {
  const monthly = { id: "d", code: "GSTR3B", label: "GSTR-3B", frequency: "MONTHLY" as const, dayOfMonth: 20, monthsAfterPeriod: 1 };
  it("a monthly return for last month, due on the configured day", () => {
    expect(deadlineOccurrences(monthly, "2026-12-01", "2027-01-31")).toEqual([
      { date: "2026-12-20", period: "Nov 2026", periodFrom: "2026-11-01", periodTo: "2026-11-30" },
      { date: "2027-01-20", period: "Dec 2026", periodFrom: "2026-12-01", periodTo: "2026-12-31" },
    ]);
  });
  it("quarterly follows financial-year quarters", () => {
    const q = { ...monthly, frequency: "QUARTERLY" as const, dayOfMonth: 22 };
    expect(deadlineOccurrences(q, "2026-10-01", "2027-04-30").map((o) => [o.date, o.period])).toEqual([["2026-10-22", "Jul–Sep 2026"], ["2027-01-22", "Oct–Dec 2026"], ["2027-04-22", "Jan–Mar 2027"]]);
  });
  it("yearly is for the financial year that ended before the due date; day 31 clamps", () => {
    const y = { ...monthly, frequency: "YEARLY" as const, dayOfMonth: 31, yearMonth: 12 };
    expect(deadlineOccurrences(y, "2026-01-01", "2026-12-31")).toEqual([{ date: "2026-12-31", period: "FY 2025–26", periodFrom: "2025-04-01", periodTo: "2026-03-31" }]);
    expect(deadlineOccurrences({ ...monthly, dayOfMonth: 31 }, "2027-02-01", "2027-02-28")[0].date).toBe("2027-02-28");
  });
  it("an inactive deadline produces nothing", () => {
    expect(deadlineOccurrences({ ...monthly, active: false }, "2026-12-01", "2026-12-31")).toEqual([]);
  });
});

describe("states, grouping and expected cash", () => {
  it("a scheduled date that passed while open is overdue", () => {
    expect(stateFor("2026-12-01", "2026-12-05", true, "scheduled")).toBe("OVERDUE");
    expect(stateFor("2026-12-09", "2026-12-05", true, "scheduled")).toBe("SCHEDULED");
    expect(stateFor("2026-12-01", "2026-12-05", false, "scheduled")).toBe("DONE");
    expect(stateFor("2026-12-01", "2026-12-05", true, "predicted")).toBe("PREDICTED");
  });
  it("sorts overdue first within a day and groups by date", () => {
    const xs = [ev({ id: "a", state: "DONE" }), ev({ id: "b", state: "OVERDUE" }), ev({ id: "c", date: "2026-12-09" })];
    expect(sortEvents(xs).map((e) => e.id)).toEqual(["c", "b", "a"]);
    expect([...byDate(xs).keys()]).toEqual(["2026-12-09", "2026-12-10"]);
  });
  it("expected cash counts open due dates only, by direction", () => {
    const xs = [ev({ amountPaise: "1000", direction: "IN" }), ev({ amountPaise: "400", direction: "OUT" }), ev({ amountPaise: "999", direction: "IN", state: "DONE" }), ev({ kind: "payment_in", amountPaise: "5", direction: "IN" })];
    expect(expectedCash(xs)).toEqual([{ date: "2026-12-10", inPaise: 1000n, outPaise: 400n }]);
  });
});

describe("iCalendar export", () => {
  it("writes all-day events, escapes text and folds long lines at 75 octets", () => {
    const ics = toIcs([ev({ id: "inv:1", title: "Bill A-1, Mehta; due", amountPaise: "4200000", detail: "line one\nline two" })], { calendarName: "AccuLedger", origin: "https://x.test", now: new Date("2026-12-05T10:00:00Z"), amount: (p) => `₹${Number(p) / 100}` });
    expect(ics).toContain("DTSTART;VALUE=DATE:20261210\r\n");
    expect(ics).toContain("DTEND;VALUE=DATE:20261211\r\n");
    expect(ics).toContain("SUMMARY:Bill A-1\\, Mehta\\; due · ₹42000");
    expect(ics).toContain("URL:https://x.test/");
    expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
    for (const l of ics.split("\r\n")) expect(new TextEncoder().encode(l).length <= 75).toBe(true);
    expect(foldIcs("x".repeat(160)).split("\r\n ").map((p) => p.length)).toEqual([75, 74, 11]);
  });
});
