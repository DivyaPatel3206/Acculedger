import { describe, expect, it } from "vitest";
import { getHealth } from "../health.service";
import { taxPaise, rupeesToPaise } from "../money";
describe("health", () => {
  it("reports ok", () =>
    expect(getHealth(new Date(0))).toEqual({
      status: "ok",
      service: "acculedger",
      time: "1970-01-01T00:00:00.000Z",
    }));
});
describe("money", () => {
  it("converts rupees to paise", () => expect(rupeesToPaise(10.05)).toBe(1005));
  it("computes 18% GST with half-up rounding", () => {
    expect(taxPaise(10000, 1800)).toBe(1800);
    expect(taxPaise(1, 1800)).toBe(0);
    expect(taxPaise(3, 1800)).toBe(1);
    expect(taxPaise(250, 500)).toBe(13);
  });
});
