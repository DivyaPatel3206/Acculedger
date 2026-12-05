import { describe, expect, it } from "vitest";
import { B2CL_THRESHOLD_PAISE, buildGstr1, buildGstr3b, draftNotes, itemTax, placeOfSupply, type DraftInvoice } from "../gst-return-draft";

const OWN = "24";
const inv = (o: Partial<DraftInvoice>): DraftInvoice => ({
  id: "i", number: "SL/1", issueDate: "2026-11-05", status: "ISSUED", buyerName: "B", buyerGstin: null, placeOfSupplyState: null, supplyType: "INTRA_STATE",
  totalPaise: 118000, cgstPaise: 9000, sgstPaise: 9000, igstPaise: 0, taxReviewRequired: false,
  items: [{ hsnCode: "5402", description: "Yarn", unit: "KGS", quantity: 10, taxRateBp: 1800, taxablePaise: 100000, taxPaise: 18000 }], ...o,
});

describe("GST return drafts", () => {
  it("splits item tax the way the invoice was taxed", () => {
    expect(itemTax({ igstPaise: 0 }, { taxablePaise: 100, taxPaise: 19 })).toEqual({ taxablePaise: 100, igstPaise: 0, cgstPaise: 10, sgstPaise: 9 });
    expect(itemTax({ igstPaise: 5 }, { taxablePaise: 100, taxPaise: 18 })).toEqual({ taxablePaise: 100, igstPaise: 18, cgstPaise: 0, sgstPaise: 0 });
  });
  it("takes place of supply from the invoice, then the buyer's GSTIN, then the business's state", () => {
    expect(placeOfSupply({ placeOfSupplyState: "27", buyerGstin: "29AAAAA0000A1Z5" }, OWN)).toBe("27");
    expect(placeOfSupply({ placeOfSupplyState: null, buyerGstin: "29AAAAA0000A1Z5" }, OWN)).toBe("29");
    expect(placeOfSupply({ placeOfSupplyState: null, buyerGstin: null }, OWN)).toBe("24");
  });
  it("puts registered buyers in B2B, large inter-state B2C in B2CL, the rest in B2CS, and cancelled invoices only in the document count", () => {
    const big = B2CL_THRESHOLD_PAISE + 100;
    const g = buildGstr1([
      inv({ number: "SL/1", buyerGstin: "27AAKFR1357Q1Z9" }),
      inv({ number: "SL/2", igstPaise: 18000, cgstPaise: 0, sgstPaise: 0, placeOfSupplyState: "29", totalPaise: big }),
      inv({ number: "SL/3" }),
      inv({ number: "SL/4", igstPaise: 18000, cgstPaise: 0, sgstPaise: 0, placeOfSupplyState: "29" }),
      inv({ number: "SL/5", status: "CANCELLED" }),
    ], [], OWN);
    expect(g.b2b.map((b) => [b.gstin, b.invoices.map((i) => i.number)])).toEqual([["27AAKFR1357Q1Z9", ["SL/1"]]]);
    expect(g.b2cl.map((i) => i.number)).toEqual(["SL/2"]);
    expect(g.b2cs).toEqual([
      { taxablePaise: 100000, igstPaise: 0, cgstPaise: 9000, sgstPaise: 9000, pos: "24", rateBp: 1800, type: "INTRA" },
      { taxablePaise: 100000, igstPaise: 18000, cgstPaise: 0, sgstPaise: 0, pos: "29", rateBp: 1800, type: "INTER" },
    ]);
    expect(g.hsn).toEqual([{ taxablePaise: 400000, igstPaise: 36000, cgstPaise: 18000, sgstPaise: 18000, hsn: "5402", description: "Yarn", unit: "KGS", quantity: 40, rateBp: 1800 }]);
    expect(g.documents).toEqual({ from: "SL/1", to: "SL/5", total: 5, cancelled: 1 });
    expect(g.totals.invoiceCount).toBe(4);
  });
  it("GSTR-3B nets credit notes, holds back flagged purchases from ITC, and lists inter-state B2C by state", () => {
    const sales = [inv({}), inv({ igstPaise: 18000, cgstPaise: 0, sgstPaise: 0, placeOfSupplyState: "29" })];
    const purchases = [inv({ items: [{ hsnCode: "5402", description: "x", unit: null, quantity: 1, taxRateBp: 1800, taxablePaise: 50000, taxPaise: 9000 }] }), inv({ taxReviewRequired: true })];
    const d = buildGstr3b(sales, purchases, [{ invoiceNumber: "SL/1", counterpartyGstin: null, entryDate: "2026-11-20", taxablePaise: 10000, cgstPaise: 900, sgstPaise: 900, igstPaise: 0 }], [], OWN);
    expect(d.outward31a).toEqual({ taxablePaise: 190000, igstPaise: 18000, cgstPaise: 8100, sgstPaise: 8100 });
    expect(d.itcEligible4a5).toEqual({ taxablePaise: 50000, igstPaise: 0, cgstPaise: 4500, sgstPaise: 4500 });
    expect(d.interStateUnregistered32).toEqual([{ pos: "29", taxablePaise: 100000, igstPaise: 18000 }]);
  });
  it("notes say it is a draft and flag missing HSN codes", () => {
    const g = buildGstr1([inv({ items: [{ hsnCode: null, description: "x", unit: null, quantity: 1, taxRateBp: 500, taxablePaise: 1, taxPaise: 0 }] })], [], OWN);
    const n = draftNotes({ gstr1: g, reviewCount: 1, purchasesHeld: 0 });
    expect(n[0]).toMatch(/does not file returns/);
    expect(n.join(" ")).toMatch(/no HSN code/);
  });
});
