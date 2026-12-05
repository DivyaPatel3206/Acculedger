import { describe, expect, it } from "vitest";
import { inr, inrWords } from "../format";

describe("money formats", () => {
  it("inr uses Indian grouping", () => {
    expect(inr(1_18_000_00n)).toBe("₹1,18,000.00");
    expect(inr(-5050)).toBe("−₹50.50");
  });
  it("inrWords spells out lakh and crore for sentences", () => {
    expect(inrWords(95000)).toBe("₹950");
    expect(inrWords(12_500_00)).toBe("₹12,500");
    expect(inrWords(1_18_000_00n)).toBe("₹1.18 lakh");
    expect(inrWords(1_20_000_00n)).toBe("₹1.2 lakh");
    expect(inrWords(12_40_000_00n)).toBe("₹12.4 lakh");
    expect(inrWords(2_40_00_000_00n)).toBe("₹2.4 crore");
    expect(inrWords(-1_00_000_00n)).toBe("−₹1 lakh");
  });
});
describe("inrWhole", () => {
  it("drops paise for headline figures, rounding half up", async () => {
    const { inrWhole } = await import("../format");
    expect(inrWhole(6_42_850_00n)).toBe("₹6,42,850");
    expect(inrWhole(6_42_850_50n)).toBe("₹6,42,851");
    expect(inrWhole(-1_50n)).toBe("−₹2");
    expect(inrWhole(null)).toBe("—");
  });
});
