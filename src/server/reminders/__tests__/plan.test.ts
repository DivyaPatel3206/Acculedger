import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, addDays, dueBadge, localDate, plan, retryDelayMs, schedule } from "@/server/reminders/plan";

const base = { dueDate: "2026-11-28", outstandingPaise: 100000n, open: true, existingKinds: [] as string[], settings: DEFAULT_SETTINGS };

describe("reminder schedule", () => {
  it("7 days before, 1 day before, due date, then overdue every 7 days (max 3)", () => {
    expect(schedule("2026-11-28", DEFAULT_SETTINGS)).toEqual([
      { kind: "BEFORE_7", scheduledOn: "2026-11-21" }, { kind: "BEFORE_1", scheduledOn: "2026-11-27" }, { kind: "DUE", scheduledOn: "2026-11-28" },
      { kind: "OVERDUE_1", scheduledOn: "2026-12-05" }, { kind: "OVERDUE_2", scheduledOn: "2026-12-12" }, { kind: "OVERDUE_3", scheduledOn: "2026-12-19" },
    ]);
  });
  it("is configurable", () => {
    expect(schedule("2026-03-01", { daysBefore: [3, 3, 40], onDueDate: false, overdueEveryDays: 2, overdueMaxCount: 1 }).map((r) => `${r.kind}@${r.scheduledOn}`)).toEqual(["BEFORE_3@2026-02-26", "OVERDUE_1@2026-03-03"]);
  });
});

describe("planning a run", () => {
  it("sends the reminder scheduled for today", () => {
    expect(plan({ ...base, today: "2026-11-21" }).send).toEqual({ kind: "BEFORE_7", scheduledOn: "2026-11-21" });
    expect(plan({ ...base, today: "2026-11-28" }).send?.kind).toBe("DUE");
    expect(plan({ ...base, today: "2026-12-05" }).send?.kind).toBe("OVERDUE_1");
  });
  it("never duplicates an existing reminder", () => {
    expect(plan({ ...base, today: "2026-11-21", existingKinds: ["BEFORE_7"] }).send).toBeNull();
  });
  it("catches up a missed run within 2 days, then gives up", () => {
    expect(plan({ ...base, today: "2026-11-23" }).send?.kind).toBe("BEFORE_7");
    expect(plan({ ...base, today: "2026-11-24" }).send).toBeNull();
  });
  it("sends only the latest when several are eligible; earlier ones are superseded", () => {
    const p = plan({ ...base, today: "2026-11-28", catchUpDays: 7 });
    expect(p.send?.kind).toBe("DUE");
    expect(p.supersede.map((r) => r.kind)).toEqual(["BEFORE_7", "BEFORE_1"]);
  });
  it("nothing for paid, closed or undated invoices", () => {
    expect(plan({ ...base, today: "2026-11-21", outstandingPaise: 0n }).send).toBeNull();
    expect(plan({ ...base, today: "2026-11-21", open: false }).send).toBeNull();
    expect(plan({ ...base, today: "2026-11-21", dueDate: null }).send).toBeNull();
  });
  it("stops after the configured number of overdue reminders", () => {
    expect(plan({ ...base, today: "2026-12-26" }).send).toBeNull();
  });
});

describe("dates and badges", () => {
  it("uses the business calendar day (IST), not UTC", () => {
    expect(localDate(new Date("2026-11-20T19:00:00Z"))).toBe("2026-11-21"); // 00:30 IST
    expect(localDate(new Date("2026-11-20T18:00:00Z"))).toBe("2026-11-20"); // 23:30 IST
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  });
  it("due / overdue badges", () => {
    expect(dueBadge("2026-11-28", "2026-11-28", 1n)).toEqual({ label: "Due today", tone: "warn" });
    expect(dueBadge("2026-11-30", "2026-11-28", 1n)).toEqual({ label: "Overdue 2 days", tone: "late" });
    expect(dueBadge("2026-11-27", "2026-11-28", 1n)).toEqual({ label: "Due in 1 day", tone: "warn" });
    expect(dueBadge("2026-11-27", "2026-11-28", 0n)).toBeNull();
  });
  it("email retry backoff then stop", () => {
    expect([1, 2, 3, 4].map(retryDelayMs)).toEqual([900000, 3600000, 21600000, null]);
  });
});
