import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { missingKeys, placeholderMismatches, translator, type Messages } from "../translate";

const load = (l: string) => JSON.parse(readFileSync(join(__dirname, "../messages", `${l}.json`), "utf8")) as Messages;
const en = load("en"), hi = load("hi"), gu = load("gu");

describe("message files", () => {
  it("Hindi and Gujarati have every English key, with the same placeholders", () => {
    for (const [name, m] of [["hi", hi], ["gu", gu]] as const) {
      expect([name, missingKeys(en, m)]).toEqual([name, []]);
      expect([name, placeholderMismatches(en, m)]).toEqual([name, []]);
    }
  });
  it("GST words stay as on the GST portal", () => {
    for (const m of [hi, gu]) expect(JSON.stringify(m).includes("GSTIN")).toBe(true);
  });
  it("translator fills values, picks plurals and falls back to English", () => {
    const t = translator(hi, en);
    expect(t("home.factWeek", { amount: "₹1.2 lakh" })).toBe("इस हफ़्ते ₹1.2 lakh आए।");
    expect(t("home.need.check", { count: 1 })).toBe("1 बिल जाँचना है");
    expect(t("home.need.check", { count: 3 })).toBe("3 बिल जाँचने हैं");
    expect(translator({}, en)("bill.total")).toBe("Total");
    expect(translator({}, {})("no.such.key")).toBe("no.such.key");
  });
  it("first drafts are labelled as unreviewed", () => {
    for (const m of [hi, gu]) expect(String((m._meta as Messages).status)).toMatch(/not yet reviewed/);
  });
});
