import { describe, expect, it } from "vitest";
import { buildIndex, lowerBound, pathOf, prefixRange, search, stem, words, type HsnEntry } from "../typeahead";

const E = (code: string, description: string): HsnEntry => ({ id: code, code, description, kind: code.startsWith("99") ? "SAC" : "HSN" });
const master = [
  E("54", "Man-made filaments; strip and the like of man-made textile materials"),
  E("5402", "Synthetic filament yarn (other than sewing thread), not put up for retail sale"),
  E("540233", "Textured yarn of polyesters"),
  E("54023300", "Other"),
  E("52", "Cotton"),
  E("5205", "Cotton yarn (other than sewing thread), containing 85% or more by weight of cotton"),
  E("52051100", "Single yarn, of uncombed fibres, measuring 714.29 decitex or more"),
  E("61", "Articles of apparel and clothing accessories, knitted or crocheted"),
  E("6109", "T-shirts, singlets and other vests, knitted or crocheted"),
  E("61091000", "Of cotton"),
  E("85", "Electrical machinery and equipment and parts thereof"),
  E("8517", "Telephone sets, including telephones for cellular networks or for other wireless networks"),
  E("85171300", "Smartphones"),
  E("01", "Live animals"), E("0101", "Live horses, asses, mules and hinnies"),
  E("998313", "Information technology (IT) consulting and support services"),
];
const idx = buildIndex([...master].reverse()); // input order must not matter

describe("binary search primitives", () => {
  it("lowerBound and prefixRange", () => {
    const a = ["01", "0101", "52", "5205", "52051100", "54"];
    expect(lowerBound(a, "52", (x) => x)).toBe(2);
    expect(lowerBound(a, "53", (x) => x)).toBe(5);
    expect(lowerBound(a, "99", (x) => x)).toBe(6);
    expect(prefixRange(a, "52", (x) => x)).toEqual([2, 5]);
    expect(prefixRange(a, "9", (x) => x)).toEqual([6, 6]);
  });
  it("finds the same results as a linear scan for every prefix", () => {
    for (const e of idx.codes) for (let n = 1; n <= e.code.length; n++) {
      const p = e.code.slice(0, n);
      const [lo, hi] = prefixRange(idx.codes, p, (x) => x.code);
      expect(idx.codes.slice(lo, hi).map((x) => x.code)).toEqual(idx.codes.filter((x) => x.code.startsWith(p)).map((x) => x.code));
    }
  });
});

describe("HSN type-ahead", () => {
  it("typing digits returns the sub-tree, heading first, with its chapter", () => {
    const r = search(idx, "5402");
    expect(r.map((h) => h.code)).toEqual(["5402", "540233", "54023300"]);
    expect(r[2].path.map((p) => p.code)).toEqual(["54", "5402", "540233"]);
    expect(search(idx, "01").map((h) => h.code)).toEqual(["01", "0101"]);
  });
  it("typing words finds entries containing every word prefix", () => {
    expect(search(idx, "cotton yarn")[0].code).toBe("5205");
    expect(search(idx, "cott ya").map((h) => h.code)).toContain("5205");
    expect(search(idx, "polyester yarn").map((h) => h.code).slice(0, 2)).toEqual(["5402", "540233"]); // heading (everyday name) first, then the exact item
  });
  it("hyphenated and everyday names", () => {
    expect(search(idx, "tshirt").map((h) => h.code)).toContain("6109");
    expect(search(idx, "mobile phone")[0].code).toBe("8517");
    expect(search(idx, "IT consulting")[0].code).toBe("998313");
  });
  it("words and stems", () => {
    expect(stem("horses")).toBe("horse"); expect(stem("batteries")).toBe("battery"); expect(stem("glass")).toBe("glass");
    expect(words("T-shirts, singlets")).toEqual(["t-shirt".split("-")[0], "shirt", "tshirt", "singlet"].filter((w) => w.length >= 2));
    expect(pathOf(idx, "61091000").map((p) => p.code)).toEqual(["61", "6109"]);
  });
  it("nothing for empty or unknown input", () => {
    expect(search(idx, "  ")).toEqual([]);
    expect(search(idx, "zzqx")).toEqual([]);
    expect(search(idx, "77")).toEqual([]);
  });
});

describe("everyday names", () => {
  const empty = buildIndex([]);
  it("typing 'shoes' gives footwear headings even before the directory is imported", () => {
    const r = search(empty, "shoes");
    expect(r.map((h) => h.code)).toEqual(["6403", "6404", "6402", "6401", "6405", "6406"]);
    expect(r[0]).toMatchObject({ builtIn: true, kind: "HSN", matchedName: "shoes", description: "Footwear with leather uppers" });
  });
  it("unfinished words, Indian names, services, and short names", () => {
    expect(search(empty, "sho")[0].code).toBe("6403");
    expect(search(empty, "chappal")[0].code).toBe("6402");
    expect(search(empty, "atta")[0].code).toBe("1101");
    expect(search(empty, "mobile")[0].code).toBe("8517");
    expect(search(empty, "ac")[0].code).toBe("8415");
    expect(search(empty, "courier")[0]).toMatchObject({ code: "9968", kind: "SAC" });
    expect(search(empty, "mustard oil")[0].code).toBe("1514");
  });
  it("uses the imported directory's entry and wording when it has the heading", () => {
    const withMaster = buildIndex([E("64", "Footwear, gaiters and the like"), E("6403", "Footwear with outer soles of rubber, plastics, leather and uppers of leather"), E("64039990", "Other")]);
    const r = search(withMaster, "shoes");
    expect(r[0]).toMatchObject({ code: "6403", id: "6403", description: "Footwear with outer soles of rubber, plastics, leather and uppers of leather" });
    expect(r[0].builtIn).toBeUndefined();
    expect(r[0].path.map((p) => p.code)).toEqual(["64"]);
  });
  it("digits still search codes, not names", () => {
    expect(search(empty, "6403")).toEqual([]);
  });
});
