import { describe, expect, it } from "vitest";
import { escapeLike, matchPlaces, parseAmount, parseQuery } from "../query";

describe("search query", () => {
  it("reads amounts the way people type them", () => {
    expect(parseAmount("1,18,000")).toBe(11_800_000n);
    expect(parseAmount("₹950.50")).toBe(95_050n);
    expect(parseAmount("Rs 950")).toBe(95_000n);
    expect(parseAmount("1.18 lakh")).toBe(11_800_000n);
    expect(parseAmount("2 cr")).toBe(2_000_000_000n);
    expect(parseAmount("SL/2026/118")).toBe(null);
    expect(parseAmount("0")).toBe(null);
  });
  it("escapes LIKE wildcards and trims control characters", () => {
    expect(escapeLike("50%_off\\")).toBe("50\\%\\_off\\\\");
    const q = parseQuery("  asha\u0000 retail  ");
    expect(q.text).toBe("asha retail");
    expect(q.like).toBe("%asha retail%");
    expect(parseQuery("a").like).toBe(null);
    expect(parseQuery("x".repeat(500)).text.length).toBe(80);
  });
  it("spots GSTIN and HSN prefixes", () => {
    expect(parseQuery("24aagfa").gstinPrefix).toBe("24AAGFA");
    expect(parseQuery("5402").hsnPrefix).toBe("5402");
    expect(parseQuery("cotton").gstinPrefix).toBe(null);
  });
  it("finds places by name or keyword, only those the person may open", () => {
    const all = () => true;
    expect(matchPlaces("gstr", all)[0].href).toBe("/gst-reports/returns");
    expect(matchPlaces("passbook", all)[0].label).toBe("Passbook check");
    expect(matchPlaces("team", all)[0].href).toBe("/admin");
    expect(matchPlaces("team", (n) => n !== "members:read")).toEqual([]);
    expect(matchPlaces("", all)).toEqual([]);
  });
});
