import { describe, expect, it } from "vitest";
import { colIndex, readXlsx, unescapeXml } from "../xlsx-lite";
import { makeXlsx } from "./xlsx-fixture";

describe("xlsx-lite", () => {
  it("reads sheets, shared strings, numbers and gaps", () => {
    const buf = makeXlsx([{ name: "HSN_MSTR", rows: [["HSN_CD", "HSN_Description"], [1, "LIVE ANIMALS"], [5402, "Synthetic filament yarn & sewing thread"]] }, { name: "SAC_MSTR", rows: [["SAC_CD", "SAC_Description"], [998313, "IT consulting"]] }]);
    const s = readXlsx(buf);
    expect(s.map((x) => x.name)).toEqual(["HSN_MSTR", "SAC_MSTR"]);
    expect(s[0].rows).toEqual([["HSN_CD", "HSN_Description"], ["1", "LIVE ANIMALS"], ["5402", "Synthetic filament yarn & sewing thread"]]);
  });
  it("helpers", () => {
    expect(colIndex("A1")).toBe(0); expect(colIndex("AA10")).toBe(26);
    expect(unescapeXml("a &amp; b &#x20B9; &#8377;")).toBe("a & b ₹ ₹");
  });
  it("rejects non-zip input", () => { expect(() => readXlsx(Buffer.from("hello"))).toThrow(/Not a zip/); });
});
