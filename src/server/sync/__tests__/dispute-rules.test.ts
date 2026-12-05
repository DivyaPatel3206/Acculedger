import { describe, expect, it } from "vitest";
import { CATEGORIES, availableActions, differences, responsibleFor, type Snapshot } from "@/server/sync/dispute-rules";

const snap: Snapshot = {
  invoiceNumber: "INV-5", invoiceDate: "2026-05-12", dueDate: null,
  supplier: { name: "Acme", gstin: "27AAAPL1234C1Z5" }, buyer: { name: "Beta", gstin: "24AAACB2230M1Z2" },
  subtotalPaise: 500000, cgstPaise: 0, sgstPaise: 0, igstPaise: 90000, taxPaise: 90000, totalPaise: 590000,
  items: [{ lineNo: 1, description: "Steel Rod 10mm", quantity: "10.000", unitPricePaise: 50000, taxRateBp: 1800, taxablePaise: 500000, taxPaise: 90000, totalPaise: 590000 }],
};

describe("dispute categories", () => {
  it("cover every discrepancy the workflow must support", () => {
    expect(Object.keys(CATEGORIES).sort()).toEqual(["INVOICE_NUMBER_MISMATCH", "LINE_ITEM_MISMATCH", "OTHER", "QUANTITY_MISMATCH", "TAX_MISMATCH", "TOTAL_MISMATCH", "WRONG_BUYER", "WRONG_SELLER"]);
  });
});

describe("case actions (mirror of case_action() in SQL)", () => {
  it("seller acts only while open; buyer decides while awaiting buyer", () => {
    expect(availableActions("SELLER", "OPEN")).toEqual(["COMMENT", "ADD_EVIDENCE", "SELLER_REJECT", "SELLER_CREDIT_NOTE", "SELLER_CANCEL"]);
    expect(availableActions("SELLER", "AWAITING_BUYER")).toEqual(["COMMENT", "ADD_EVIDENCE"]);
    expect(availableActions("BUYER", "OPEN")).toEqual(["COMMENT", "ADD_EVIDENCE", "BUYER_WITHDRAW"]);
    expect(availableActions("BUYER", "AWAITING_BUYER")).toEqual(["COMMENT", "ADD_EVIDENCE", "BUYER_ACCEPT_RESOLUTION", "BUYER_REOPEN", "BUYER_WITHDRAW"]);
  });
  it("closed cases offer nothing", () => {
    for (const s of ["SELLER", "BUYER"] as const) for (const st of ["RESOLVED", "WITHDRAWN"] as const) expect(availableActions(s, st)).toEqual([]);
  });
  it("responsible party follows the status", () => {
    expect([responsibleFor("OPEN"), responsibleFor("AWAITING_BUYER"), responsibleFor("RESOLVED")]).toEqual(["SELLER", "BUYER", null]);
  });
});

describe("side-by-side differences (nothing merged)", () => {
  it("reports quantity, total and invoice-number differences with both values", () => {
    const d = differences(snap, { invoiceNumber: "INV-05", totalPaise: 472000, items: [{ lineNo: 1, quantity: "8" }] });
    expect(d).toEqual([
      { field: "Invoice number", seller: "INV-5", buyer: "INV-05" },
      { field: "Total", seller: "₹5,900.00", buyer: "₹4,720.00" },
      { field: "Line 1 quantity", seller: "10", buyer: "8" },
    ]);
  });
  it("equal values are not differences; unknown lines are", () => {
    expect(differences(snap, { totalPaise: 590000, items: [{ lineNo: 1, quantity: "10" }] })).toEqual([]);
    expect(differences(snap, { items: [{ lineNo: 2, description: "Bolts" }] })).toEqual([{ field: "Line 2", seller: "(not on invoice)", buyer: "Bolts" }]);
  });
  it("wrong buyer / seller GSTIN claims", () => {
    expect(differences(snap, { buyerGstin: "" })).toEqual([{ field: "Buyer GSTIN", seller: "24AAACB2230M1Z2", buyer: "—" }]);
  });
});
