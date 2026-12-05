import { describe, expect, it } from "vitest";
import { assistantIdeas } from "../assistant-ideas";

describe("assistant ideas", () => {
  it("leads with the person's own situation", () => {
    const i = assistantIdeas({ overdueCount: 3, toCheck: 0, bankToMatch: 5, topDebtor: "Asha Retail", gstMonth: "November 2026", disputes: null });
    expect(i[0]).toBe("Which 3 bills are overdue, and who owes the most?");
    expect(i[1]).toBe("How much does Asha Retail owe me, and how have they paid before?");
    expect(i).toContain("Which bank entries are not matched with my books yet?");
    expect(i.length).toBe(6);
  });
  it("falls back to general questions", () => {
    expect(assistantIdeas({ overdueCount: null, toCheck: null, bankToMatch: null, topDebtor: null, gstMonth: null, disputes: null })).toEqual(["How much did I sell this month?", "Which products sold the most?", "Summarize my purchases this month."]);
  });
});
