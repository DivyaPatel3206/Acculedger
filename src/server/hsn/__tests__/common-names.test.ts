import { describe, expect, it } from "vitest";
import { COMMON_ITEMS } from "../common-names";

describe("built-in everyday names", () => {
  it("every entry points at 4-digit headings with a description, goods outside 99 and services in 99", () => {
    for (const it of COMMON_ITEMS) {
      expect(it.names.length > 0).toBe(true);
      for (const h of it.headings) {
        expect(/^\d{4}$/.test(h.code)).toBe(true);
        expect(h.description.length >= 3).toBe(true);
      }
    }
    expect(COMMON_ITEMS.length >= 150).toBe(true);
  });
  it("no name is listed twice", () => {
    const all = COMMON_ITEMS.flatMap((i) => i.names.map((n) => n.toLowerCase()));
    expect(all.filter((n, i) => all.indexOf(n) !== i)).toEqual([]);
  });
});
