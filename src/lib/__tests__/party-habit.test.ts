import { describe, expect, it } from "vitest";
import { paymentHabit } from "../party-habit";

describe("payment habit", () => {
  it("counts on-time and average lateness of the late ones", () => {
    const h = paymentHabit([{ dueDate: "2026-10-01", paidOn: "2026-09-30" }, { dueDate: "2026-10-10", paidOn: "2026-10-20" }, { dueDate: "2026-11-01", paidOn: "2026-11-05" }]);
    expect(h?.onTime).toBe(1);
    expect(h?.avgDaysLate).toBe(7);
    expect(h?.sentence).toBe("They paid 1 of 3 bills on time; late ones came 7 days late on average.");
  });
  it("all on time, too few, none", () => {
    expect(paymentHabit([{ dueDate: "2026-10-01", paidOn: "2026-10-01" }, { dueDate: "2026-10-02", paidOn: "2026-10-01" }, { dueDate: "2026-10-03", paidOn: "2026-10-03" }], "you")?.sentence).toBe("You paid all 3 bills on time.");
    expect(paymentHabit([{ dueDate: "2026-10-01", paidOn: "2026-12-01" }])?.sentence).toBe("Too few paid bills to see a habit yet (1).");
    expect(paymentHabit([])).toBe(null);
  });
});
