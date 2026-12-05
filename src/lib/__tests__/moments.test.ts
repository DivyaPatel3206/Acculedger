import { describe, expect, it } from "vitest";
import { allClear, allClearShareText, monthlySummary, startChecklist } from "../moments";
import { inrWords } from "../format";

describe("moments", () => {
  it("the checklist stays until done, and hides what the role cannot do", () => {
    expect(startChecklist({ customers: 0, billsSent: 2, accountants: 0 })?.map((i) => [i.key, i.done])).toEqual([["customer", false], ["send", true], ["accountant", false]]);
    expect(startChecklist({ customers: 3, billsSent: 1, accountants: 1 })).toBe(null);
    expect(startChecklist({ customers: 0, billsSent: null, accountants: null })?.length).toBe(1);
  });
  it("all clear only with bank entries, all matched, and no GST check", () => {
    expect(allClear({ month: "2026-11", bankLines: 42, bankOpen: 0, gstChecks: 0 })).toEqual({ month: "2026-11", name: "November", label: "November 2026", lines: 42 });
    expect(allClear({ month: "2026-11", bankLines: 0, bankOpen: 0, gstChecks: 0 })).toBe(null);
    expect(allClear({ month: "2026-11", bankLines: 42, bankOpen: 1, gstChecks: 0 })).toBe(null);
    expect(allClear({ month: "2026-11", bankLines: 42, bankOpen: 0, gstChecks: 2 })).toBe(null);
    expect(allClearShareText({ label: "November 2026", lines: 42 })).not.toMatch(/₹|filed/);
  });
  it("the monthly summary is three plain sentences, numbers first", () => {
    const s = monthlySummary({ monthName: "November", salesPaise: 4_20_000_00n, purchasesPaise: 2_90_000_00n, cashInPaise: 4_00_000_00n, cashOutPaise: 2_70_000_00n, owedToYouPaise: 4_86_200_00n, youOwePaise: 2_15_400_00n, gstPaise: 1_84_200_00n }, inrWords);
    expect(s).toEqual([
      "In November you sold ₹4.2 lakh and bought ₹2.9 lakh, so you kept about ₹1.3 lakh before other costs.",
      "₹4 lakh came into the bank and ₹2.7 lakh went out.",
      "Customers owe you ₹4.86 lakh and you owe suppliers ₹2.15 lakh; GST for November is about ₹1.84 lakh.",
    ]);
    expect(monthlySummary({ monthName: "May", salesPaise: 100_00n, purchasesPaise: 300_00n, cashInPaise: 0n, cashOutPaise: 0n, owedToYouPaise: 0n, youOwePaise: 0n, gstPaise: 0n }, inrWords)[0]).toContain("you spent ₹200 more than you sold");
  });
});
