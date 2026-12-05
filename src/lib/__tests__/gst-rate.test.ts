import { describe, expect, it } from "vitest";
import { bpToPercent, percentToBp } from "../gst-rate";
describe("GST rate as percent", () => {
  it("round-trips the GST slabs", () => {
    for (const bp of [0, 10, 25, 300, 500, 1200, 1800, 2800, 4000]) expect(percentToBp(bpToPercent(bp))).toBe(bp);
  });
  it("accepts a % sign and rejects nonsense", () => {
    expect(percentToBp("18%")).toBe(1800);
    expect(percentToBp(" 0.25 ")).toBe(25);
    expect(percentToBp("1800")).toBe(null);
    expect(percentToBp("abc")).toBe(null);
    expect(percentToBp("-5")).toBe(null);
    expect(percentToBp("5.125")).toBe(null);
    expect(bpToPercent(null)).toBe("");
  });
});
