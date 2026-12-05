import { describe, expect, it } from "vitest";
import { headline } from "../headline";
import { inrWords } from "../format";

describe("insights headline", () => {
  it("picks the biggest change", () => {
    expect(headline([{ what: "sales", now: 1_20_000_00n, before: 1_00_000_00n }, { what: "purchases", now: 50_000_00n, before: 49_000_00n }], inrWords))
      .toBe("Sales rose 20% to ₹1.2 lakh, from ₹1 lakh in the period before.");
    expect(headline([{ what: "sales", now: 1_00_000_00n, before: 1_01_000_00n }, { what: "cash", now: 40_000_00n, before: 80_000_00n }], inrWords))
      .toBe("Money received fell 50% to ₹40,000, from ₹80,000 in the period before.");
  });
  it("steady, no base, nothing", () => {
    expect(headline([{ what: "sales", now: 1_01_000_00n, before: 1_00_000_00n }], inrWords)).toBe("Sales held steady at ₹1.01 lakh, about the same as the period before.");
    expect(headline([{ what: "sales", now: 5n, before: 0n }], inrWords)).toBe(null);
    expect(headline([{ what: "sales", now: 0n, before: 0n }], inrWords)).toBe("No sales, purchases or payments were recorded in this period.");
  });
});
