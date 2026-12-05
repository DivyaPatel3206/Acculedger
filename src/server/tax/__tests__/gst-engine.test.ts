import { describe, expect, it } from "vitest";
import { calculateGst, compareWithPrinted, divHalfUp, indicativeSetOff, needsReview, supplyTypeFor, type TaxHeads } from "@/server/tax/gst-engine";
import { GST_RULE_SETS, ruleSetFor } from "@/server/tax/gst-rules";

const ctx = (s: string | null, p: string | null, date = "2026-05-12") => ({ supplyDate: date, supplierStateCode: s, placeOfSupplyStateCode: p });
const line = (taxable: number, rateBp: number | null, hsn: string | null = "7214") => ({ taxablePaise: BigInt(taxable), rateBp, hsn });
const codes = (r: { code: string }[]) => r.map((x) => x.code);
const heads = (c: number, s: number, i: number): TaxHeads => ({ cgstPaise: BigInt(c), sgstPaise: BigInt(s), igstPaise: BigInt(i) });

describe("supply type from transaction context", () => {
  it("same state -> intra, different -> inter, missing -> unknown", () => {
    expect(supplyTypeFor(ctx("24", "24"))).toBe("INTRA_STATE");
    expect(supplyTypeFor(ctx("27", "24"))).toBe("INTER_STATE");
    expect(supplyTypeFor(ctx(null, "24"))).toBe("UNKNOWN");
    expect(supplyTypeFor(ctx("24", null))).toBe("UNKNOWN");
  });
  it("SEZ recipient and exports are inter-state", () => {
    expect(supplyTypeFor({ ...ctx("24", "24"), recipientIsSez: true })).toBe("INTER_STATE");
    expect(supplyTypeFor(ctx("24", "96"))).toBe("INTER_STATE");
  });
});

describe("calculation", () => {
  it("intra-state 18%: CGST 9% + SGST 9%", () => {
    const r = calculateGst(ctx("24", "24"), [line(500000, 1800)]);
    expect(r.supplyType).toBe("INTRA_STATE");
    expect(r.totals).toEqual({ taxablePaise: 500000n, cgstPaise: 45000n, sgstPaise: 45000n, igstPaise: 0n, taxPaise: 90000n, totalPaise: 590000n });
    expect(r.ruleVersion).toBe("IN-GST-2025-09-22");
    expect(r.reviewRequired).toBe(false);
  });
  it("inter-state 18%: IGST only", () => {
    const r = calculateGst(ctx("27", "24"), [line(500000, 1800)]);
    expect(r.totals).toMatchObject({ cgstPaise: 0n, sgstPaise: 0n, igstPaise: 90000n, totalPaise: 590000n });
  });
  it("rounds half-up per line and per head; halves are rounded separately", () => {
    expect(divHalfUp(25n, 10n)).toBe(3n);
    expect(divHalfUp(24n, 10n)).toBe(2n);
    // ₹1.00 at 5%: IGST 5p; CGST = SGST = 2.5p -> 3p each (6p total, documented 1p difference)
    const intra = calculateGst(ctx("24", "24"), [line(100, 500)]);
    const inter = calculateGst(ctx("27", "24"), [line(100, 500)]);
    expect([intra.totals.cgstPaise, intra.totals.sgstPaise, inter.totals.igstPaise]).toEqual([3n, 3n, 5n]);
    // totals are sums of line components, never re-rounded at invoice level
    const two = calculateGst(ctx("27", "24"), [line(333, 500), line(333, 500)]); // 16.65 -> 17 each
    expect(two.totals.igstPaise).toBe(34n);
  });
  it("rejects negative taxable values (credit notes are separate documents)", () => {
    expect(() => calculateGst(ctx("24", "24"), [line(-1, 1800)])).toThrow();
  });
  it("does not assume a rate: missing rate means no tax and review", () => {
    const r = calculateGst(ctx("24", "24"), [line(1000, null)]);
    expect(r.totals.taxPaise).toBe(0n);
    expect(codes(r.reviewReasons)).toContain("RATE_MISSING");
  });
  it("unknown place of supply computes no tax and requires review", () => {
    const r = calculateGst(ctx("24", null), [line(1000, 1800)]);
    expect(r.supplyType).toBe("UNKNOWN");
    expect(r.totals.taxPaise).toBe(0n);
    expect(codes(r.reviewReasons)).toContain("PLACE_OF_SUPPLY_UNKNOWN");
  });
  it("flags missing HSN", () => {
    expect(codes(calculateGst(ctx("24", "24"), [line(1000, 1800, null)]).reviewReasons)).toContain("HSN_MISSING");
  });
});

describe("rule versions by supply date", () => {
  it("selects the rule set in force on the invoice date", () => {
    expect(ruleSetFor("2025-09-21")?.version).toBe("IN-GST-2017-07-01");
    expect(ruleSetFor("2025-09-22")?.version).toBe("IN-GST-2025-09-22");
    expect(ruleSetFor("2017-06-30")).toBeNull();
  });
  it("12% is a normal slab before 22 Sep 2025 and transitional (flagged) after", () => {
    expect(calculateGst(ctx("24", "24", "2025-09-01"), [line(1000, 1200)]).reviewRequired).toBe(false);
    const after = calculateGst(ctx("24", "24", "2025-10-01"), [line(1000, 1200)]);
    expect(codes(after.reviewReasons)).toContain("TRANSITIONAL_RATE");
    expect(after.totals.taxPaise).toBe(120n); // still computed at the printed rate, but flagged
  });
  it("40% is not a configured rate before the reform; special rates are flagged", () => {
    expect(codes(calculateGst(ctx("24", "24", "2025-01-01"), [line(1000, 4000)]).reviewReasons)).toContain("RATE_NOT_CONFIGURED");
    expect(codes(calculateGst(ctx("24", "24"), [line(1000, 300)]).reviewReasons)).toContain("SPECIAL_RATE");
  });
  it("no rule set before GST began", () => {
    expect(codes(calculateGst(ctx("24", "24", "2017-01-01"), [line(1000, 1800)]).reviewReasons)).toContain("NO_RULE_SET");
  });
  it("rule sets do not overlap", () => {
    const s = [...GST_RULE_SETS].sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
    for (let i = 1; i < s.length; i++) expect(s[i - 1].effectiveTo! < s[i].effectiveFrom).toBe(true);
  });
});

describe("cases needing human review", () => {
  it("UTGST territories are labelled and flagged", () => {
    const r = calculateGst(ctx("04", "04"), [line(1000, 1800)]);
    expect(r.localLevy).toBe("UTGST");
    expect(codes(r.reviewReasons)).toContain("UTGST");
  });
  it("export / SEZ is zero-rated territory the engine does not model", () => {
    expect(codes(calculateGst(ctx("24", "96"), [line(1000, 1800)]).reviewReasons)).toContain("ZERO_RATED");
  });
  it("reverse charge and composition collect no tax on the invoice and are flagged", () => {
    const rc = calculateGst({ ...ctx("24", "24"), reverseCharge: true }, [line(1000, 1800)]);
    expect(rc.totals.taxPaise).toBe(0n);
    expect(codes(rc.reviewReasons)).toContain("REVERSE_CHARGE");
    expect(codes(calculateGst({ ...ctx("24", "24"), supplierIsComposition: true }, [line(1000, 1800)]).reviewReasons)).toContain("COMPOSITION");
  });
});

describe("printed vs recomputed tax", () => {
  it("wrong head is a review item", () => {
    const r = compareWithPrinted(calculateGst(ctx("24", "24"), [line(500000, 1800)]), heads(0, 0, 90000));
    expect(codes(r)).toContain("WRONG_TAX_HEAD");
    expect(needsReview(r)).toBe(true);
  });
  it("1 paisa per line is rounding, more is a mismatch", () => {
    const c = calculateGst(ctx("27", "24"), [line(100, 500)]);
    expect(codes(compareWithPrinted(c, heads(0, 0, 6)))).toEqual(["ROUNDING_DIFFERENCE"]);
    expect(needsReview(compareWithPrinted(c, heads(0, 0, 6)))).toBe(false);
    expect(codes(compareWithPrinted(c, heads(0, 0, 500)))).toEqual(["TAX_AMOUNT_MISMATCH"]);
    expect(compareWithPrinted(c, heads(0, 0, 5))).toEqual([]);
  });
});

describe("indicative ITC set-off", () => {
  it("IGST credit is exhausted first and fills the CGST/SGST gap", () => {
    const r = indicativeSetOff({ output: heads(1000, 1000, 500), input: heads(200, 900, 2000) });
    expect(r.utilised.igst).toEqual(heads(1000, 500, 500));
    expect(r.cashPayable).toEqual(heads(0, 0, 0));
    expect(r.creditCarriedForward).toEqual(heads(200, 400, 0));
  });
  it("CGST credit never pays SGST (and vice versa)", () => {
    const r = indicativeSetOff({ output: heads(0, 1000, 0), input: heads(1000, 0, 0) });
    expect(r.cashPayable).toEqual(heads(0, 1000, 0));
    expect(r.creditCarriedForward).toEqual(heads(1000, 0, 0));
  });
  it("CGST and SGST credit may pay remaining IGST", () => {
    const r = indicativeSetOff({ output: heads(0, 0, 1000), input: heads(300, 300, 100) });
    expect(r.cashPayable).toEqual(heads(0, 0, 300));
    expect(r.utilised.cgst.igstPaise + r.utilised.sgst.igstPaise).toBe(600n);
  });
  it("conserves amounts for random positions", () => {
    let seed = 7;
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed % 5000; };
    for (let i = 0; i < 500; i++) {
      const p = { output: heads(rnd(), rnd(), rnd()), input: heads(rnd(), rnd(), rnd()) };
      const r = indicativeSetOff(p), u = r.utilised;
      const paid = (k: keyof TaxHeads) => u.igst[k] + u.cgst[k] + u.sgst[k] + r.cashPayable[k];
      for (const k of ["cgstPaise", "sgstPaise", "igstPaise"] as const) expect(paid(k)).toBe(p.output[k]);
      expect(u.cgst.sgstPaise + u.sgst.cgstPaise).toBe(0n);
      expect(u.igst.cgstPaise + u.igst.sgstPaise + u.igst.igstPaise + r.creditCarriedForward.igstPaise).toBe(p.input.igstPaise);
      expect(u.cgst.cgstPaise + u.cgst.igstPaise + r.creditCarriedForward.cgstPaise).toBe(p.input.cgstPaise);
      // CGST/SGST credit is only used once IGST credit is gone
      if (u.cgst.cgstPaise + u.sgst.sgstPaise > 0n) expect(r.creditCarriedForward.igstPaise).toBe(0n);
    }
  });
});
