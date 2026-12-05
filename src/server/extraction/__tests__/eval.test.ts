import { describe, expect, it } from "vitest";
import { compare, evaluate, fromDocile, fromSroie, normalise, parseJsonl, syntheticGstInvoices, type Gold } from "../eval";
import { gstinChecksumOk } from "@/lib/validation/india";
import type { Reviewed } from "../reviewed";

const blank: Reviewed = {
  sellerName: null, sellerGstin: null, buyerName: null, buyerGstin: null, invoiceNumber: null, invoiceDate: null, dueDate: null,
  poReference: null, paymentTerms: null, items: [], taxableValuePaise: null, cgstPaise: null, sgstPaise: null, igstPaise: null, otherChargesPaise: null, totalPaise: null,
};

describe("normalisation", () => {
  it("names ignore case, punctuation and legal suffixes; amounts and dates are canonical", () => {
    expect(normalise("sellerName", "Patel Textiles Pvt. Ltd.")).toBe(normalise("sellerName", "PATEL TEXTILES"));
    expect(normalise("totalPaise", "1,18,000.00")).toBe("11800000");
    expect(normalise("invoiceDate", "05/03/2026")).toBe("2026-03-05");
    expect(normalise("invoiceNumber", "inv / 26-27 / 7")).toBe("INV/26-27/7");
    expect(normalise("sellerGstin", "")).toBeNull();
  });
});

describe("scoring", () => {
  it("counts TP, FN, FP and wrong-as-both per field", () => {
    const gold: Gold = { invoiceNumber: "A-1", totalPaise: 10_000, sellerGstin: "24AAAAA0000A1Z5", buyerName: null };
    const pred: Reviewed = { ...blank, invoiceNumber: "A-1", totalPaise: 10_050, sellerGstin: null, buyerName: "Someone" };
    const c = compare("d", pred, gold);
    expect(c.invoiceNumber).toEqual({ tp: 1, fp: 0, fn: 0 });
    expect(c.totalPaise).toEqual({ tp: 1, fp: 0, fn: 0 }); // within ₹1
    expect(c.sellerGstin).toEqual({ tp: 0, fp: 0, fn: 1 });
    expect(c.buyerName).toEqual({ tp: 0, fp: 1, fn: 0 });
    const wrong = compare("d", { ...blank, invoiceNumber: "A-2" }, { invoiceNumber: "A-1" });
    expect(wrong.invoiceNumber).toEqual({ tp: 0, fp: 1, fn: 1 });
  });
  it("fields a dataset does not annotate are not scored", () => {
    expect(compare("d", { ...blank, buyerGstin: "X" }, { totalPaise: 1 })).not.toHaveProperty("buyerGstin");
  });
  it("micro precision/recall/F1 add up", () => {
    const docs = [{ id: "1", source: "s", pages: [], gold: { invoiceNumber: "A", totalPaise: 100 } }];
    const r = evaluate(docs, () => ({ ...blank, invoiceNumber: "A", totalPaise: 500 }));
    expect(r.micro).toMatchObject({ tp: 1, fp: 1, fn: 1, precision: 0.5, recall: 0.5, f1: 0.5 });
    expect(r.mismatches).toEqual([{ doc: "1", field: "totalPaise", gold: "100", predicted: "500" }]);
  });
});

describe("synthetic GST invoices", () => {
  it("are deterministic, carry valid GSTINs and consistent tax", () => {
    const a = syntheticGstInvoices(12), b = syntheticGstInvoices(12);
    expect(a).toEqual(b);
    for (const d of a) {
      expect(gstinChecksumOk(String(d.gold.sellerGstin))).toBe(true);
      const g = d.gold;
      const tax = Number(g.cgstPaise ?? 0) + Number(g.sgstPaise ?? 0) + Number(g.igstPaise ?? 0);
      expect(Number(g.taxableValuePaise) + tax).toBe(Number(g.totalPaise));
      expect(g.igstPaise == null || (g.cgstPaise == null && g.sgstPaise == null)).toBe(true);
    }
  });
  it("the rules extractor reads clean synthetic invoices fully and stays above a floor under OCR noise", () => {
    expect(evaluate(syntheticGstInvoices(40)).micro.f1).toBe(1);
    const noisy = evaluate(syntheticGstInvoices(60, 7, { noise: 0.25 }));
    // Regression floor measured when the harness was added (0.943); fails if a parser change makes it worse.
    expect(noisy.micro.f1!).toBeGreaterThanOrEqual(0.93);
  });
});

describe("dataset adapters", () => {
  it("SROIE: box text lines and key file", () => {
    const box = "72,25,326,25,326,64,72,64,OJC MARKETING SDN BHD\n50,500,200,500,200,520,50,520,TOTAL: 193.00";
    const d = fromSroie("x", box, JSON.stringify({ company: "OJC MARKETING SDN BHD", date: "15/01/2019", total: "193.00", address: "…" }));
    expect(d.pages[0].text).toBe("OJC MARKETING SDN BHD\nTOTAL: 193.00");
    expect(d.gold).toEqual({ sellerName: "OJC MARKETING SDN BHD", invoiceDate: "2019-01-15", totalPaise: 19300 });
  });
  it("DocILE: maps known field types, ignores the rest, keeps the first value", () => {
    const d = fromDocile("y", [{ pageNo: 1, text: "…" }], { field_extractions: [
      { fieldtype: "document_id", text: "INV-9" }, { fieldtype: "document_id", text: "dup" },
      { fieldtype: "amount_total_gross", text: "1,234.50" }, { fieldtype: "bank_num", text: "x" },
    ] });
    expect(d.gold).toEqual({ invoiceNumber: "INV-9", totalPaise: 123450 });
  });
  it("JSON Lines: validates shape", () => {
    expect(parseJsonl('{"id":"a","pages":[],"gold":{}}\n')).toHaveLength(1);
    expect(() => parseJsonl('{"pages":[]}')).toThrow(/Line 1/);
  });
});
