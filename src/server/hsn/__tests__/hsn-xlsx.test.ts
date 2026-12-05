import { describe, expect, it } from "vitest";
import { normaliseCode, parseHsnSheets } from "../csv";
import { readXlsx } from "@/lib/xlsx-lite";
import { makeXlsx } from "@/lib/__tests__/xlsx-fixture";

describe("official HSN directory (.xlsx)", () => {
  it("restores leading zeros Excel drops from HSN codes", () => {
    expect(normaliseCode("1")).toBe("01");
    expect(normaliseCode("101")).toBe("0101");
    expect(normaliseCode("1012910")).toBe("01012910");
    expect(normaliseCode("5402")).toBe("5402");
    expect(normaliseCode("54023300.0")).toBe("54023300");
  });
  it("reads both sheets, finds the header below a title row, and reports bad rows", () => {
    const buf = makeXlsx([
      { name: "HSN_MSTR", rows: [["HSN Directory"], ["HSN_CD", "HSN_Description"], [1, "LIVE ANIMALS; ANIMAL PRODUCTS"], [101, "LIVE HORSES, ASSES, MULES AND HINNIES"], [1012910, "Horses for polo"], ["ABC", "bad"], [5402, ""], [1, "dup"]] },
      { name: "SAC_MSTR", rows: [["SAC_CD", "SAC_Description"], [99, "All services"], [998313, "Information technology consulting"]] },
      { name: "Notes", rows: [["Read me"]] },
    ]);
    const r = parseHsnSheets(readXlsx(buf));
    expect(r.rows.map((x) => [x.code, x.kind])).toEqual([["01", "HSN"], ["0101", "HSN"], ["01012910", "HSN"], ["99", "SAC"], ["998313", "SAC"]]);
    expect(r.sheets).toEqual([{ name: "HSN_MSTR", rows: 3 }, { name: "SAC_MSTR", rows: 2 }]);
    expect(r.errors.map((e) => e.message)).toEqual(['HSN_MSTR: invalid code "ABC"', "HSN_MSTR: code 5402 has no description", "HSN_MSTR: duplicate code 01"]);
  });
});
